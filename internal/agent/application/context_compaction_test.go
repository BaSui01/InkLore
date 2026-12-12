package application

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

func TestComputeAutoCompactThreshold(t *testing.T) {
	t128, c128 := computeAutoCompactThreshold(128000)
	if t128 != 99840 || c128 <= t128 {
		t.Fatalf("unexpected 128k thresholds: trigger=%d critical=%d", t128, c128)
	}

	t262, _ := computeAutoCompactThreshold(262144)
	win262 := int64(262144)
	want262 := int64(float64(win262) * autoCompactRatio)
	if t262 != want262 {
		t.Fatalf("unexpected 262k trigger: %d want %d", t262, want262)
	}

	t1M, c1M := computeAutoCompactThreshold(1000000)
	if t1M != 780000 {
		t.Fatalf("expected 1M model trigger to scale purely dynamically to 780000, got %d", t1M)
	}
	if c1M != 920000 {
		t.Fatalf("expected 1M model critical to scale purely dynamically to 920000, got %d", c1M)
	}

	if got := computeAutoCompactTranscriptMaxRunes(128000); got != 51200 {
		t.Fatalf("expected 128k transcript cap 51200, got %d", got)
	}
	if got := computeAutoCompactTranscriptMaxRunes(1000000); got != 400000 {
		t.Fatalf("expected 1M transcript cap 400000, got %d", got)
	}
	if got := computeAutoCompactTranscriptMaxRunes(16000); got != minAutoCompactTranscriptRunes {
		t.Fatalf("expected small window transcript floor %d, got %d", minAutoCompactTranscriptRunes, got)
	}

	tDef, _ := computeAutoCompactThreshold(0)
	if tDef != t128 {
		t.Fatalf("expected default 0 window to match 128k trigger (%d), got %d", t128, tDef)
	}
}

func TestShouldTriggerAutoCompact_AntiThrashing(t *testing.T) {
	var msgs []d.ModelMessage
	for step := 1; step <= 4; step++ {
		msgs = appendStepMessages(msgs, step, []string{"web_research"}, []string{"result"})
	}

	if shouldTriggerAutoCompact(msgs, 50000, 128000, 1000, 4, 0) {
		t.Fatal("expected no trigger below threshold (50k < 99.8k)")
	}
	if !shouldTriggerAutoCompact(msgs, 101000, 128000, 2000, 4, 0) {
		t.Fatal("expected trigger when estimated tokens exceed 78% of 128k window")
	}
	// Within cooldown (< 2 iters) and below 92% critical -> suppressed
	if shouldTriggerAutoCompact(msgs, 105000, 128000, 1000, 5, 4) {
		t.Fatal("expected cooldown to suppress re-trigger within 2 iters below critical threshold")
	}
	// Above 92% critical -> bypasses cooldown
	if !shouldTriggerAutoCompact(msgs, 118000, 128000, 1000, 5, 4) {
		t.Fatal("expected critical >=92% usage to bypass cooldown")
	}
}

