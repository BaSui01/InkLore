package infrastructure

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	d "InkLore/internal/llm/domain"
)

func TestExtractProbeSuccessDetails(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		protocol    string
		modelType   string
		body        string
		wantModel   string
		wantPreview string
		wantUsage   *d.ChannelTestUsage
	}{
		{
			name:        "openai chat completion with usage",
			protocol:    protocolOpenAI,
			modelType:   d.ModelTypeLLM,
			body:        `{"model":"gpt-4o-mini","choices":[{"message":{"content":"pong\nready"}}],"usage":{"prompt_tokens":9,"completion_tokens":2,"total_tokens":11}}`,
			wantModel:   "gpt-4o-mini",
			wantPreview: "pong ready",
			wantUsage:   &d.ChannelTestUsage{InputTokens: 9, OutputTokens: 2, TotalTokens: 11},
		},
		{
			name:        "openai responses output_text",
			protocol:    protocolResponses,
			modelType:   d.ModelTypeLLM,
			body:        `{"model":"gpt-4.1-mini","output_text":"hello responses","usage":{"input_tokens":5,"output_tokens":3}}`,
			wantModel:   "gpt-4.1-mini",
			wantPreview: "hello responses",
			wantUsage:   &d.ChannelTestUsage{InputTokens: 5, OutputTokens: 3, TotalTokens: 8},
		},
		{
			name:        "anthropic messages",
			protocol:    protocolAnthropic,
			modelType:   d.ModelTypeLLM,
			body:        `{"model":"claude-3-5-sonnet","content":[{"type":"text","text":"pong from claude"}],"usage":{"input_tokens":12,"output_tokens":4}}`,
			wantModel:   "claude-3-5-sonnet",
			wantPreview: "pong from claude",
			wantUsage:   &d.ChannelTestUsage{InputTokens: 12, OutputTokens: 4, TotalTokens: 16},
		},
		{
			name:        "gemini generateContent with usageMetadata",
			protocol:    protocolGemini,
			modelType:   d.ModelTypeLLM,
			body:        `{"modelVersion":"gemini-2.5-flash","candidates":[{"content":{"parts":[{"text":"pong gemini"}]}}],"usageMetadata":{"promptTokenCount":7,"candidatesTokenCount":3,"totalTokenCount":10}}`,
			wantModel:   "gemini-2.5-flash",
			wantPreview: "pong gemini",
			wantUsage:   &d.ChannelTestUsage{InputTokens: 7, OutputTokens: 3, TotalTokens: 10},
		},
		{
			name:        "gemini interactions GA steps",
			protocol:    protocolGeminiInteractions,
			modelType:   d.ModelTypeLLM,
			body:        `{"model":"gemini-2.5-pro","steps":[{"type":"thought","content":[{"type":"thought","text":""}]},{"type":"model","content":[{"type":"text","text":"pong interactions"}]}]}`,
			wantModel:   "gemini-2.5-pro",
			wantPreview: "pong interactions",
		},
		{
			name:        "decision structured response",
			protocol:    protocolOpenAI,
			modelType:   d.ModelTypeDecision,
			body:        `{"model":"gpt-6-luna","decisions":[{"question":"ok","score":0.99}]}`,
			wantModel:   "gpt-6-luna",
			wantPreview: `{"decisions":[{"question":"ok","score":0.99}]}`,
		},
		{
			name:        "embedding vector dimensions",
			protocol:    protocolOpenAI,
			modelType:   d.ModelTypeEmbedding,
			body:        `{"model":"text-embedding-3-small","data":[{"embedding":[0.1,0.2,0.3]}],"usage":{"prompt_tokens":2,"total_tokens":2}}`,
			wantModel:   "text-embedding-3-small",
			wantPreview: "vectors=1, dim=3",
			wantUsage:   &d.ChannelTestUsage{InputTokens: 2, OutputTokens: 0, TotalTokens: 2},
		},
		{
			name:        "image response omits base64 payload",
			protocol:    protocolOpenAI,
			modelType:   d.ModelTypeImage,
			body:        `{"data":[{"b64_json":"iVBORw0KGgoAAAANSUhEUgAAAAUA_SECRET_LARGE_BASE64"}]}`,
			wantModel:   "",
			wantPreview: "images=1",
		},
	}

	for _, tc := range tests {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gotModel, gotPreview, gotUsage := extractProbeSuccessDetails(tc.protocol, tc.modelType, []byte(tc.body))
			if gotModel != tc.wantModel {
				t.Fatalf("responseModel = %q, want %q", gotModel, tc.wantModel)
			}
			if gotPreview != tc.wantPreview {
				t.Fatalf("preview = %q, want %q", gotPreview, tc.wantPreview)
			}
			if (gotUsage == nil) != (tc.wantUsage == nil) {
				t.Fatalf("usage = %#v, want %#v", gotUsage, tc.wantUsage)
			}
			if tc.wantUsage != nil && *gotUsage != *tc.wantUsage {
				t.Fatalf("usage = %#v, want %#v", *gotUsage, *tc.wantUsage)
			}
		})
	}
}

