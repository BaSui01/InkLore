package infrastructure

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"testing"

	d "InkLore/internal/llm/domain"
)

func TestOpenAIModelsAndPricingEnrichment(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/models":
			_, _ = w.Write([]byte(`{
				"data": [
					{
						"id": "gpt-6-luna",
						"owned_by": "sub2api",
						"supported_endpoint_types": ["openai", "openai-response", "anthropic", "gemini"]
					},
					{
						"id": "gpt-image-2.6-flare",
						"owned_by": "openai",
						"supported_endpoint_types": ["image-generation", "openai"]
					},
					{
						"id": "jev-latest",
						"owned_by": "task plugin",
						"supported_endpoint_types": ["openai"]
					},
					{
						"id": "bad-expr-model",
						"owned_by": "openai",
						"supported_endpoint_types": ["openai"]
					}
				]
			}`))
		case "/api/pricing":
			if r.Header.Get("Authorization") != "" {
				t.Fatalf("pricing probe must not forward Authorization header")
			}
			_, _ = w.Write([]byte(`{
				"data": [
					{
						"model_name": "gpt-6-luna",
						"description": "High-throughput reasoning model",
						"icon": "OpenAI",
						"tags": "推理,工具,文件,多模态,1.1M",
						"supported_endpoint_types": ["openai", "openai-response", "anthropic", "gemini"],
						"billing_expr": "len <= 272000 ? tier(\"0_272k\", p * 0.1 + cr * 0.01 + c * 0.5) : tier(\"272k_plus\", p * 0.2 + cr * 0.02 + c * 0.75)"
					},
					{
						"model_name": "gpt-image-2.6-flare",
						"icon": "OpenAI",
						"tags": "图像生成, 图像编辑, 多模态, 快速",
						"supported_endpoint_types": ["image-generation", "openai"],
						"billing_expr": "tier(\"base\", p * 5 + img_o * 30)"
					},
					{
						"model_name": "jev-latest",
						"supported_endpoint_types": ["openai"],
						"billing_expr": "tier(\"base\", u(\"input_tokens\") * 0.1 / 1000000)"
					},
					{
						"model_name": "bad-expr-model",
						"supported_endpoint_types": ["openai"],
						"billing_expr": "unknown_helper(p)"
					}
				]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := srv.Client()
	items, err := doFetchOpenAIModels(context.Background(), client, srv.URL+"/v1/models", "sk-test")
	if err != nil {
		t.Fatalf("doFetchOpenAIModels failed: %v", err)
	}
	pricing := fetchNewAPIPricingMetadata(context.Background(), client, mustParseURL(t, srv.URL))
	enrichUpstreamItemsWithPricing(items, pricing)
	for i := range items {
		finalizeUpstreamItem(&items[i])
	}

	if len(items) != 4 {
		t.Fatalf("expected 4 items, got %d", len(items))
	}

	luna := items[0]
	if luna.ContextWindow != 1_100_000 {
		t.Fatalf("expected luna context_window 1100000, got %d", luna.ContextWindow)
	}
	if luna.Vendor != "openai" || luna.ModelType != d.ModelTypeLLM {
		t.Fatalf("unexpected luna vendor/type: %s / %s", luna.Vendor, luna.ModelType)
	}
	for _, capName := range []string{"text", "vision", "tools", "reasoning"} {
		if !slices.Contains(luna.Capabilities, capName) {
			t.Fatalf("expected capability %q in %v", capName, luna.Capabilities)
		}
	}
	if luna.SuggestedExprSource == "" {
		t.Fatalf("expected compiled suggested_expr_source for luna")
	}

	img := items[1]
	if img.ModelType != d.ModelTypeImage {
		t.Fatalf("expected image model_type, got %q", img.ModelType)
	}
	if !slices.Contains(img.Capabilities, "image") || !slices.Contains(img.Capabilities, "vision") {
		t.Fatalf("expected image+vision capabilities, got %v", img.Capabilities)
	}
	if img.SuggestedExprSource != `v1:tier("base", p * 5 + img_o * 30)` {
		t.Fatalf("unexpected image suggested_expr_source: %q", img.SuggestedExprSource)
	}

	jev := items[2]
	if jev.SuggestedExprSource != `v1:tier("base", u("input_tokens") * 0.1 / 1000000)` {
		t.Fatalf("expected u() expr to compile cleanly, got %q", jev.SuggestedExprSource)
	}
	badExpr := items[3]
	if badExpr.SuggestedExprSource != "" {
		t.Fatalf("expected invalid billing_expr to be omitted, got %q", badExpr.SuggestedExprSource)
	}
}

func TestGeminiModelsMetadataExtraction(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"models": [
				{
					"name": "models/gemini-4-neon",
					"displayName": "Gemini 4 Neon",
					"description": "Fast reasoning model with 1M context window",
					"inputTokenLimit": 1048576,
					"outputTokenLimit": 65536,
					"supportedGenerationMethods": ["generateContent", "streamGenerateContent"],
					"thinking": true
				}
			]
		}`))
	}))
	defer srv.Close()

	items, err := fetchGeminiModels(context.Background(), srv.Client(), srv.URL, "gem-key")
	if err != nil {
		t.Fatalf("fetchGeminiModels failed: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected 1 item, got %d", len(items))
	}
	got := items[0]
	if got.ID != "gemini-4-neon" || got.ContextWindow != 1048576 || got.MaxOutputTokens != 65536 {
		t.Fatalf("unexpected gemini metadata: %+v", got)
	}
	if got.ModelType != d.ModelTypeLLM || !slices.Contains(got.Capabilities, "reasoning") {
		t.Fatalf("expected llm with reasoning capability, got %+v", got)
	}
}

func mustParseURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse url %q: %v", raw, err)
	}
	return u
}
