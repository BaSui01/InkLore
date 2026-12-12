package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

// These local HTTP fixtures verify the gateway's wire behavior. They are not
// evidence of successful calls to a live model provider.
func TestChatTokenLimitWireContract(t *testing.T) {
	cases := []struct {
		protocol, model, field string
	}{
		{protocolOpenAI, "gpt-4o", "max_tokens"},
		{protocolOpenAI, "o3-mini", "max_completion_tokens"},
		{protocolOpenAI, "gpt-5", "max_completion_tokens"},
		{protocolOpenAI, "deepseek-reasoner", "max_tokens"},
		{protocolOpenAI, "deepseek-r1", "max_tokens"},
		{protocolOpenAI, "qwen3-max", "max_tokens"},
		{protocolOpenAI, "gemini-2.5-pro", "max_tokens"},
	}
	for _, tc := range cases {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/%s/stream=%t", tc.protocol, tc.model, stream), func(t *testing.T) {
				var payload map[string]any
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" {
						t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					}
					if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
						t.Errorf("decode request: %v", err)
						http.Error(w, "invalid request", 400)
						return
					}
					if stream {
						w.Header().Set("Content-Type", "text/event-stream")
						fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
						return
					}
					fmt.Fprint(w, `{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`)
				}))
				defer server.Close()
				router := localChatRouter(server, tc.protocol)
				req := domain.TextGenerationRequest{Model: tc.model, MaxTokens: 1024}
				var err error
				if stream {
					err = router.GenerateChatStream(context.Background(), req)
				} else {
					_, err = router.GenerateChat(context.Background(), req)
				}
				if err != nil {
					t.Fatal(err)
				}
				if payload[tc.field] != float64(1024) {
					t.Fatalf("%s = %v, want 1024", tc.field, payload[tc.field])
				}
				other := "max_completion_tokens"
				if tc.field == other {
					other = "max_tokens"
				}
				if _, exists := payload[other]; exists {
					t.Fatalf("request sends incompatible additional %s", other)
				}
			})
		}
	}
}

func TestChatRejectsInvalidSuccessResponses(t *testing.T) {
	for _, body := range []string{
		`{}`,
		`{"choices":[]}`,
		`{"error":{"message":"api_key=credential-secret at https://provider.test/?key=secret"}}`,
		`{"error":{}}`,
	} {
		t.Run(body, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, body)
			}))
			defer server.Close()
			router := localChatRouter(server, protocolOpenAI)
			recorder := &chatUsageRecorder{}
			router.usageRecorder = recorder
			_, err := router.GenerateChat(context.Background(), domain.TextGenerationRequest{Model: "gpt-4o"})
			assertSafeUpstreamError(t, err, http.StatusBadGateway)
			if len(recorder.records) != 1 || recorder.records[0].Status != domain.UsageStatusFailed {
				t.Fatalf("invalid response recorded as success: %+v", recorder.records)
			}
		})
	}
}

func TestChatHTTPErrorIsSanitizedAndClassifiable(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprint(w, `{"error":{"message":"api_key=credential-secret at https://provider.test/?key=secret"}}`)
	}))
	defer server.Close()
	router := localChatRouter(server, protocolOpenAI)
	_, err := router.GenerateChat(context.Background(), domain.TextGenerationRequest{Model: "gpt-4o"})
	assertSafeUpstreamError(t, err, http.StatusTooManyRequests)
}

func TestChatStreamRejectsFailedOrTruncatedResponses(t *testing.T) {
	partialTool := "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call-1\",\"function\":{\"name\":\"write\",\"arguments\":\"{}\"}}]}}]}\n\n"
	for name, body := range map[string]string{
		"empty":               "",
		"missing_choices":     "data: [DONE]\n\n",
		"json_instead_of_sse": `{"error":{"message":"failure"}}`,
		"truncated_tool_call": partialTool,
		"invalid_event":       partialTool + "data: invalid\n\ndata: [DONE]\n\n",
		"embedded_error":      partialTool + "data: {\"error\":{\"message\":\"api_key=credential-secret at https://provider.test/?key=secret\"}}\n\n",
		"empty_error":         "data: {\"error\":{}}\n\ndata: [DONE]\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			committed := false
			_, err := decodeOpenAIChatStream(context.Background(), strings.NewReader(body), domain.TextGenerationRequest{
				OnToolCalls: func([]domain.ToolCall) { committed = true },
				OnUsage:     func(*domain.TokenUsage) { committed = true },
			})
			if err == nil || committed {
				t.Fatalf("failed stream reported success or committed results: err=%v committed=%t", err, committed)
			}
			if name == "truncated_tool_call" && !errors.Is(err, io.ErrUnexpectedEOF) {
				t.Fatalf("truncated stream error = %v", err)
			}
			if name == "embedded_error" || name == "empty_error" {
				assertSafeUpstreamError(t, err, http.StatusBadGateway)
			}
		})
	}
}

