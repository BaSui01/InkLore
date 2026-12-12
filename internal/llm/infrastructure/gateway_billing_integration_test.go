package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"InkLore/internal/llm/application"
	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"

	"github.com/google/uuid"
)

func assertRuntimeHTTPStatus(t *testing.T, err error, code string, wantStatus int) {
	t.Helper()
	var appErr *pe.AppError
	if !errors.As(err, &appErr) || appErr.Code != code || appErr.HTTPStatus != wantStatus {
		t.Fatalf("error=%v, want code=%s status=%d", err, code, wantStatus)
	}
}

func TestGatewayBillingAnthropicExclusiveCacheASTPG(t *testing.T) {
	f := newRuntimeFixture(t, 10_000_000, 5, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/messages" {
			t.Fatalf("unexpected Anthropic path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{
			"id": "msg_cache_1",
			"model": "claude-sonnet-4-5",
			"stop_reason": "end_turn",
			"content": [{"type": "text", "text": "cached anthropic reply"}],
			"usage": {
				"input_tokens": 100,
				"cache_creation_input_tokens": 500,
				"cache_read_input_tokens": 800,
				"output_tokens": 50,
				"cache_creation": {
					"ephemeral_5m_input_tokens": 200,
					"ephemeral_1h_input_tokens": 300
				}
			}
		}`)
	})

	expr := `v1:tier("default", p * 3.0 + cc * 3.75 + cc1h * 6.0 + cr * 0.3 + c * 15.0)`
	compiled, err := billingexpr.Compile(expr)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`UPDATE llm_providers SET protocol='anthropic' WHERE tenant_id=?`, []any{f.tenant}},
		{`UPDATE llm_channels SET protocol='anthropic' WHERE tenant_id=?`, []any{f.tenant}},
		{`UPDATE llm_key_protocols SET protocol='anthropic' WHERE tenant_id=?`, []any{f.tenant}},
		{`UPDATE llm_models SET vendor='anthropic' WHERE tenant_id=?`, []any{f.tenant}},
		{`UPDATE llm_budgets SET usd_to_cny_rate=7.200000 WHERE tenant_id=?`, []any{f.tenant}},
		{`UPDATE llm_pricing_revisions SET expr_source=?, compiled_ast_hash=? WHERE tenant_id=? AND model_id=?`, []any{compiled.Source(), compiled.Hash(), f.tenant, f.model}},
	} {
		if err := f.db.Exec(stmt.sql, stmt.args...).Error; err != nil {
			t.Fatal(err)
		}
	}

	req := f.request("anthropic-exclusive-cache-pg")
	resp, err := f.gateway.GenerateChat(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.Content != "cached anthropic reply" || resp.Receipt == nil {
		t.Fatalf("unexpected response: %+v", resp)
	}

	// Base USD: (100*3.0 + 200*3.75 + 300*6.0 + 800*0.3 + 50*15.0) / 1e6 = 3,840,000 nanoUSD.
	// CNY micros: round(3,840,000 * 7.2 / 1000) = 27,648.
	var row struct {
		InputTokens           int64  `gorm:"column:input_tokens"`
		OutputTokens          int64  `gorm:"column:output_tokens"`
		CachedInputTokens     int64  `gorm:"column:cached_input_tokens"`
		CacheCreation5mTokens int64  `gorm:"column:cache_creation_5m_tokens"`
		CacheCreation1hTokens int64  `gorm:"column:cache_creation_1h_tokens"`
		CostNanoUSD           int64  `gorm:"column:cost_nano_usd"`
		CostMicros            int64  `gorm:"column:cost_micros"`
		BillingTraceJSON      string `gorm:"column:billing_trace_json"`
	}
	if err := f.db.Raw(`SELECT input_tokens, output_tokens, cached_input_tokens, cache_creation_5m_tokens, cache_creation_1h_tokens, cost_nano_usd, cost_micros, billing_trace::text AS billing_trace_json FROM llm_usage_records WHERE tenant_id=? AND id=?`, f.tenant, resp.Receipt.ID).Scan(&row).Error; err != nil {
		t.Fatal(err)
	}
	if row.InputTokens != 100 || row.CachedInputTokens != 800 || row.CacheCreation5mTokens != 200 ||
		row.CacheCreation1hTokens != 300 || row.OutputTokens != 50 || row.CostNanoUSD != 3_840_000 || row.CostMicros != 27_648 {
		t.Fatalf("unexpected persisted Anthropic cache ledger row: %+v", row)
	}
	if resp.Receipt.CacheCreation5mTokens != 200 || resp.Receipt.CacheCreation1hTokens != 300 || resp.Receipt.CostNanoUSD != 3_840_000 {
		t.Fatalf("unexpected receipt cache/nano fields: %+v", resp.Receipt)
	}
	if row.CachedInputTokens <= row.InputTokens {
		t.Fatalf("expected cached_input_tokens (%d) > input_tokens (%d)", row.CachedInputTokens, row.InputTokens)
	}
	var trace map[string]any
	if err := json.Unmarshal([]byte(row.BillingTraceJSON), &trace); err != nil {
		t.Fatal(err)
	}
	if trace["protocol"] != "anthropic" || trace["compiled_ast_hash"] != compiled.Hash() || trace["matched_tier"] != "default" {
		t.Fatalf("unexpected billing_trace: %#v", trace)
	}

	replayed, err := f.gateway.GenerateChat(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	if replayed.Receipt == nil || replayed.Receipt.ID != resp.Receipt.ID || f.calls.Load() != 1 || f.count(t, "llm_usage_records") != 1 {
		t.Fatalf("replay did not reuse original receipt: calls=%d count=%d", f.calls.Load(), f.count(t, "llm_usage_records"))
	}
}

func TestGatewayBillingTokenTernaryBoundsPG(t *testing.T) {
	f := newRuntimeFixture(t, 10_000_000, 5, nil)
	if err := f.db.Exec(`UPDATE llm_models SET context_window=100, max_output_tokens=40 WHERE tenant_id=? AND id=?`, f.tenant, f.model).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`UPDATE llm_task_policy_versions SET max_output_tokens=40 WHERE tenant_id=? AND id=?`, f.tenant, f.policy).Error; err != nil {
		t.Fatal(err)
	}

	var maxInput int64
	if err := f.db.Raw(`SELECT max_input_tokens FROM llm_models WHERE tenant_id=? AND id=?`, f.tenant, f.model).Scan(&maxInput).Error; err != nil {
		t.Fatal(err)
	}
	if maxInput != 60 {
		t.Fatalf("generated max_input_tokens=%d, want 60", maxInput)
	}

	t.Run("output_tokens_exceeded", func(t *testing.T) {
		req := f.request("bounds-output-exceeded")
		req.MaxTokens = 41
		_, err := f.gateway.GenerateChat(context.Background(), req)
		assertRuntimeHTTPStatus(t, err, "llm.output_tokens_exceeded", 422)
		if f.calls.Load() != 0 || f.count(t, "llm_reservations") != 0 || f.count(t, "llm_usage_records") != 0 {
			t.Fatalf("oversized output dispatched or charged: calls=%d", f.calls.Load())
		}
	})

	t.Run("input_tokens_exceeded", func(t *testing.T) {
		req := f.request("bounds-input-exceeded")
		req.MaxTokens = 10
		req.Messages = []d.ChatMessage{{Role: d.ChatMessageRoleUser, Content: strings.Repeat("token ", 120)}}
		_, err := f.gateway.GenerateChat(context.Background(), req)
		assertRuntimeHTTPStatus(t, err, "llm.input_tokens_exceeded", 422)
		if f.calls.Load() != 0 || f.count(t, "llm_reservations") != 0 || f.count(t, "llm_usage_records") != 0 {
			t.Fatalf("oversized input dispatched or charged: calls=%d", f.calls.Load())
		}
	})

	t.Run("budget_reserve_ternary_bounds", func(t *testing.T) {
		_, err := f.budget.Reserve(context.Background(), d.ReserveInput{
			TenantID: f.tenant, InvocationID: uuid.NewString(), PolicyVersionID: f.policy, ModelID: f.model,
			Attempt: 1, InputTokens: 10, MaxOutputTokens: 41,
		})
		if !errors.Is(err, d.ErrOutputTokensExceeded) {
			t.Fatalf("err=%v, want ErrOutputTokensExceeded", err)
		}
		_, err = f.budget.Reserve(context.Background(), d.ReserveInput{
			TenantID: f.tenant, InvocationID: uuid.NewString(), PolicyVersionID: f.policy, ModelID: f.model,
			Attempt: 1, InputTokens: 61, MaxOutputTokens: 10,
		})
		if !errors.Is(err, d.ErrInputTokensExceeded) {
			t.Fatalf("err=%v, want ErrInputTokensExceeded", err)
		}
		res, err := f.budget.Reserve(context.Background(), d.ReserveInput{
			TenantID: f.tenant, InvocationID: uuid.NewString(), PolicyVersionID: f.policy, ModelID: f.model,
			Attempt: 1, InputTokens: 60, MaxOutputTokens: 40,
		})
		if err != nil {
			t.Fatalf("exact boundary Reserve failed: %v", err)
		}
		if err := f.budget.ReleasePrepared(context.Background(), res); err != nil {
			t.Fatal(err)
		}
	})
}

func TestGatewayBillingVisionGatePG(t *testing.T) {
	f := newRuntimeFixture(t, 10_000_000, 5, nil)

	imgB64 := testPNGImageBase64(t, 64, 64)
	visionReq := f.request("vision-denied-chat")
	visionReq.Messages = []d.ChatMessage{{
		Role: d.ChatMessageRoleUser,
		ContentBlocks: []d.ContentBlock{
			{Type: d.ContentBlockText, Text: "describe"},
			{Type: d.ContentBlockImageBase64, MimeType: "image/png", Data: imgB64},
		},
	}}
	_, err := f.gateway.GenerateChat(context.Background(), visionReq)
	assertRuntimeHTTPStatus(t, err, "llm.vision_not_supported", 422)
	if f.calls.Load() != 0 || f.count(t, "llm_reservations") != 0 || f.count(t, "llm_usage_records") != 0 {
		t.Fatalf("non-vision rejection dispatched or charged: calls=%d", f.calls.Load())
	}

	// Enable vision capability and retry with a fresh operation key.
	if err := f.db.Exec(`UPDATE llm_models SET capabilities=ARRAY['text','tools','structured','vision'] WHERE tenant_id=? AND id=?`, f.tenant, f.model).Error; err != nil {
		t.Fatal(err)
	}
	allowedReq := visionReq
	allowedReq.ExecutionKey = "vision-allowed-chat"
	resp, err := f.gateway.GenerateChat(context.Background(), allowedReq)
	if err != nil || resp.Receipt == nil || resp.Receipt.CostMicros != 20 || f.calls.Load() != 1 {
		t.Fatalf("vision-enabled request failed: resp=%+v err=%v calls=%d", resp, err, f.calls.Load())
	}

	// Verify image model without vision capability rejects ReferenceImages with 422 and zero charge.
	imgModel := uuid.NewString()
	compiledImg, err := billingexpr.Compile(`v1:tier("default", image_count * 0.04)`)
	if err != nil {
		t.Fatal(err)
	}
	var providerID string
	if err := f.db.Raw(`SELECT provider_id FROM llm_models WHERE tenant_id=? AND id=?`, f.tenant, f.model).Scan(&providerID).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO llm_models(id,tenant_id,provider_id,upstream_name,title,vendor,model_type,capabilities,context_window,max_output_tokens,metadata,enabled) VALUES(?,?,?,'img-no-vision','Image No Vision','openai','image',ARRAY['image'],4096,1024,'{"image_api_mode":"openai_images"}'::jsonb,true)`, imgModel, f.tenant, providerID).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO llm_channel_models(tenant_id,channel_id,model_id,upstream_model) VALUES(?,?,?,'img-no-vision')`, f.tenant, f.channel, imgModel).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO llm_pricing_revisions(tenant_id,model_id,version,input_micros_per_million,output_micros_per_million,cache_micros_per_million,expr_source,compiled_ast_hash,effective_at) VALUES(?,?,1,0,0,0,?,?,clock_timestamp()-interval '1 minute')`, f.tenant, imgModel, compiledImg.Source(), compiledImg.Hash()).Error; err != nil {
		t.Fatal(err)
	}
	_, err = f.gateway.GenerateImage(context.Background(), d.ImageGenerationRequest{
		TenantID:        f.tenant,
		ModelID:         imgModel,
		ExecutionKey:    "img-vision-denied",
		Prompt:          "edit character",
		ReferenceImages: []string{"https://example.invalid/ref.png"},
	})
	assertRuntimeHTTPStatus(t, err, "llm.vision_not_supported", 422)
	if f.calls.Load() != 1 || f.count(t, "llm_usage_records") != 1 {
		t.Fatalf("non-vision image edit dispatched or charged: calls=%d usageCount=%d", f.calls.Load(), f.count(t, "llm_usage_records"))
	}
}

