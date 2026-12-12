package infrastructure

import (
	"encoding/json"
	"strings"
	"testing"

	"InkLore/internal/llm/domain"
)

func TestBuildAnthropicRequest_AdaptiveThinkingOmitsBudgetTokens(t *testing.T) {
	thinkingOn := true
	payload, err := buildAnthropicRequest(nativeTextRequest{
		Model:           "claude-opus-4-7",
		SystemPrompt:    "You are InkLore's chief editor.",
		Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "Plan chapter 1."}},
		MaxTokens:       1024,
		ThinkingEnabled: &thinkingOn,
		ReasoningEffort: "xhigh",
		Temperature:     0.7,
		Metadata: map[string]any{
			"anthropic_thinking_mode": "adaptive",
		},
	}, false)
	if err != nil {
		t.Fatalf("buildAnthropicRequest adaptive failed: %v", err)
	}
	if payload.Thinking == nil || payload.Thinking.Type != "adaptive" || payload.Thinking.BudgetTokens != 0 {
		t.Fatalf("expected adaptive thinking without budget_tokens, got %+v", payload.Thinking)
	}
	if payload.OutputConfig == nil || payload.OutputConfig.Effort != "xhigh" {
		t.Fatalf("expected output_config.effort=xhigh, got %+v", payload.OutputConfig)
	}
	if payload.Temperature != nil || payload.TopP != nil {
		t.Fatalf("expected sampling params omitted during thinking")
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("json.Marshal failed: %v", err)
	}
	if strings.Contains(string(raw), "budget_tokens") {
		t.Fatalf("adaptive thinking payload must omit budget_tokens: %s", string(raw))
	}
}

func TestBuildAnthropicRequest_LegacyEnabledThinkingKeepsBudgetTokens(t *testing.T) {
	thinkingOn := true
	payload, err := buildAnthropicRequest(nativeTextRequest{
		Model:           "claude-sonnet-4-5",
		Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "Draft."}},
		MaxTokens:       4096,
		ThinkingEnabled: &thinkingOn,
		ReasoningEffort: "medium",
	}, false)
	if err != nil {
		t.Fatalf("buildAnthropicRequest enabled failed: %v", err)
	}
	if payload.Thinking == nil || payload.Thinking.Type != "enabled" || payload.Thinking.BudgetTokens != 3072 && payload.Thinking.BudgetTokens != 5000 {
		// medium effort uses 5000 if maxTokens>5000, or min(budget, maxTokens-1024)=3072
		t.Fatalf("expected enabled thinking with valid budget_tokens, got %+v", payload.Thinking)
	}
	if payload.OutputConfig != nil {
		t.Fatalf("expected nil output_config in legacy enabled mode, got %+v", payload.OutputConfig)
	}
}
