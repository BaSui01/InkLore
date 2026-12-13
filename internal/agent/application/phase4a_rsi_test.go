package application

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
	"github.com/google/uuid"
)

type rsiScriptedGateway struct {
	d.ModelGatewayPort
	calls  []d.ModelGenerateInput
	script func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error)
}

func (g *rsiScriptedGateway) Generate(_ context.Context, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	g.calls = append(g.calls, in)
	return g.script(len(g.calls), in)
}

func TestCreativeRSIEnforcesBudgetHardStopAndPersistsScores(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	budget := int64(5000)

	repo := &telemetryMemRepo{
		subagentAwareRunRepo: &subagentAwareRunRepo{
			memRunRepo: &memRunRepo{
				run: &d.AgentRun{
					ID:              runID,
					TenantID:        tenantID,
					Revision:        1,
					TaskKind:        "chapter_draft",
					MaxBudgetMicros: &budget,
					DeadlineAt:      time.Now().UTC().Add(5 * time.Minute),
				},
				nextSeq: 2,
			},
			nodes: []d.AgentRunNode{
				{ID: nodeID, RunID: runID, NodeKey: "draft_writer", Role: d.RoleWriter, Status: d.NodeStatusRunning},
			},
		},
	}

	r1 := uuid.NewString()
	r2 := uuid.NewString()
	gw := &rsiScriptedGateway{
		script: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			switch call {
			case 1:
				txt := `{"score":62,"passed":false,"issues":["角色语气偏离冷峻设定"],"suggestion":"减少心理独白，增加动作细节"}`
				return &d.ModelGenerateOutput{FinalText: &txt, CostMicros: 3000, UsageReceiptID: &r1}, nil
			case 2:
				txt := strings.Repeat("风雪落满长阶，他未回头，只将青铜密钥按入石槽。", 18)
				return &d.ModelGenerateOutput{FinalText: &txt, CostMicros: 2500, UsageReceiptID: &r2}, nil
			default:
				t.Fatalf("expected budget hard stop (spent 5500 >= 5000) before round 2, got call %d", call)
				return nil, nil
			}
		},
	}

	mgr := newTestUoWManager(t)
	sched, err := NewScheduler(repo, &multiDefGovRepo{}, noopJobsPort{}, gw, &stubToolExecutor{}, &RunService{repo: repo}, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	initialDraft := strings.Repeat("窗外下雪，主角心里很紧张地走上了台阶。", 24)
	cp := nodeCheckpoint{UserModel: "gemini-4-hydrogen"}
	out, quality, err := sched.runCreativeQualityRSI(
		context.Background(),
		&d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1},
		repo.run,
		repo.nodes[0],
		&cp,
		&d.DefinitionVersion{SystemInstruction: "prose style"},
		initialDraft,
		"",
	)

	if err != nil || quality != "needs_review" {
		t.Fatalf("unreviewed revision must need review: %s %v", quality, err)
	}
	if !strings.Contains(out, "青铜密钥") {
		t.Fatalf("expected refined draft text after L1 RSI, got: %s", out)
	}
	if len(gw.calls) != 2 {
		t.Fatalf("expected exactly 2 calls (1 critique + 1 refine before budget hard stop), got %d", len(gw.calls))
	}
	if repo.nodes[0].RSIRounds != 1 {
		t.Fatalf("expected RSIRounds=1 persisted, got %d", repo.nodes[0].RSIRounds)
	}
	var scores []d.RSIScoreEntry
	if err := json.Unmarshal(repo.nodes[0].RSIScores, &scores); err != nil || len(scores) != 1 || scores[0].Score != 62 || !scores[0].Refined {
		t.Fatalf("unexpected persisted RSI scores: %s err=%v", string(repo.nodes[0].RSIScores), err)
	}
}

func TestRecoverableToolErrorClassifier(t *testing.T) {
	if !isRecoverableToolError("worldview.version_conflict", "") {
		t.Fatal("expected worldview.version_conflict to be recoverable")
	}
	if !isRecoverableToolError("409", "expected_revision mismatch") {
		t.Fatal("expected 409 CAS mismatch to be recoverable")
	}
	if !isRecoverableToolError("outline.validation_failed", "") {
		t.Fatal("expected outline.validation_failed to be recoverable")
	}
	if !isRecoverableToolError("outline.invalid_state", "") {
		t.Fatal("expected outline.invalid_state to be recoverable")
	}
	if isRecoverableToolError("agent.execution_outcome_unknown", "") {
		t.Fatal("unknown external outcome MUST never be classified as blindly recoverable")
	}
	if isRecoverableToolError("agent.budget_exceeded", "") {
		t.Fatal("budget_exceeded must not trigger retry loop")
	}
}

func TestExtractToolErrorDetailsAndSyntheticStepFilter(t *testing.T) {
	appErr := pe.Contract(400, "outline.validation_failed", map[string]any{"field": "node_id"})
	code, detail := extractToolErrorDetails(appErr, "agent.execution_outcome_unknown")
	if code != "outline.validation_failed" || !strings.Contains(detail, "node_id") {
		t.Fatalf("unexpected extracted tool error: code=%q detail=%q", code, detail)
	}

	if !isSyntheticToolStepEcho("[Step 3] Invoking tools: novel_worldview\n[Step 4] Invoking tools: novel_outline") {
		t.Fatal("expected synthetic step echo lines to be detected")
	}
	if !isSyntheticToolStepEcho(`<tool_turn step="2" tools="novel_worldview" />`) {
		t.Fatal("expected tool_turn XML line to be detected")
	}
	if isSyntheticToolStepEcho("[Step 3] Invoking tools: novel_worldview\n已完成核对。") {
		t.Fatal("mixed real prose must not be classified as pure synthetic echo")
	}
	cleaned := stripSyntheticToolStepLines("[Step 3] Invoking tools: novel_worldview\n已完成核对。")
	if cleaned != "已完成核对。" {
		t.Fatalf("unexpected cleaned prose: %q", cleaned)
	}
	msgs := appendStepMessages(nil, 2, []string{"novel_outline"}, []string{"ok"})
	if len(msgs) != 2 || !strings.Contains(msgs[0].Content, "<tool_turn step=\"2\"") {
		t.Fatalf("expected structured <tool_turn> step message, got: %+v", msgs)
	}
}