func TestGatewayBillingSpecializedPipelinesPG(t *testing.T) {
	f := newRuntimeFixture(t, 10_000_000, 10, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/images/generations":
			_, _ = fmt.Fprint(w, `{"data":[{"b64_json":"aW1nMQ=="},{"b64_json":"aW1nMg=="}]}`)
		case "/v1/systemone":
			_, _ = fmt.Fprint(w, `{"model":"jev","answers":{"decision":{"type":"choice","choice":"worldview","probabilities":{"worldview":0.95,"draft":0.05}}},"usage":{"input_tokens":64}}`)
		case "/v1/embeddings":
			vec0 := make([]float32, 64)
			vec1 := make([]float32, 64)
			vec0[0] = 0.5
			vec1[1] = 0.25
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "text-embedding-3-small",
				"data": []map[string]any{
					{"index": 0, "embedding": vec0},
					{"index": 1, "embedding": vec1},
				},
				"usage": map[string]any{"prompt_tokens": 12, "total_tokens": 12},
			})
		case "/v2/rerank":
			_, _ = fmt.Fprint(w, `{"model":"rerank-v3.5","results":[{"index":1,"relevance_score":0.95},{"index":0,"relevance_score":0.25}],"meta":{"tokens":{"input_tokens":42}}}`)
		default:
			t.Fatalf("unexpected specialized pipeline path: %s", r.URL.Path)
		}
	})

	var baseURL, providerID string
	if err := f.db.Raw(`SELECT base_url, provider_id FROM llm_channels WHERE tenant_id=? AND id=?`, f.tenant, f.channel).Row().Scan(&baseURL, &providerID); err != nil {
		t.Fatal(err)
	}
	var keyLocator string
	if err := f.db.Raw(`SELECT secret_locator FROM llm_keys WHERE tenant_id=? AND id=?`, f.tenant, f.key).Scan(&keyLocator).Error; err != nil {
		t.Fatal(err)
	}

	type specializedSpec struct {
		name         string
		modelType    string
		protocol     string
		capabilities []string
		maxOutput    int64
		embedDims    *int64
		metadata     string
		expr         string
		upstream     string
		wantNano     int64
	}
	dims64 := int64(64)
	specs := []specializedSpec{
		{
			name: "image", modelType: "image", protocol: "openai",
			capabilities: []string{"image"}, maxOutput: 1024,
			metadata: `{"image_api_mode":"openai_images"}`,
			expr:     `v1:tier("default", image_count * 0.04)`, upstream: "gpt-image-2",
			wantNano: 80_000_000,
		},
		{
			name: "decision", modelType: "decision", protocol: "typesafe",
			capabilities: []string{"decision"}, maxOutput: 0,
			metadata: `{}`,
			expr:     `v1:tier("default", p * 0.5)`, upstream: "jev",
			wantNano: 32_000,
		},
		{
			name: "embedding", modelType: "embedding", protocol: "openai",
			capabilities: []string{"embedding"}, maxOutput: 0, embedDims: &dims64,
			metadata: `{}`,
			expr:     `v1:tier("default", p * 0.1)`, upstream: "text-embedding-3-small",
			wantNano: 1_200,
		},
		{
			name: "rerank", modelType: "rerank", protocol: "openai",
			capabilities: []string{"rerank"}, maxOutput: 0,
			metadata: `{"rerank_wire_format":"cohere_v2"}`,
			expr:     `v1:tier("default", p * 0.2)`, upstream: "rerank-v3.5",
			wantNano: 8_400,
		},
	}

	modelIDs := map[string]string{}
	bindings := []SecretBinding{{ProviderID: providerID, Ref: d.SecretRef{Kind: "env", Locator: keyLocator, Version: "v1"}}}

	for _, sp := range specs {
		provID := uuid.NewString()
		if sp.protocol == "openai" {
			provID = providerID
		} else {
			if err := f.db.Exec(`INSERT INTO llm_providers(id,tenant_id,code,title,protocol,enabled) VALUES(?,?,?,?,?,true)`, provID, f.tenant, "spec_"+sp.name, sp.name, sp.protocol).Error; err != nil {
				t.Fatal(err)
			}
			bindings = append(bindings, SecretBinding{ProviderID: provID, Ref: d.SecretRef{Kind: "env", Locator: keyLocator, Version: "v1"}})
		}
		mID, chID, kID := uuid.NewString(), uuid.NewString(), uuid.NewString()
		modelIDs[sp.name] = mID
		compiled, err := billingexpr.Compile(sp.expr)
		if err != nil {
			t.Fatal(err)
		}
		capsLiteral := "ARRAY['" + strings.Join(sp.capabilities, "','") + "']"
		if err := f.db.Exec(`INSERT INTO llm_models(id,tenant_id,provider_id,upstream_name,title,vendor,model_type,capabilities,context_window,max_output_tokens,embedding_dimensions,metadata,enabled) VALUES(?,?,?,?,?,?,?,`+capsLiteral+`,8192,?,?,?::jsonb,true)`,
			mID, f.tenant, provID, sp.upstream, sp.name, sp.protocol, sp.modelType, sp.maxOutput, sp.embedDims, sp.metadata).Error; err != nil {
			t.Fatal(err)
		}
		chURL := baseURL
		if err := f.db.Exec(`INSERT INTO llm_channels(id,tenant_id,provider_id,title,protocol,base_url,weight,rpm,concurrency,enabled) VALUES(?,?,?,?,?,?,100,1000,10,true)`,
			chID, f.tenant, provID, "ch-"+sp.name, sp.protocol, chURL).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Exec(`INSERT INTO llm_channel_models(tenant_id,channel_id,model_id,upstream_model) VALUES(?,?,?,?)`, f.tenant, chID, mID, sp.upstream).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Exec(`INSERT INTO llm_keys(id,tenant_id,channel_id,title,secret_kind,secret_locator,secret_version,fingerprint,weight,rpm,concurrency,enabled) VALUES(?,?,?,?,'env',?,'v1',repeat('d',64),100,1000,10,true)`,
			kID, f.tenant, chID, "key-"+sp.name, keyLocator).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Exec(`INSERT INTO llm_key_protocols(tenant_id,key_id,protocol) VALUES(?,?,?)`,
			f.tenant, kID, sp.protocol).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Exec(`INSERT INTO llm_pricing_revisions(tenant_id,model_id,version,input_micros_per_million,output_micros_per_million,cache_micros_per_million,expr_source,compiled_ast_hash,effective_at) VALUES(?,?,1,0,0,0,?,?,clock_timestamp()-interval '1 minute')`,
			f.tenant, mID, compiled.Source(), compiled.Hash()).Error; err != nil {
			t.Fatal(err)
		}
	}

	rawBindings, err := json.Marshal(bindings)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("LLM_SECRET_BINDINGS", string(rawBindings))

	ctx := context.Background()
	imgReq := d.ImageGenerationRequest{
		TenantID: f.tenant, ModelID: modelIDs["image"], ExecutionKey: "spec-image-op",
		Model: "gpt-image-2", Prompt: "ancient scroll", N: 2,
	}
	imgRes, err := f.gateway.GenerateImage(ctx, imgReq)
	if err != nil || len(imgRes.Images) != 2 {
		t.Fatalf("GenerateImage failed: res=%+v err=%v", imgRes, err)
	}
	imgReplay, err := f.gateway.GenerateImage(ctx, imgReq)
	if err != nil || len(imgReplay.Images) != 2 {
		t.Fatalf("GenerateImage replay failed: %v", err)
	}

	decReq := d.DecisionRequest{
		TenantID: f.tenant, ModelID: modelIDs["decision"], ExecutionKey: "spec-decision-op",
		Model: "jev", Prompt: "Route?", Context: "Lore edit", Candidates: []string{"worldview", "draft"},
	}
	decRes, err := f.gateway.Decide(ctx, decReq)
	if err != nil || decRes.Selected != "worldview" {
		t.Fatalf("Decide failed: res=%+v err=%v", decRes, err)
	}
	decReplay, err := f.gateway.Decide(ctx, decReq)
	if err != nil || decReplay.Selected != "worldview" {
		t.Fatalf("Decide replay failed: %v", err)
	}

	embReq := d.EmbeddingRequest{
		TenantID: f.tenant, ModelID: modelIDs["embedding"], ExecutionKey: "spec-embedding-op",
		Model: "text-embedding-3-small", Inputs: []string{"chunk 1", "chunk 2"},
	}
	embRes, err := f.gateway.Embeddings(ctx, embReq)
	if err != nil || len(embRes.Vectors) != 2 || len(embRes.Vectors[0]) != 64 {
		t.Fatalf("Embeddings failed: res=%+v err=%v", embRes, err)
	}
	embReplay, err := f.gateway.Embeddings(ctx, embReq)
	if err != nil || len(embReplay.Vectors) != 2 {
		t.Fatalf("Embeddings replay failed: %v", err)
	}

	rerReq := d.RerankRequest{
		TenantID: f.tenant, ModelID: modelIDs["rerank"], ExecutionKey: "spec-rerank-op",
		Model: "rerank-v3.5", Query: "sword", Documents: []string{"doc0", "doc1"},
	}
	rerRes, err := f.gateway.Rerank(ctx, rerReq)
	if err != nil || len(rerRes.Results) != 2 || rerRes.Results[0].Index != 1 {
		t.Fatalf("Rerank failed: res=%+v err=%v", rerRes, err)
	}
	rerReplay, err := f.gateway.Rerank(ctx, rerReq)
	if err != nil || len(rerReplay.Results) != 2 || rerReplay.Results[0].Index != 1 {
		t.Fatalf("Rerank replay failed: %v", err)
	}

	if f.calls.Load() != 4 || f.count(t, "llm_reservations") != 4 || f.count(t, "llm_usage_records") != 4 {
		t.Fatalf("expected exactly 4 dispatches/reservations/usage records across 4 pipelines + 4 replays, got calls=%d res=%d usage=%d",
			f.calls.Load(), f.count(t, "llm_reservations"), f.count(t, "llm_usage_records"))
	}
	for _, sp := range specs {
		var got struct {
			CostNanoUSD int64
			Status      string
		}
		if err := f.db.Raw(`SELECT cost_nano_usd, status FROM llm_usage_records WHERE tenant_id=? AND model_id=?`, f.tenant, modelIDs[sp.name]).Scan(&got).Error; err != nil {
			t.Fatal(err)
		}
		if got.Status != "succeeded" || got.CostNanoUSD != sp.wantNano {
			t.Fatalf("pipeline %s usage mismatch: got=%+v wantNano=%d", sp.name, got, sp.wantNano)
		}
	}
}