func TestChatStreamCompletedToolsAndUsage(t *testing.T) {
	body := "data:{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call-1\",\"function\":{\"name\":\"write\",\"arguments\":\"{\"}}]}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n" +
		"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2,\"total_tokens\":5}}\n\ndata: [DONE]\n\n"
	var calls []domain.ToolCall
	var usage *domain.TokenUsage
	result, err := decodeOpenAIChatStream(context.Background(), strings.NewReader(body), domain.TextGenerationRequest{
		OnToolCalls: func(value []domain.ToolCall) { calls = value },
		OnUsage:     func(value *domain.TokenUsage) { usage = value },
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(calls) != 1 || calls[0].ID != "call-1" || calls[0].Function.Name != "write" || calls[0].Function.Arguments != "{}" {
		t.Fatalf("incomplete tool call: %+v", calls)
	}
	if usage == nil || result != usage || usage.TotalTokens != 5 {
		t.Fatalf("missing final usage: %+v", usage)
	}
}

func TestChatStreamRetainsMeasuredUsageOnFailure(t *testing.T) {
	tool := "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call-1\",\"function\":{\"name\":\"write\",\"arguments\":\"{}\"}}]}}]}\n\n"
	usage := "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15,\"prompt_tokens_details\":{\"cached_tokens\":2}}}\n\n"
	for name, tail := range map[string]string{
		"disconnect before DONE": "",
		"malformed next event":   "data: invalid\n\n",
		"provider error":         "data: {\"error\":{\"message\":\"upstream failed\"}}\n\n",
		"downstream callback":    "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\ndata: [DONE]\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			callbacks, committed := 0, false
			var measured *domain.TokenUsage
			result, err := decodeOpenAIChatStream(context.Background(), strings.NewReader(tool+usage+tail), domain.TextGenerationRequest{
				OnTextChunk: func(string) error { return errors.New("downstream disconnected") },
				OnToolCalls: func([]domain.ToolCall) { committed = true },
				OnUsage: func(value *domain.TokenUsage) {
					callbacks++
					measured = value
				},
			})
			if err == nil || committed || callbacks != 1 || measured == nil || result != measured || measured.PromptTokens != 10 || measured.CompletionTokens != 5 || measured.CachedTokens != 2 {
				t.Fatalf("failure lost measured usage or committed tools: error=%v callbacks=%d committed=%t usage=%+v", err, callbacks, committed, measured)
			}
			if name == "disconnect before DONE" && !errors.Is(err, io.ErrUnexpectedEOF) {
				t.Fatalf("missing completion was treated as success: %v", err)
			}
		})
	}
}

func TestChatStreamPropagatesFlushCallbackFailure(t *testing.T) {
	callbackErr := errors.New("downstream disconnected")
	for _, reasoning := range []bool{false, true} {
		t.Run(fmt.Sprint(reasoning), func(t *testing.T) {
			content := "<t"
			if reasoning {
				content = "<think>"
			}
			body := "data: {\"choices\":[{\"delta\":{\"content\":\"" + content + "\"}}]}\n\n"
			if reasoning {
				body += "data: {\"choices\":[{\"delta\":{\"content\":\"</t\"}}]}\n\n"
			}
			body += "data: [DONE]\n\n"
			req := domain.TextGenerationRequest{
				OnTextChunk:      func(string) error { return callbackErr },
				OnReasoningChunk: func(string) error { return callbackErr },
			}
			_, err := decodeOpenAIChatStream(context.Background(), strings.NewReader(body), req)
			if !errors.Is(err, callbackErr) {
				t.Fatalf("flush callback failure lost: %v", err)
			}
		})
	}
}

