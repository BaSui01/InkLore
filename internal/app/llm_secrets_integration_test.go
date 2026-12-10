package app_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"InkLore/internal/app/adapters"
	llma "InkLore/internal/llm/application"
	llmd "InkLore/internal/llm/domain"
	llmi "InkLore/internal/llm/infrastructure"
	llmh "InkLore/internal/llm/transport/http"
	"InkLore/internal/platform/audit"
	"InkLore/internal/platform/cursor"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/outbox"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestLLMSecretReferencesHTTPPG(t *testing.T) {
	f := newQuestionFixture(t)
	tenant := f.principal.TenantID
	t.Setenv("LLM_SECRET_PEPPER", "")
	t.Setenv("ENCRYPTION_KEY", "")
	const envName = "INKLORE_TEST_HTTP_SECRET_REF"
	const credential = "isolated-credential-must-never-be-stored-or-returned"
	t.Setenv(envName, credential)
	if err := f.db.Exec(`UPDATE platform_memberships SET roles=ARRAY['creator','operator'] WHERE tenant_id=? AND user_id=?`, tenant, f.principal.UserID).Error; err != nil {
		t.Fatal(err)
	}
	admin, err := f.identity.Login(context.Background(), identity.LoginInput{Email: f.principal.UserID + "@example.invalid", Password: "isolated-question-password", TenantID: tenant, Audience: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	f.token = admin.AccessToken
	var provider string
	if err := f.db.Raw(`SELECT id FROM llm_providers WHERE tenant_id=?`, tenant).Scan(&provider).Error; err != nil {
		t.Fatal(err)
	}
	bindings, err := json.Marshal([]llmi.SecretBinding{
		{ProviderID: provider, Ref: llmd.SecretRef{Kind: "env", Locator: envName, Version: "v1"}},
		{ProviderID: provider, Ref: llmd.SecretRef{Kind: "env", Locator: envName, Version: "v2"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("LLM_SECRET_BINDINGS", string(bindings))
	channel := uuid.NewString()
	if err := f.db.Exec(`INSERT INTO llm_channels(id,tenant_id,provider_id,title,protocol,base_url,weight,rpm,concurrency,enabled) VALUES(?,?,?,'HTTP secret fixture','openai','https://example.invalid',1,10,1,true)`, channel, tenant, provider).Error; err != nil {
		t.Fatal(err)
	}
	audits := audit.New(f.manager)
	events, err := outbox.New(f.manager, outbox.Options{})
	if err != nil {
		t.Fatal(err)
	}
	newServer := func() *httptest.Server {
		t.Helper()
		secrets, err := adapters.NewLLMSecrets()
		if err != nil {
			t.Fatal(err)
		}
		catalog, err := llma.NewCatalog(llma.CatalogOptions{
			Repository: f.gateway.store, UoW: f.manager, Identity: adapters.LLMAuthorizer{Service: f.identity}, Secrets: secrets,
			OnMutation: func(ctx context.Context, m llma.Mutation) error {
				request, trace := uuid.NewString(), strings.ReplaceAll(uuid.NewString(), "-", "")
				_, err := audits.Append(ctx, audit.Record{TenantID: tenant, ActorID: &admin.Principal.UserID, Audience: "admin", Action: "llm.catalog_mutation", ResourceID: &m.ID, Outcome: "succeeded", RequestID: request, TraceID: trace})
				if err != nil {
					return err
				}
				_, err = events.Publish(ctx, outbox.PublishInput{TenantID: tenant, Producer: "llm", EventType: "llm.catalog_mutation", AggregateID: m.ID, AggregateRevision: m.Revision, Payload: outbox.Payload{ResourceKind: "keys", Topic: "resource.changed", RequestID: request, TraceID: trace}})
				return err
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		budget, err := llma.NewBudget(llma.BudgetOptions{Repository: llmi.NewBudgetRepository(f.manager), UoW: f.manager, Identity: adapters.LLMAuthorizer{Service: f.identity}, OnEvent: func(context.Context, llmd.BudgetEvent) error {
			return errors.New("credential metadata must not mutate budget")
		}})
		if err != nil {
			t.Fatal(err)
		}
		idem, err := idempotency.New(f.manager, bytes.Repeat([]byte{4}, 32))
		if err != nil {
			t.Fatal(err)
		}
		codec, err := cursor.New(bytes.Repeat([]byte{5}, 32))
		if err != nil {
			t.Fatal(err)
		}
		handler, err := llmh.NewHandler(llmh.HTTPOptions{Catalog: catalog, Budget: budget, Identity: f.identity, Idempotency: idem, Cursor: codec})
		if err != nil {
			t.Fatal(err)
		}
		router := gin.New()
		handler.Register(router)
		server := httptest.NewServer(router)
		t.Cleanup(server.Close)
		return server
	}
	f.server = newServer()
	sealedIn := llmd.KeyInput{ChannelID: channel, Title: "Encrypted secret store key", Protocols: []string{"openai"}, APIKey: credential, Weight: 1, RPM: 10, Concurrency: 1, Enabled: true}
	status, raw, _, err := f.request("POST", "/v1/llm/keys", uuid.NewString(), sealedIn)
	if err != nil || status != 503 || bytes.Contains(raw, []byte(credential)) {
		t.Fatalf("missing pepper did not safely reject key write: %d %s %v", status, raw, err)
	}
	f.assertScalar(t, 0, `SELECT count(*) FROM llm_keys WHERE tenant_id=?`, tenant)
	t.Setenv("LLM_SECRET_PEPPER", strings.Repeat("p", 32))
	f.server = newServer()
	t.Setenv("JWT_SIGNING_KEY", "isolated-jwt-key-not-authorized-for-llm")
	envRejected := llmd.KeyInput{ChannelID: channel, Title: "Environment reference", Protocols: []string{"openai"}, SecretRef: llmd.SecretRef{Kind: "env", Locator: envName, Version: "v1"}, Weight: 1, RPM: 10, Concurrency: 1, Enabled: true}
	status, raw, _, err = f.request("POST", "/v1/llm/keys", uuid.NewString(), envRejected)
	if err != nil || status != 422 || bytes.Contains(raw, []byte(credential)) {
		t.Fatalf("env secret_ref over HTTP was not rejected with 422: %d %s %v", status, raw, err)
	}
	for _, ref := range []llmd.SecretRef{
		{Kind: "plain", Locator: "UPPERCASE_SECRET", Version: "v1"},
		{Kind: "env", Locator: credential, Version: "v1"},
		{Kind: "env", Locator: "enc:v1:legacy", Version: "v1"},
		{Kind: "secret_store", Locator: credential, Version: "v1"},
	} {
		invalid := llmd.KeyInput{ChannelID: channel, Title: "Invalid ref", Protocols: []string{"openai"}, SecretRef: ref, Weight: 1, RPM: 10, Concurrency: 1, Enabled: true}
		status, raw, _, err = f.request("POST", "/v1/llm/keys", uuid.NewString(), invalid)
		if err != nil || status != 422 || bytes.Contains(raw, []byte(ref.Locator)) {
			t.Fatalf("raw reference validation: status=%d error=%v", status, err)
		}
	}
	status, raw, _, err = f.request("POST", "/v1/llm/keys", uuid.NewString(), sealedIn)
	if err != nil || status != 201 || bytes.Contains(raw, []byte(credential)) {
		t.Fatalf("valid api_key seal write: %d %s %v", status, raw, err)
	}
	var response struct {
		Data llmd.Key `json:"data"`
	}
	if err := json.Unmarshal(raw, &response); err != nil || response.Data.SecretRef.Kind != "secret_store" || response.Data.SecretRef.Locator != "****" {
		t.Fatalf("sealed key response leaked or lost mask: %s %v", raw, err)
	}
	f.assertScalar(t, 1, `SELECT count(*) FROM llm_keys WHERE tenant_id=? AND secret_kind='secret_store' AND secret_locator='secret://db/encrypted' AND encrypted_secret<>''`, tenant)
	var stored struct {
		EncryptedSecret string
		Fingerprint     string
	}
	if err := f.db.Raw(`SELECT encrypted_secret, fingerprint FROM llm_keys WHERE tenant_id=? AND id=?`, tenant, response.Data.ID).Scan(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored.EncryptedSecret, credential) || len(stored.Fingerprint) != 64 {
		t.Fatalf("encrypted secret or fingerprint invalid: fpLen=%d", len(stored.Fingerprint))
	}
	decrypted, err := llmi.DecryptKeySecret(stored.EncryptedSecret)
	if err != nil || string(decrypted) != credential {
		t.Fatalf("sealed secret decrypt mismatch: err=%v", err)
	}
	f.assertScalar(t, 1, `SELECT count(*) FROM platform_audit_events WHERE tenant_id=? AND action='llm.catalog_mutation'`, tenant)
	path := "/v1/llm/keys/" + response.Data.ID
	status, raw, _, err = f.request("GET", path, "", nil)
	if err != nil || status != 200 || bytes.Contains(raw, []byte(credential)) {
		t.Fatalf("key readback leaked secret: status=%d error=%v", status, err)
	}
	if err := json.Unmarshal(raw, &response); err != nil || response.Data.SecretRef.Locator != "****" {
		t.Fatal("key readback was not masked")
	}
	rotatedSecret := "rotated-isolated-credential-never-stored-in-plaintext"
	update := map[string]any{"channel_id": channel, "title": sealedIn.Title, "protocols": []string{"openai"}, "api_key": rotatedSecret, "weight": 1, "rpm": 10, "concurrency": 1, "enabled": true, "expected_revision": response.Data.Revision}
	key := uuid.NewString()
	for i := 0; i < 2; i++ {
		status, raw, _, err = f.request("PUT", path, key, update)
		if err != nil || status != 200 || bytes.Contains(raw, []byte(rotatedSecret)) {
			t.Fatalf("secret rotation/replay: status=%d error=%v", status, err)
		}
	}
	f.assertScalar(t, 2, `SELECT revision FROM llm_keys WHERE tenant_id=? AND id=?`, tenant, response.Data.ID)
	f.assertScalar(t, 2, `SELECT count(*) FROM platform_audit_events WHERE tenant_id=? AND action='llm.catalog_mutation'`, tenant)
}
