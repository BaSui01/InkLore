package adapters

import (
	"strings"
	"testing"

	agentdomain "InkLore/internal/agent/domain"
	llmdomain "InkLore/internal/llm/domain"
)

func TestBuildAgentTextGenerationRequest_PrefixOrderAndToolSorting(t *testing.T) {
	req := buildAgentTextGenerationRequest(
		agentdomain.ModelGenerateInput{
			TenantID:          "t1",
			RunID:             "run-1",
			SystemInstruction: "sys",
			Messages: []agentdomain.ModelMessage{
				{Role: "user", Content: "prior-run-u"},
				{Role: "assistant", Content: "prior-run-a"},
			},
			UserInstruction: "author-goal",
			StepMessages: []agentdomain.ModelMessage{
				{Role: "assistant", Content: "[Step 1] Invoking tools: novel_project"},
				{Role: "user", Content: "[Step 1 tool observations]\nok"},
			},
			ContextText: "tail-clarification",
			Tools: []agentdomain.ToolView{
				{ToolKey: "novel_worldview", Title: "Worldview"},
				{ToolKey: "ask_user", Title: "Ask"},
				{ToolKey: "list_subagents", Title: "List"},
			},
		},
		"m1",
		"gemini-4-hydrogen",
		4096,
		0.7,
		nil,
		"low",
	)

	wantContents := []struct {
		role    string
		content string
	}{
		{"user", "prior-run-u"},
		{"assistant", "prior-run-a"},
		{llmdomain.ChatMessageRoleUser, "author-goal"},
		{"assistant", "[Step 1] Invoking tools: novel_project"},
		{"user", "[Step 1 tool observations]\nok"},
		{llmdomain.ChatMessageRoleUser, "tail-clarification"},
	}
	if len(req.Messages) != len(wantContents) {
		t.Fatalf("expected %d messages, got %d: %+v", len(wantContents), len(req.Messages), req.Messages)
	}
	for i, w := range wantContents {
		if req.Messages[i].Role != w.role || req.Messages[i].Content != w.content {
			t.Fatalf("msg[%d] = (%q, %q), want (%q, %q)", i, req.Messages[i].Role, req.Messages[i].Content, w.role, w.content)
		}
	}

	wantTools := []string{"ask_user", "list_subagents", "novel_worldview"}
	if len(req.Tools) != len(wantTools) {
		t.Fatalf("expected %d tools, got %d", len(wantTools), len(req.Tools))
	}
	for i, name := range wantTools {
		if req.Tools[i].Function.Name != name {
			t.Fatalf("tool[%d] = %q, want %q", i, req.Tools[i].Function.Name, name)
		}
	}
	askDesc := req.Tools[0].Function.Description
	for _, needle := range []string{"^[a-zA-Z0-9_.-]{1,160}$", "context_summary", "response_schema"} {
		if !strings.Contains(askDesc, needle) {
			t.Fatalf("expected ask_user description to contain %q, got %q", needle, askDesc)
		}
	}
}

func TestBuildAgentTextGenerationRequest_StaticContextPrefixStableAcrossIterations(t *testing.T) {
	baseInput := agentdomain.ModelGenerateInput{
		TenantID:          "t1",
		RunID:             "run-cache-1",
		SystemInstruction: "sys\n\n<available_subagents>\n- chapter_writer\n</available_subagents>",
		Messages: []agentdomain.ModelMessage{
			{Role: "user", Content: "prior-turn"},
			{Role: "assistant", Content: "prior-reply"},
		},
		UserInstruction: "<compiled_context>\nstatic 12K context\n</compiled_context>\n\nauthor-goal",
		Tools: []agentdomain.ToolView{
			{ToolKey: "novel_worldview", Title: "Worldview"},
			{ToolKey: "novel_chapters", Title: "Chapters"},
		},
	}

	iter0 := buildAgentTextGenerationRequest(baseInput, "m1", "gemini-4-hydrogen", 4096, 0.7, nil, "low")

	iter1Input := baseInput
	iter1Input.StepMessages = []agentdomain.ModelMessage{
		{Role: "assistant", Content: "[Step 1]"},
		{Role: "user", Content: "[Step 1 obs]"},
	}
	iter1 := buildAgentTextGenerationRequest(iter1Input, "m1", "gemini-4-hydrogen", 4096, 0.7, nil, "low")

	if iter0.SystemPrompt != iter1.SystemPrompt {
		t.Fatalf("expected identical SystemPrompt across iterations")
	}
	if len(iter0.Tools) != len(iter1.Tools) {
		t.Fatalf("expected identical tools slice length")
	}
	if len(iter1.Messages) <= len(iter0.Messages) {
		t.Fatalf("expected iter1 messages (%d) to extend iter0 (%d)", len(iter1.Messages), len(iter0.Messages))
	}
	for i := range iter0.Messages {
		if iter0.Messages[i].Role != iter1.Messages[i].Role || iter0.Messages[i].Content != iter1.Messages[i].Content {
			t.Fatalf("prefix mismatch at msg[%d]: iter0=%+v iter1=%+v", i, iter0.Messages[i], iter1.Messages[i])
		}
	}
}

func TestResolveEffectiveContextWindow(t *testing.T) {
	policy := llmdomain.FrozenPolicy{ContextWindow: 1050000, MaxInputTokens: 262144}
	if got := resolveEffectiveContextWindow(policy, nil); got != 262144 {
		t.Fatalf("expected min positive bound 262144 from policy, got %d", got)
	}
	override := &llmdomain.EnabledModel{ContextWindow: 1000000, MaxInputTokens: 0}
	if got := resolveEffectiveContextWindow(policy, override); got != 1000000 {
		t.Fatalf("expected override ContextWindow 1000000, got %d", got)
	}
}
