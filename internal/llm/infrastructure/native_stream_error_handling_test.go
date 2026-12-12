package infrastructure

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"InkLore/internal/llm/domain"
)

func TestNativeStreamsRejectPrematureEOFAndMalformedFrames(t *testing.T) {
	cases := []struct {
		name     string
		protocol string
		sseBody  string
		wantEOF  bool
		wantSub  string
	}{
		{
			name:     "anthropic_premature_eof",
			protocol: domain.ProtocolAnthropic,
			sseBody:  "event: message_start\ndata: {\"message\":{\"usage\":{\"input_tokens\":10}}}\n\nevent: content_block_delta\ndata: {\"delta\":{\"text\":\"partial\"}}\n\n",
			wantEOF:  true,
		},
		{
			name:     "anthropic_malformed_json",
			protocol: domain.ProtocolAnthropic,
			sseBody:  "event: content_block_delta\ndata: {bad-json\n\n",
			wantSub:  "malformed anthropic SSE frame",
		},
		{
			name:     "responses_premature_eof",
			protocol: domain.ProtocolResponses,
			sseBody:  "event: response.output_text.delta\ndata: {\"delta\":\"partial\"}\n\n",
			wantEOF:  true,
		},
		{
			name:     "responses_failed_event",
			protocol: domain.ProtocolResponses,
			sseBody:  "event: response.failed\ndata: {\"response\":{\"error\":{\"message\":\"upstream aborted\"}}}\n\n",
			wantSub:  "upstream aborted",
		},
		{
			name:     "responses_malformed_json",
			protocol: domain.ProtocolResponses,
			sseBody:  "event: response.output_text.delta\ndata: {bad-json\n\n",
			wantSub:  "malformed responses SSE frame",
		},
		{
			name:     "gemini_premature_eof_without_finish_reason",
			protocol: domain.ProtocolGemini,
			sseBody:  "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"partial\"}]}}],\"usageMetadata\":{\"promptTokenCount\":5,\"candidatesTokenCount\":2,\"totalTokenCount\":7}}\n\n",
			wantEOF:  true,
		},
		{
			name:     "gemini_malformed_json",
			protocol: domain.ProtocolGemini,
			sseBody:  "data: {bad-json\n\n",
			wantSub:  "malformed gemini SSE frame",
		},
		{
			name:     "gemini_interactions_premature_eof",
			protocol: domain.ProtocolInteractions,
			sseBody:  "event: step.delta\ndata: {\"delta\":{\"type\":\"text\",\"text\":\"partial\"}}\n\n",
			wantEOF:  true,
		},
		{
			name:     "gemini_interactions_failed_event",
			protocol: domain.ProtocolInteractions,
			sseBody:  "event: interaction.failed\ndata: {\"response\":{\"error\":{\"message\":\"interaction boom\"}}}\n\n",
			wantSub:  "interaction boom",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = fmt.Fprint(w, tc.sseBody)
			}))
			defer server.Close()

			router := newTestImageDecisionRouter(server, TenantChannelTarget{
				Protocol:      tc.protocol,
				UpstreamModel: "test-model",
				ModelType:     domain.ModelTypeLLM,
				Capabilities:  []string{"text"},
			})
			err := router.GenerateChatStream(context.Background(), domain.TextGenerationRequest{
				TenantID:  "t-1",
				ModelID:   "m-1",
				Model:     "test-model",
				MaxTokens: 128,
				Messages:  []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
			})
			if err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			}
			if tc.wantEOF && !errors.Is(err, io.ErrUnexpectedEOF) {
				t.Fatalf("expected io.ErrUnexpectedEOF, got %v", err)
			}
			if tc.wantSub != "" && !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("expected error containing %q, got %v", tc.wantSub, err)
			}
		})
	}
}

func TestNonStreamEmptyCandidatesAndMissingDecisionErrors(t *testing.T) {
	t.Run("gemini_empty_candidates_fails", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"candidates":[],"usageMetadata":{"promptTokenCount":10,"totalTokenCount":10}}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolGemini,
			UpstreamModel: "gemini-2.5",
			ModelType:     domain.ModelTypeLLM,
			Capabilities:  []string{"text"},
		})
		_, err := router.GenerateChat(context.Background(), domain.TextGenerationRequest{
			TenantID:  "t-1",
			ModelID:   "m-1",
			Model:     "gemini-2.5",
			MaxTokens: 128,
			Messages:  []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
		})
		if err == nil || !strings.Contains(err.Error(), "no candidates") {
			t.Fatalf("expected gemini no candidates error, got %v", err)
		}
	})

	t.Run("anthropic_empty_content_fails", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"m1","model":"claude","content":[],"usage":{"input_tokens":5,"output_tokens":0}}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolAnthropic,
			UpstreamModel: "claude",
			ModelType:     domain.ModelTypeLLM,
			Capabilities:  []string{"text"},
		})
		_, err := router.GenerateChat(context.Background(), domain.TextGenerationRequest{
			TenantID:  "t-1",
			ModelID:   "m-1",
			Model:     "claude",
			MaxTokens: 128,
			Messages:  []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hi"}},
		})
		if err == nil || !strings.Contains(err.Error(), "no content") {
			t.Fatalf("expected anthropic no content error, got %v", err)
		}
	})

	t.Run("decision_missing_question_or_boolean_probability_fails", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"jev","answers":{"decision":{"type":"noul"}},"usage":{"input_tokens":10}}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolTypeSafe,
			BaseURL:       server.URL + "/v1",
			UpstreamModel: "jev",
			ModelType:     domain.ModelTypeDecision,
			Capabilities:  []string{"decision"},
		})
		_, err := router.Decide(context.Background(), domain.DecisionRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Model:    "jev",
			Prompt:   "ok?",
		})
		if err == nil || !strings.Contains(err.Error(), "missing noul probability") {
			t.Fatalf("expected missing noul probability error, got %v", err)
		}
	})
}