func TestExtractProbeSanitizationAndHeaders(t *testing.T) {
	t.Parallel()

	headers := http.Header{}
	headers.Set("OpenAI-Request-Id", "req_abc123")
	if got := extractUpstreamRequestID(headers); got != "req_abc123" {
		t.Fatalf("extractUpstreamRequestID = %q, want req_abc123", got)
	}

	rawSecretBody := `{"choices":[{"message":{"content":"Authorization: Bearer sk-secret-abcdef1234567890"}}],"model":"gpt-4o"}`
	_, preview, _ := extractProbeSuccessDetails(protocolOpenAI, d.ModelTypeLLM, []byte(rawSecretBody))
	if strings.Contains(preview, "sk-secret-abcdef1234567890") {
		t.Fatalf("preview leaked secret token: %q", preview)
	}

	longText := strings.Repeat("甲乙丙丁", 80)
	snipped := sanitizeProbeSnippet(longText, 20)
	if !strings.HasSuffix(snipped, "…") {
		t.Fatalf("expected truncated snippet to end with ellipsis, got %q", snipped)
	}
}

func TestProbeDiagnosticHints(t *testing.T) {
	t.Parallel()

	if hint := buildHTTPStatusDiagnosticHint(http.StatusUnauthorized, protocolTypeSafe, d.ModelTypeDecision, "jev", "none"); !strings.Contains(hint, "添加密钥") {
		t.Fatalf("unexpected 401 no-key hint: %q", hint)
	}
	if hint := buildHTTPStatusDiagnosticHint(http.StatusUnauthorized, protocolOpenAI, d.ModelTypeLLM, "gpt-4o", "stored_key"); !strings.Contains(hint, protocolOpenAI) {
		t.Fatalf("unexpected 401 stored-key hint: %q", hint)
	}
	if hint := buildHTTPStatusDiagnosticHint(http.StatusNotFound, protocolTypeSafe, d.ModelTypeDecision, "jev", "stored_key"); !strings.Contains(hint, "jev") {
		t.Fatalf("unexpected 404 hint: %q", hint)
	}
	if hint := buildTransportDiagnosticHint("上游服务连接握手超时 (TLS timeout)"); !strings.Contains(hint, "超时") {
		t.Fatalf("unexpected timeout hint: %q", hint)
	}
	if hint := buildTransportDiagnosticHint("上游服务地址解析失败 (DNS lookup failed)"); !strings.Contains(hint, "域名") {
		t.Fatalf("unexpected DNS hint: %q", hint)
	}
}

func TestProbeSecurityAndEndpointParity(t *testing.T) {
	t.Parallel()

	for _, host := range []string{"localhost:8080", "127.0.0.1:8080", "[::1]:8080", "::1"} {
		if !isLoopbackProbeHost(host) {
			t.Fatalf("expected loopback host %q to be allowed for local http probe", host)
		}
	}
	for _, host := range []string{"192.168.1.10", "10.0.0.1:8080", "169.254.169.254", "service.local"} {
		if isLoopbackProbeHost(host) {
			t.Fatalf("expected non-loopback host %q to be rejected from local http bypass", host)
		}
	}

	epOpenAI, _, _, _, err := buildProbeRequest(protocolOpenAI, d.ModelTypeLLM, nil, "https://api.example.com/v1", "k", "gpt-4o")
	if err != nil || epOpenAI != "https://api.example.com/v1/chat/completions" {
		t.Fatalf("openai endpoint = %q, err=%v", epOpenAI, err)
	}
	epOpenAIBare, _, _, _, err := buildProbeRequest(protocolOpenAI, d.ModelTypeLLM, nil, "https://api.example.com", "k", "gpt-4o")
	if err != nil || epOpenAIBare != "https://api.example.com/v1/chat/completions" {
		t.Fatalf("openai bare endpoint = %q, err=%v", epOpenAIBare, err)
	}
	epOpenAICustom, _, _, _, err := buildProbeRequest(protocolOpenAI, d.ModelTypeLLM, nil, "https://proxy.example.com/compatible-mode/v1", "k", "gpt-4o")
	if err != nil || epOpenAICustom != "https://proxy.example.com/compatible-mode/v1/chat/completions" {
		t.Fatalf("openai custom prefix endpoint = %q, err=%v", epOpenAICustom, err)
	}
	epResponsesBare, _, _, _, err := buildProbeRequest(protocolResponses, d.ModelTypeLLM, nil, "https://ai.example.com", "k", "gpt-6-luna")
	if err != nil || epResponsesBare != "https://ai.example.com/v1/responses" {
		t.Fatalf("responses bare endpoint = %q, err=%v", epResponsesBare, err)
	}
	_, _, _, body, err := buildProbeRequest(protocolTypeSafe, d.ModelTypeDecision, nil, "https://ts.example.com", "k", "jev")
	if err != nil || !strings.Contains(string(body), `"question"`) || strings.Contains(string(body), `"instructions"`) {
		t.Fatalf("unexpected typesafe probe payload: %s (err=%v)", string(body), err)
	}
}

func TestProbeRejectsNonJSONHTMLResponse(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/responses" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<!doctype html><html><title>New API</title></html>"))
	}))
	defer srv.Close()

	resp, err := srv.Client().Post(srv.URL+"/v1/responses", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("http post: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	rawResp, _ := io.ReadAll(resp.Body)

	res := buildProbeHTTPResult(resp, rawResp, 12, srv.URL+"/v1/responses", http.MethodPost, "gpt-6-luna", d.ModelTypeLLM, protocolResponses, "k", "stored_key")
	if res.OK {
		t.Fatalf("expected OK=false when upstream returns HTML, got %+v", res)
	}
	if res.ErrorDetail != "upstream returned non-JSON response" {
		t.Fatalf("unexpected error_detail: %q", res.ErrorDetail)
	}
}