func TestChatStreamPreservesCancellationAtEOF(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := decodeOpenAIChatStream(ctx, strings.NewReader(""), domain.TextGenerationRequest{})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation lost: %v", err)
	}
}

func localChatRouter(server *httptest.Server, protocol string) *ProviderRouter {
	return &ProviderRouter{client: server.Client(), apiKey: "test-key", baseURL: server.URL, protocol: protocol, isLiveAPI: true}
}

type chatUsageRecorder struct{ records []domain.UsageRecord }

func (r *chatUsageRecorder) Record(_ context.Context, record domain.UsageRecord) {
	r.records = append(r.records, record)
}

func assertSafeUpstreamError(t *testing.T, err error, status int) {
	t.Helper()
	var upstream domain.HTTPStatusError
	if !errors.As(err, &upstream) || upstream.ProviderHTTPStatus() != status {
		t.Fatalf("missing upstream status %d: %v", status, err)
	}
	var appErr *platformerr.AppError
	if !errors.As(err, &appErr) || appErr.I18nKey != "llm.generation_failed" {
		t.Fatalf("unexpected application error: %v", err)
	}
	for _, value := range []string{err.Error(), fmt.Sprint(appErr.Args), appErr.I18nKey} {
		if strings.Contains(value, "credential-secret") || strings.Contains(value, "https://provider.test") {
			t.Fatal("upstream error leaks credentials or provider URL")
		}
	}
}

func TestOpenAIAdapters_OmitSamplingParamsWhenThinkingEnabled(t *testing.T) {
	thinkingOn := true
	thinkingOff := false
	target := upstreamTarget{
		supportedThinkingEfforts: []string{"off", "low", "medium", "high"},
	}

	t.Run("chat completions omits temperature and topP when thinking enabled", func(t *testing.T) {
		payload, err := buildOpenAIChatRequest(target, "gpt-5", domain.TextGenerationRequest{
			Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			Temperature:     0.6,
			TopP:            0.9,
			ThinkingEnabled: &thinkingOn,
			ReasoningEffort: "high",
		}, false)
		if err != nil {
			t.Fatalf("buildOpenAIChatRequest failed: %v", err)
		}
		if payload.Temperature != 0 || payload.TopP != 0 {
			t.Fatalf("expected temperature and topP omitted, got temp=%v topP=%v", payload.Temperature, payload.TopP)
		}
	})

	t.Run("chat completions preserves temperature and topP when thinking off", func(t *testing.T) {
		payload, err := buildOpenAIChatRequest(target, "gpt-4o", domain.TextGenerationRequest{
			Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			Temperature:     0.6,
			TopP:            0.9,
			ThinkingEnabled: &thinkingOff,
		}, false)
		if err != nil {
			t.Fatalf("buildOpenAIChatRequest failed: %v", err)
		}
		if payload.Temperature != 0.6 || payload.TopP != 0.9 {
			t.Fatalf("expected temperature=0.6 topP=0.9 preserved, got temp=%v topP=%v", payload.Temperature, payload.TopP)
		}
	})

	t.Run("responses omits temperature and topP when reasoning enabled", func(t *testing.T) {
		payload, err := buildResponsesRequest(nativeTextRequest{
			Model:                    "o3",
			Messages:                 []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			MaxTokens:                256,
			Temperature:              0.7,
			TopP:                     0.85,
			ThinkingEnabled:          &thinkingOn,
			ReasoningEffort:          "medium",
			SupportedThinkingEfforts: []string{"low", "medium", "high"},
		}, false)
		if err != nil {
			t.Fatalf("buildResponsesRequest failed: %v", err)
		}
		if payload.Reasoning == nil {
			t.Fatalf("expected reasoning config")
		}
		if payload.Temperature != 0 || payload.TopP != 0 {
			t.Fatalf("expected temperature and topP omitted, got temp=%v topP=%v", payload.Temperature, payload.TopP)
		}
	})

	t.Run("responses preserves temperature and topP when reasoning off", func(t *testing.T) {
		payload, err := buildResponsesRequest(nativeTextRequest{
			Model:           "gpt-4o",
			Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			MaxTokens:       256,
			Temperature:     0.7,
			TopP:            0.85,
			ThinkingEnabled: &thinkingOff,
		}, false)
		if err != nil {
			t.Fatalf("buildResponsesRequest failed: %v", err)
		}
		if payload.Temperature != 0.7 || payload.TopP != 0.85 {
			t.Fatalf("expected temperature=0.7 topP=0.85 preserved, got temp=%v topP=%v", payload.Temperature, payload.TopP)
		}
	})
}

