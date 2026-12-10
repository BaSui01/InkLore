package adapters

import (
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
}