func TestMaybeAutoCompactStepMessages_SemanticLLMAndFallback(t *testing.T) {
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	tenantID := uuid.NewString()

	buildMsgs := func() []d.ModelMessage {
		var msgs []d.ModelMessage
		for step := 1; step <= 4; step++ {
			msgs = appendStepMessages(msgs, step, []string{"web_research"}, []string{
				`{"query":"诛仙 青云门","provider":"tavily","results":[{"title":"青云门","url":"https://example.org/1"}]}`,
			})
		}
		return msgs
	}

	t.Run("performs tool-free semantic compaction and keeps last 2 step pairs verbatim", func(t *testing.T) {
		msgs := buildMsgs()
		run := &d.AgentRun{ID: runID, TenantID: tenantID, TaskKey: "outline_suggest", PolicyVersionID: uuid.NewString(), Status: d.RunStatusRunning}
		node := d.AgentRunNode{ID: nodeID, TenantID: tenantID, RunID: runID, NodeKey: "lead"}
		repo := newMemRunRepo(run, node)

		var captured d.ModelGenerateInput
		gw := &stubModelGateway{reply: func(_ int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			captured = in
			summary := "已完成《诛仙》青云门七脉与太极玄清道设定检索，核心事实已确认，下一步写入知识库。"
			return &d.ModelGenerateOutput{FinalText: &summary, CostMicros: 120}, nil
		}}
		mgr := newTestUoWManager(t)
		runs, err := NewRunService(repo, &memGovRepo{}, stubJobs{}, gw, &stubResources{}, mgr)
		if err != nil {
			t.Fatalf("NewRunService: %v", err)
		}
		sched, err := NewScheduler(repo, &memGovRepo{}, stubJobs{}, gw, &stubToolExecutor{repo: repo}, runs, mgr)
		if err != nil {
			t.Fatalf("NewScheduler: %v", err)
		}

		lastIn := int64(110000)
		spent := int64(500)
		compCount := 0
		lastCompIter := 0

		compacted := sched.maybeAutoCompactStepMessages(context.Background(), autoCompactParams{
			TenantID:          tenantID,
			OwnerUserID:       uuid.NewString(),
			RunID:             runID,
			NodeID:            nodeID,
			NodeKey:           "lead",
			TaskKey:           "outline_suggest",
			PolicyVersionID:   run.PolicyVersionID,
			Model:             "gemini-4-hydrogen",
			UserInstruction:   "研究诛仙设定并落库",
			DeadlineAt:        time.Now().Add(5 * time.Minute),
			SpentCostMicros:   &spent,
			LastInputTokens:   &lastIn,
			LastContextWindow: 128000,
			CompactionCount:   &compCount,
			LastCompactedIter: &lastCompIter,
			Iteration:         4,
			AddedRunes:        200,
			StepMessages:      msgs,
		})

		if len(captured.Tools) != 0 || captured.ReasoningEffort != "off" || captured.ThinkingEnabled == nil || *captured.ThinkingEnabled {
			t.Fatalf("expected tool-free reasoning-off compaction call, got tools=%d effort=%q thinking=%v", len(captured.Tools), captured.ReasoningEffort, captured.ThinkingEnabled)
		}
		if len(compacted) != 6 { // 1 compacted pair + 2 verbatim tail pairs (4 msgs)
			t.Fatalf("expected 6 messages (compacted pair + 2 tail pairs), got %d", len(compacted))
		}
		if compacted[0].Content != compactedHistoryAssistantTag ||
			!strings.Contains(compacted[1].Content, compactedWorkingMemoryOpen) ||
			!strings.Contains(compacted[1].Content, "青云门七脉") {
			t.Fatalf("unexpected compacted memory pair: %+v", compacted[:2])
		}
		// Tail 2 pairs remain byte-identical
		for i := 0; i < 4; i++ {
			if !reflect.DeepEqual(compacted[2+i], msgs[len(msgs)-4+i]) {
				t.Fatalf("expected recent tail pair preserved verbatim at %d", i)
			}
		}
		if compCount != 1 || lastCompIter != 4 || spent != 620 {
			t.Fatalf("unexpected compaction counters: count=%d iter=%d spent=%d", compCount, lastCompIter, spent)
		}
		var sawSummaryEvent bool
		for _, ev := range repo.events {
			if ev.EventName == "reasoning.summary" {
				var p d.ReasoningSummaryPayload
				if json.Unmarshal(ev.Payload, &p) == nil && strings.Contains(p.Summary, "语义压缩") {
					sawSummaryEvent = true
				}
			}
		}
		if !sawSummaryEvent {
			t.Fatal("expected reasoning.summary notification emitted on auto-compact")
		}
	})

	t.Run("falls back cleanly to local structured digest if compaction LLM call fails", func(t *testing.T) {
		msgs := buildMsgs()
		run := &d.AgentRun{ID: runID, TenantID: tenantID, TaskKey: "outline_suggest", PolicyVersionID: uuid.NewString(), Status: d.RunStatusRunning}
		node := d.AgentRunNode{ID: nodeID, TenantID: tenantID, RunID: runID, NodeKey: "lead"}
		repo := newMemRunRepo(run, node)

		gw := &stubModelGateway{reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			return nil, errors.New("upstream timeout")
		}}
		mgr := newTestUoWManager(t)
		runs, err := NewRunService(repo, &memGovRepo{}, stubJobs{}, gw, &stubResources{}, mgr)
		if err != nil {
			t.Fatalf("NewRunService: %v", err)
		}
		sched, err := NewScheduler(repo, &memGovRepo{}, stubJobs{}, gw, &stubToolExecutor{repo: repo}, runs, mgr)
		if err != nil {
			t.Fatalf("NewScheduler: %v", err)
		}

		lastIn := int64(110000)
		compCount := 0
		lastCompIter := 0
		compacted := sched.maybeAutoCompactStepMessages(context.Background(), autoCompactParams{
			TenantID:          tenantID,
			RunID:             runID,
			NodeID:            nodeID,
			NodeKey:           "lead",
			TaskKey:           "outline_suggest",
			PolicyVersionID:   run.PolicyVersionID,
			DeadlineAt:        time.Now().Add(5 * time.Minute),
			LastInputTokens:   &lastIn,
			LastContextWindow: 128000,
			CompactionCount:   &compCount,
			LastCompactedIter: &lastCompIter,
			Iteration:         4,
			AddedRunes:        100,
			StepMessages:      msgs,
		})
		if len(compacted) != 6 || compacted[0].Content != compactedHistoryAssistantTag || !strings.Contains(compacted[1].Content, compactedHistorySummaryOpen) {
			t.Fatalf("expected local digest fallback on LLM compaction error, got %+v", compacted)
		}
		if compCount != 1 {
			t.Fatalf("expected compCount=1, got %d", compCount)
		}
	})
}