func TestOpenAIAdapters_ServiceTierWireMapping(t *testing.T) {
	t.Run("resolveServiceTier omits standard and normalizes case", func(t *testing.T) {
		cases := []struct {
			tier     string
			fastMode bool
			want     string
		}{
			{"standard", false, ""},
			{"STANDARD", false, ""},
			{" standard ", true, ""},
			{"", false, ""},
			{"", true, "fast"},
			{"fast", false, "fast"},
			{"ultrafast", false, "ultrafast"},
		}
		for _, tc := range cases {
			if got := resolveServiceTier(tc.tier, tc.fastMode); got != tc.want {
				t.Fatalf("resolveServiceTier(%q, %v) = %q, want %q", tc.tier, tc.fastMode, got, tc.want)
			}
		}
	})

	t.Run("chat completions omits service_tier for standard and preserves fast", func(t *testing.T) {
		stdPayload, err := buildOpenAIChatRequest(upstreamTarget{}, "gpt-6-luna", domain.TextGenerationRequest{
			Messages:    []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			ServiceTier: "standard",
		}, false)
		if err != nil {
			t.Fatalf("buildOpenAIChatRequest standard failed: %v", err)
		}
		stdBytes, err := json.Marshal(stdPayload)
		if err != nil {
			t.Fatalf("marshal standard failed: %v", err)
		}
		if strings.Contains(string(stdBytes), `"service_tier"`) {
			t.Fatalf("expected standard service_tier omitted from wire JSON, got %s", stdBytes)
		}

		fastPayload, err := buildOpenAIChatRequest(upstreamTarget{}, "gpt-6-luna", domain.TextGenerationRequest{
			Messages:    []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			ServiceTier: "fast",
		}, false)
		if err != nil {
			t.Fatalf("buildOpenAIChatRequest fast failed: %v", err)
		}
		fastBytes, err := json.Marshal(fastPayload)
		if err != nil {
			t.Fatalf("marshal fast failed: %v", err)
		}
		if !strings.Contains(string(fastBytes), `"service_tier":"fast"`) {
			t.Fatalf("expected fast service_tier in wire JSON, got %s", fastBytes)
		}
	})

	t.Run("responses omits service_tier for standard and preserves ultrafast", func(t *testing.T) {
		stdPayload, err := buildResponsesRequest(nativeTextRequest{
			Model:       "gpt-6-luna",
			Messages:    []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			MaxTokens:   256,
			ServiceTier: "standard",
		}, false)
		if err != nil {
			t.Fatalf("buildResponsesRequest standard failed: %v", err)
		}
		stdBytes, err := json.Marshal(stdPayload)
		if err != nil {
			t.Fatalf("marshal standard failed: %v", err)
		}
		if strings.Contains(string(stdBytes), `"service_tier"`) {
			t.Fatalf("expected standard service_tier omitted from responses wire JSON, got %s", stdBytes)
		}

		ultraPayload, err := buildResponsesRequest(nativeTextRequest{
			Model:       "gpt-6-luna",
			Messages:    []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			MaxTokens:   256,
			ServiceTier: "ultrafast",
		}, false)
		if err != nil {
			t.Fatalf("buildResponsesRequest ultrafast failed: %v", err)
		}
		ultraBytes, err := json.Marshal(ultraPayload)
		if err != nil {
			t.Fatalf("marshal ultrafast failed: %v", err)
		}
		if !strings.Contains(string(ultraBytes), `"service_tier":"ultrafast"`) {
			t.Fatalf("expected ultrafast service_tier in responses wire JSON, got %s", ultraBytes)
		}
	})
}
