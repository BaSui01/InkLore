package infrastructure

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	d "InkLore/internal/agent/domain"
)

func TestWebSearchRunner_SearXNGSuccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]string{
				{"title": "Tang Dynasty", "content": "Historical context", "url": "https://example.org/tang"},
			},
		})
	}))
	defer srv.Close()

	runner := newWebSearchRunner(WebSearchConfig{SearxngURLs: srv.URL, HTTPClient: srv.Client()})
	output, err := runner.Execute(context.Background(), json.RawMessage(`{"query":"唐代科举","max_results":3}`))
	if err != nil {
		t.Fatalf("expected success, got error: %v", err)
	}
	if output["provider"] != "searxng" {
		t.Fatalf("expected provider searxng, got %v", output["provider"])
	}
	encoded, err := json.Marshal(output)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	if err := validateToolDocument(json.RawMessage(WebSearchOutputSchema), encoded); err != nil {
		t.Fatalf("output failed schema validation: %v", err)
	}
}

func TestToolExecutor_RegistersWebSearch(t *testing.T) {
	executor := NewToolExecutor(nil)
	if _, ok := executor.handlers[webSearchToolKey]; !ok {
		t.Fatalf("expected %s handler to be registered", webSearchToolKey)
	}
	if _, ok := executor.handlers[platformUTCNowKey]; !ok {
		t.Fatalf("expected %s handler to be registered", platformUTCNowKey)
	}
	if !sameSchema(executor.handlers[webSearchToolKey].tool.InputSchema, WebSearchInputSchema) {
		t.Fatalf("web_search input schema mismatch")
	}
	if !sameSchema(executor.handlers[webSearchToolKey].tool.OutputSchema, WebSearchOutputSchema) {
		t.Fatalf("web_search output schema mismatch")
	}
	if err := validateToolDocument(json.RawMessage(WebSearchInputSchema), []byte(`{"query":"长安十二时辰","max_results":5}`)); err != nil {
		t.Fatalf("valid web_search input rejected: %v", err)
	}
	if err := validateToolDocument(json.RawMessage(WebSearchInputSchema), []byte(`{}`)); err == nil {
		t.Fatalf("expected empty query input to be rejected")
	}
	_ = d.ToolExecutionAvailable
}
