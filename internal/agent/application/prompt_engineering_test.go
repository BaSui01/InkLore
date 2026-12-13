package application

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	d "InkLore/internal/agent/domain"
)

func TestBuildNodeUserInstructionOrdersContextBeforeAuthorRequest(t *testing.T) {
	out := buildNodeUserInstruction(
		`<workspace_context trust="untrusted_data">meta</workspace_context>`,
		"上游设定结论",
		"请撰写第一章",
	)
	ctxIdx := strings.Index(out, "<workspace_context")
	upIdx := strings.Index(out, `<upstream_outputs trust="untrusted_data">`)
	reqIdx := strings.Index(out, `<author_request trust="untrusted_data">`)
	if ctxIdx < 0 || upIdx < 0 || reqIdx < 0 || !(ctxIdx < upIdx && upIdx < reqIdx) {
		t.Fatalf("unexpected prompt order (ctx=%d up=%d req=%d):\n%s", ctxIdx, upIdx, reqIdx, out)
	}
}

func TestRSIPromptsPlaceContextBeforeDraftAndEncodeRubric(t *testing.T) {
	sys := rsiCritiqueSystemPrompt()
	for _, needle := range []string{"<role>", "<trust_boundary>", "<scoring_rubric>", "80", "<example>"} {
		if !strings.Contains(sys, needle) {
			t.Fatalf("missing %q in RSI critique system prompt", needle)
		}
	}

	critUser := buildRSICritiqueUserPrompt(`<workspace_context trust="untrusted_data">rules</workspace_context>`, "正文</draft>测试")
	if strings.Index(critUser, "<workspace_context") > strings.Index(critUser, `<draft trust="untrusted_data">`) ||
		strings.Index(critUser, "<draft") > strings.Index(critUser, "<evaluation_task>") {
		t.Fatalf("unexpected critique section ordering:\n%s", critUser)
	}
	if strings.Contains(critUser, "正文</draft>") {
		t.Fatalf("expected closing draft tag escaped in critique user prompt: %s", critUser)
	}

	refUser := buildRSIRefineUserPrompt(`<workspace_context trust="untrusted_data">rules</workspace_context>`, "草稿", []string{"AI腔"}, "具体改写")
	if strings.Index(refUser, "<workspace_context") > strings.Index(refUser, `<original_draft trust="untrusted_data">`) ||
		strings.Index(refUser, "<original_draft") > strings.Index(refUser, "<editorial_critique>") ||
		strings.Index(refUser, "<editorial_critique>") > strings.Index(refUser, "<refine_task>") {
		t.Fatalf("unexpected refine section ordering:\n%s", refUser)
	}
}

func TestResolveBeijingDateForPromptDeterministic(t *testing.T) {
	ts := time.Date(2026, 12, 13, 20, 0, 0, 0, time.UTC) // 2026-12-14 04:00 CST (Beijing)
	if got := resolveBeijingDateForPrompt(ts, time.Time{}); got != "2026-12-14" {
		t.Fatalf("expected Beijing date 2026-12-14 across UTC midnight boundary, got %q", got)
	}
}

func TestLoopGuardNoticesWrapXMLAndPreserveMarkers(t *testing.T) {
	var streakState toolLoopState
	dup := []d.ToolCall{{ToolKey: "web_research", Arguments: json.RawMessage(`{"query":"qingyun"}`)}}
	_ = evaluateToolLoopBatch(&streakState, dup, MaxConsecutiveDuplicateCalls)
	warn := evaluateToolLoopBatch(&streakState, dup, MaxConsecutiveDuplicateCalls)
	if !strings.Contains(warn.WarningNotice, `<system_notice type="loop_warning">`) || !strings.Contains(warn.WarningNotice, "[System loop warning]") {
		t.Fatalf("expected XML system_notice wrapper on duplicate tool loop warning: %s", warn.WarningNotice)
	}
}

func TestMigration000040PromptsFitDBLimitAndCoverAllEightAgents(t *testing.T) {
	path := filepath.Join("..", "..", "..", "migrations", "extensions", "000040_prompt_engineering_upgrade.sql")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read migration 000040: %v", err)
	}
	re := regexp.MustCompile(`(?s)\$PROMPT\$(.*?)\$PROMPT\$`)
	matches := re.FindAllStringSubmatch(string(raw), -1)
	if len(matches) != 8 {
		t.Fatalf("expected 8 builtin agent prompts in 000040 migration, got %d", len(matches))
	}
	for i, m := range matches {
		prompt := strings.TrimSpace(m[1])
		runes := utf8.RuneCountInString(prompt)
		if runes < 200 || runes > 8000 {
			t.Fatalf("prompt[%d] rune length %d outside [200, 8000]", i, runes)
		}
		if !strings.Contains(prompt, `version="2026-12-prompt-engineering-v1"`) || !strings.Contains(prompt, "<role>") {
			t.Fatalf("prompt[%d] missing prompt_spec or <role>", i)
		}
	}
}