type walletAdminAuthorizer struct{}

func (walletAdminAuthorizer) Authorize(_ context.Context, p identity.Principal, _ string, _ ...string) (identity.Principal, error) {
	return p, nil
}

func TestGatewayBillingTwoPhaseWalletPG(t *testing.T) {
	f := newRuntimeFixture(t, 10_000_000, 5, nil)

	userID := uuid.NewString()
	passwordHash, err := identity.HashPassword("wallet-test-password")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO platform_users(id,email,display_name,password_hash) VALUES(?,?,?,?)`,
		userID, userID+"@example.invalid", "Wallet Tester", passwordHash).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO platform_memberships(tenant_id,user_id,roles) VALUES(?,?,ARRAY['creator'])`,
		f.tenant, userID).Error; err != nil {
		t.Fatal(err)
	}

	walletBudget, err := application.NewBudget(application.BudgetOptions{
		Repository: NewBudgetRepository(f.manager),
		UoW:        f.manager,
		Identity:   walletAdminAuthorizer{},
		OnEvent:    func(context.Context, d.BudgetEvent) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	adminPrincipal := identity.Principal{TenantID: f.tenant, UserID: userID, Audience: "admin", Roles: []string{"operator"}}
	creatorPrincipal := identity.Principal{TenantID: f.tenant, UserID: userID, Audience: "creator", Roles: []string{"creator"}}

	// Group ratio 0.8, pre-consume multiplier 1.5 -> Phase 1 hold is 1.2x of ceiling, Phase 2 settles at 0.8x of actual.
	if _, err := walletBudget.CreateBillingGroup(context.Background(), adminPrincipal, d.BillingGroupInput{
		Code: "vip", Name: "VIP Group", GroupRatio: 0.8, PreConsumeMultiplier: 1.5, IsDefault: true,
	}); err != nil {
		t.Fatal(err)
	}
	const initialBalance int64 = 500_000
	wallet, err := walletBudget.AdjustWallet(context.Background(), adminPrincipal, userID, d.WalletAdjustInput{
		DeltaNanoUSD: initialBalance, TxKind: "recharge", Note: "initial test recharge",
	})
	if err != nil || wallet.BalanceNanoUSD != initialBalance || wallet.GroupCode != "vip" {
		t.Fatalf("wallet recharge failed: %+v err=%v", wallet, err)
	}

	// 1. Phase 1 pre_consume_hold -> Phase 2 settle_refund (actual usage << MaxTokens=100).
	actorCtx := d.WithGatewayActorUserID(context.Background(), userID)
	req := f.request("wallet-two-phase-chat")
	req.MaxTokens = 100
	resp, err := f.gateway.GenerateChat(actorCtx, req)
	if err != nil {
		t.Fatal(err)
	}
	// Upstream returns 10 input + 5 output -> base = (10*1.0 + 5*2.0) = 20_000 nanoUSD * group_ratio 0.8 = 16_000 nanoUSD.
	var resRow struct {
		ID               string
		ActorUserID      string
		BillingGroupCode string
		FrozenGroupRatio float64
		ReservedNanoUSD  int64
		SettledNanoUSD   int64
		Status           string
	}
	if err := f.db.Raw(`SELECT id, actor_user_id, billing_group_code, frozen_group_ratio, reserved_nano_usd, settled_nano_usd, status FROM llm_reservations WHERE tenant_id=? AND invocation_id=(SELECT id FROM llm_generation_invocations WHERE tenant_id=? AND operation_key=?)`,
		f.tenant, f.tenant, "wallet-two-phase-chat").Scan(&resRow).Error; err != nil {
		t.Fatal(err)
	}
	if resRow.Status != "settled" || resRow.ActorUserID != userID || resRow.BillingGroupCode != "vip" ||
		resRow.SettledNanoUSD != 16_000 || resRow.ReservedNanoUSD <= resRow.SettledNanoUSD {
		t.Fatalf("unexpected two-phase reservation row: %+v", resRow)
	}

	var txRows []struct {
		TxKind              string
		AmountNanoUSD       int64
		BalanceAfterNanoUSD int64
	}
	if err := f.db.Raw(`SELECT tx_kind, amount_nano_usd, balance_after_nano_usd FROM llm_wallet_transactions WHERE tenant_id=? AND user_id=? ORDER BY created_at ASC, id ASC`, f.tenant, userID).Scan(&txRows).Error; err != nil {
		t.Fatal(err)
	}
	if len(txRows) != 3 || txRows[0].TxKind != "recharge" ||
		txRows[1].TxKind != "pre_consume_hold" || txRows[1].AmountNanoUSD != -resRow.ReservedNanoUSD ||
		txRows[2].TxKind != "settle_refund" || txRows[2].AmountNanoUSD != (resRow.ReservedNanoUSD-resRow.SettledNanoUSD) ||
		txRows[2].BalanceAfterNanoUSD != (initialBalance-resRow.SettledNanoUSD) {
		t.Fatalf("unexpected wallet transaction sequence after settle_refund: %+v", txRows)
	}
	if resp.Receipt == nil || resp.Receipt.CostNanoUSD != 16_000 {
		t.Fatalf("receipt missing CostNanoUSD=16000: %+v", resp.Receipt)
	}

	summary, err := walletBudget.GetCreatorWalletSummary(context.Background(), creatorPrincipal)
	if err != nil || summary.Wallet.BalanceNanoUSD != (initialBalance-16_000) ||
		summary.Wallet.TotalConsumedNanoUSD != 16_000 || len(summary.RecentReceipts) != 1 || summary.GroupRatio != 0.8 {
		t.Fatalf("unexpected creator wallet summary: %+v err=%v", summary, err)
	}

	// 2. Phase 1 pre_consume_hold -> release_hold on undispatched abort.
	abortedRes, err := f.budget.Reserve(context.Background(), d.ReserveInput{
		TenantID: f.tenant, InvocationID: uuid.NewString(), PolicyVersionID: f.policy, ModelID: f.model,
		ActorUserID: &userID, Attempt: 1, InputTokens: 20, MaxOutputTokens: 50,
	})
	if err != nil || abortedRes.ReservedNanoUSD <= 0 {
		t.Fatalf("reserve for release_hold failed: %+v err=%v", abortedRes, err)
	}
	if err := f.budget.ReleasePrepared(context.Background(), abortedRes); err != nil {
		t.Fatal(err)
	}
	var releaseTx struct {
		TxKind              string
		AmountNanoUSD       int64
		BalanceAfterNanoUSD int64
	}
	if err := f.db.Raw(`SELECT tx_kind, amount_nano_usd, balance_after_nano_usd FROM llm_wallet_transactions WHERE tenant_id=? AND user_id=? AND reference_id=? AND tx_kind='release_hold'`,
		f.tenant, userID, abortedRes.ID).Scan(&releaseTx).Error; err != nil {
		t.Fatal(err)
	}
	if releaseTx.TxKind != "release_hold" || releaseTx.AmountNanoUSD != abortedRes.ReservedNanoUSD ||
		releaseTx.BalanceAfterNanoUSD != (initialBalance-16_000) {
		t.Fatalf("unexpected release_hold transaction: %+v", releaseTx)
	}

	// 3. Insufficient balance -> ErrWalletInsufficient (429) with zero charge & zero dispatch.
	wallets, err := walletBudget.ListWallets(context.Background(), adminPrincipal, d.WalletListQuery{Limit: 10, UserID: userID})
	if err != nil || len(wallets) != 1 {
		t.Fatalf("list wallets: %+v err=%v", wallets, err)
	}
	drainDelta := -(wallets[0].BalanceNanoUSD - 1) // Leave 1 nanoUSD, well below hold.
	if _, err := walletBudget.AdjustWallet(context.Background(), adminPrincipal, userID, d.WalletAdjustInput{
		DeltaNanoUSD: drainDelta, TxKind: "admin_adjust", Note: "drain for insufficient test",
	}); err != nil {
		t.Fatal(err)
	}
	callsBefore := f.calls.Load()
	_, err = f.gateway.GenerateChat(actorCtx, f.request("wallet-insufficient-op"))
	assertRuntimeHTTPStatus(t, err, "llm.wallet_insufficient", 429)
	if f.calls.Load() != callsBefore {
		t.Fatalf("insufficient wallet call still dispatched upstream")
	}
	var balanceAfter int64
	if err := f.db.Raw(`SELECT balance_nano_usd FROM llm_user_wallets WHERE tenant_id=? AND user_id=?`, f.tenant, userID).Scan(&balanceAfter).Error; err != nil {
		t.Fatal(err)
	}
	if balanceAfter != 1 {
		t.Fatalf("insufficient wallet balance mutated: got %d, want 1", balanceAfter)
	}
}

func TestGatewayMultiProtocolKeyIsolationAndPerChannelPricingPG(t *testing.T) {
	f := newRuntimeFixture(t, 10_000_000, 5, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"choices":[{"message":{"content":"route-priced"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150}}`)
	})

	// Channel A (fixture default channel) gets an anthropic key (mismatched protocol -> must NOT be chosen)
	// and a dedicated model-scoped openai key (must be chosen over wildcard key) + channel override pricing (5x default).
	dedicatedKeyID := uuid.NewString()
	mismatchedProtoKeyID := uuid.NewString()
	keyDedicatedEnv := "INKLORE_TEST_DED_" + strings.ToUpper(strings.ReplaceAll(dedicatedKeyID, "-", ""))
	keyMismatchEnv := "INKLORE_TEST_MIS_" + strings.ToUpper(strings.ReplaceAll(mismatchedProtoKeyID, "-", ""))
	t.Setenv(keyDedicatedEnv, "dedicated-openai-secret")
	t.Setenv(keyMismatchEnv, "mismatched-anthropic-secret")

	var providerID, baseURL string
	if err := f.db.Raw(`SELECT provider_id, base_url FROM llm_channels WHERE tenant_id=? AND id=?`, f.tenant, f.channel).Row().Scan(&providerID, &baseURL); err != nil {
		t.Fatal(err)
	}
	overrideExpr := `v1:tier("channel_a", p * 5.0 + c * 10.0)`
	compiledOverride, err := billingexpr.Compile(overrideExpr)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`UPDATE llm_budgets SET usd_to_cny_rate=1.000000 WHERE tenant_id=?`, []any{f.tenant}},
		{`INSERT INTO llm_key_protocols(tenant_id,key_id,protocol) VALUES(?,?,'openai') ON CONFLICT DO NOTHING`, []any{f.tenant, f.key}},
		{`INSERT INTO llm_keys(id,tenant_id,channel_id,title,secret_kind,secret_locator,secret_version,fingerprint,weight,rpm,concurrency,enabled) VALUES(?,?,?,'Anthropic Only','env',?,'v1',repeat('b',64),999,1000,5,true)`, []any{mismatchedProtoKeyID, f.tenant, f.channel, keyMismatchEnv}},
		{`INSERT INTO llm_key_protocols(tenant_id,key_id,protocol) VALUES(?,?,'anthropic')`, []any{f.tenant, mismatchedProtoKeyID}},
		{`INSERT INTO llm_keys(id,tenant_id,channel_id,title,secret_kind,secret_locator,secret_version,fingerprint,weight,rpm,concurrency,enabled) VALUES(?,?,?,'Model Scoped OpenAI','env',?,'v1',repeat('c',64),10,1000,5,true)`, []any{dedicatedKeyID, f.tenant, f.channel, keyDedicatedEnv}},
		{`INSERT INTO llm_key_protocols(tenant_id,key_id,protocol) VALUES(?,?,'openai')`, []any{f.tenant, dedicatedKeyID}},
		{`INSERT INTO llm_key_models(tenant_id,key_id,model_id) VALUES(?,?,?)`, []any{f.tenant, dedicatedKeyID, f.model}},
		{`INSERT INTO llm_pricing_revisions(tenant_id,model_id,channel_id,protocol,version,input_micros_per_million,output_micros_per_million,cache_micros_per_million,expr_source,compiled_ast_hash,effective_at) VALUES(?,?,?,?,1,5000000,10000000,0,?,?,clock_timestamp()-interval '1 minute')`, []any{f.tenant, f.model, f.channel, "openai", compiledOverride.Source(), compiledOverride.Hash()}},
	} {
		if err := f.db.Exec(stmt.sql, stmt.args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	_ = baseURL
	bindings, _ := json.Marshal([]SecretBinding{
		{ProviderID: providerID, Ref: d.SecretRef{Kind: "env", Locator: "INKLORE_TEST_GATEWAY_" + strings.ToUpper(strings.ReplaceAll(f.key, "-", "")), Version: "v1"}},
		{ProviderID: providerID, Ref: d.SecretRef{Kind: "env", Locator: keyDedicatedEnv, Version: "v1"}},
		{ProviderID: providerID, Ref: d.SecretRef{Kind: "env", Locator: keyMismatchEnv, Version: "v1"}},
	})
	t.Setenv("LLM_SECRET_BINDINGS", string(bindings))

	resp, err := f.gateway.GenerateChat(context.Background(), f.request("channel-pricing-and-key-scope"))
	if err != nil {
		t.Fatal(err)
	}
	if resp.Receipt == nil || resp.Receipt.KeyID == nil || *resp.Receipt.KeyID != dedicatedKeyID {
		t.Fatalf("expected dedicated model-scoped key %s, got receipt=%+v", dedicatedKeyID, resp.Receipt)
	}
	// Channel A pricing: (100 * 5.0 + 50 * 10.0) / 1e6 USD = 1,000,000 nanoUSD = 1,000 micros at 1.0 rate.
	if resp.Receipt.CostNanoUSD != 1_000_000 || resp.Receipt.CostMicros != 1_000 {
		t.Fatalf("expected channel override billing (1000000 nanoUSD / 1000 micros), got %+v", resp.Receipt)
	}
}

func TestGatewayBillingZeroTenantLimitWalletGatedPG(t *testing.T) {
	f := newRuntimeFixture(t, 0, 5, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"choices":[{"message":{"content":"wallet-gated-zero-limit"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}`)
	})
	if err := f.db.Exec(`UPDATE llm_budgets SET usd_to_cny_rate=1.000000 WHERE tenant_id=?`, f.tenant).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Unattributed system call (ActorUserID == nil) must still fail closed with llm.budget_exceeded when daily_limit_micros == 0.
	_, err := f.gateway.GenerateChat(context.Background(), f.request("zero-limit-no-actor"))
	assertRuntimeHTTPStatus(t, err, "llm.budget_exceeded", 429)

	// 2. Funded user wallet succeeds even when daily_limit_micros == 0, and settles wallet + usage + budget_days cleanly.
	userID := uuid.NewString()
	passwordHash := strings.Repeat("x", 60)
	if err := f.db.Exec(`INSERT INTO platform_users(id,email,display_name,password_hash) VALUES(?,?,?,?)`,
		userID, userID+"@example.invalid", "Zero Limit Tester", passwordHash).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO platform_memberships(tenant_id,user_id,roles) VALUES(?,?,ARRAY['creator'])`,
		f.tenant, userID).Error; err != nil {
		t.Fatal(err)
	}
	walletBudget, err := application.NewBudget(application.BudgetOptions{
		Repository: NewBudgetRepository(f.manager),
		UoW:        f.manager,
		Identity:   walletAdminAuthorizer{},
		OnEvent:    func(context.Context, d.BudgetEvent) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	adminPrincipal := identity.Principal{TenantID: f.tenant, UserID: userID, Audience: "admin", Roles: []string{"operator"}}
	if _, err := walletBudget.CreateBillingGroup(context.Background(), adminPrincipal, d.BillingGroupInput{
		Code: "default", Name: "Default Group", GroupRatio: 1.0, PreConsumeMultiplier: 1.0, IsDefault: true,
	}); err != nil {
		t.Fatal(err)
	}
	const initialBalance int64 = 500_000
	if _, err := walletBudget.AdjustWallet(context.Background(), adminPrincipal, userID, d.WalletAdjustInput{
		DeltaNanoUSD: initialBalance, TxKind: "recharge", Note: "zero-limit test",
	}); err != nil {
		t.Fatal(err)
	}

	actorCtx := d.WithGatewayActorUserID(context.Background(), userID)
	resp, err := f.gateway.GenerateChat(actorCtx, f.request("zero-limit-with-wallet"))
	if err != nil {
		t.Fatalf("wallet-gated call with daily_limit_micros=0 failed: %v", err)
	}
	if resp.Receipt == nil || resp.Receipt.CostNanoUSD != 20_000 {
		t.Fatalf("unexpected receipt for zero-limit wallet call: %+v", resp.Receipt)
	}
	var usageActorCount int64
	if err := f.db.Raw(`SELECT count(*) FROM llm_usage_records WHERE tenant_id=? AND id=? AND actor_user_id=?`, f.tenant, resp.Receipt.ID, userID).Scan(&usageActorCount).Error; err != nil || usageActorCount != 1 {
		t.Fatalf("expected actor_user_id=%s persisted on usage record, count=%d err=%v", userID, usageActorCount, err)
	}
	var walletConsumed int64
	if err := f.db.Raw(`SELECT total_consumed_nano_usd FROM llm_user_wallets WHERE tenant_id=? AND user_id=?`, f.tenant, userID).Scan(&walletConsumed).Error; err != nil || walletConsumed != 20_000 {
		t.Fatalf("expected wallet total_consumed_nano_usd=20000, got %d err=%v", walletConsumed, err)
	}

	var dayState struct {
		SpentMicros int64
		OverBudget  bool
	}
	if err := f.db.Raw(`SELECT spent_micros, over_budget FROM llm_budget_days WHERE tenant_id=?`, f.tenant).Scan(&dayState).Error; err != nil {
		t.Fatal(err)
	}
	if dayState.SpentMicros != 20 || dayState.OverBudget {
		t.Fatalf("unexpected budget day state when daily_limit_micros=0: %+v", dayState)
	}

	// 3. Unfunded user wallet with daily_limit_micros == 0 fails with llm.wallet_insufficient (429).
	poorUserID := uuid.NewString()
	if err := f.db.Exec(`INSERT INTO platform_users(id,email,display_name,password_hash) VALUES(?,?,?,?)`,
		poorUserID, poorUserID+"@example.invalid", "Unfunded Tester", passwordHash).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO platform_memberships(tenant_id,user_id,roles) VALUES(?,?,ARRAY['creator'])`,
		f.tenant, poorUserID).Error; err != nil {
		t.Fatal(err)
	}
	_, err = f.gateway.GenerateChat(d.WithGatewayActorUserID(context.Background(), poorUserID), f.request("zero-limit-no-wallet"))
	assertRuntimeHTTPStatus(t, err, "llm.wallet_insufficient", 429)
}
