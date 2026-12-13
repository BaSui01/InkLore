package application

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

type telemetryMemRepo struct {
	*subagentAwareRunRepo
	nodeUsageCalls []struct {
		nodeID       string
		inputTokens  int64
		outputTokens int64
		costMicros   int64
		modelUsed    string
	}
	assemblies map[string]json.RawMessage
}

func (r *telemetryMemRepo) LockRun(_ context.Context, _, runID string) (*d.AgentRun, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.run == nil || r.run.ID != runID {
		return nil, d.ErrNotFound()
	}
	copied := *r.run
	return &copied, nil
}

func (r *telemetryMemRepo) AppendUsageReceipt(_ context.Context, _, runID string, expectedRev int64, receiptID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.run == nil || r.run.ID != runID || r.run.Revision != expectedRev {
		return d.ErrVersionConflict(nil)
	}
	r.run.UsageReceiptIDs = append(r.run.UsageReceiptIDs, receiptID)
	r.run.Revision++
	return nil
}

func (r *telemetryMemRepo) AddNodeUsage(_ context.Context, _, nodeID string, inputTokens, outputTokens, costMicros int64, modelUsed string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nodeUsageCalls = append(r.nodeUsageCalls, struct {
		nodeID       string
		inputTokens  int64
		outputTokens int64
		costMicros   int64
		modelUsed    string
	}{
		nodeID:       nodeID,
		inputTokens:  inputTokens,
		outputTokens: outputTokens,
		costMicros:   costMicros,
		modelUsed:    modelUsed,
	})
	for i := range r.nodes {
		if r.nodes[i].ID == nodeID {
			r.nodes[i].InputTokens += inputTokens
			r.nodes[i].OutputTokens += outputTokens
			r.nodes[i].CostMicros += costMicros
			if modelUsed != "" {
				r.nodes[i].ModelUsed = modelUsed
			}
		}
	}
	return nil
}

func (r *telemetryMemRepo) UpdateRunContextAssembly(_ context.Context, _, runID, nodeID string, assembly json.RawMessage) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.assemblies == nil {
		r.assemblies = map[string]json.RawMessage{}
	}
	r.assemblies[runID] = assembly
	if r.run != nil && r.run.ID == runID {
		r.run.ContextAssembly = assembly
	}
	return nil
}

func (r *telemetryMemRepo) UpdateNodeRSI(_ context.Context, _, nodeID string, rounds int, scores json.RawMessage) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.nodes {
		if r.nodes[i].ID == nodeID {
			r.nodes[i].RSIRounds = rounds
			r.nodes[i].RSIScores = scores
		}
	}
	return nil
}

func TestSchedulerEvaluatesInputBindings(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	planNodeID := uuid.NewString()
	writeNodeID := uuid.NewString()

	jsonArt := `{"beat_sheet":"主角潜入古城地宫","target_words":2500}`
	repo := &telemetryMemRepo{
		subagentAwareRunRepo: &subagentAwareRunRepo{
			memRunRepo: &memRunRepo{
				run:     &d.AgentRun{ID: runID, TenantID: tenantID, Revision: 1},
				nextSeq: 2,
				artifacts: []*d.AgentArtifact{
					{
						ID:          uuid.NewString(),
						TenantID:    tenantID,
						RunID:       runID,
						NodeID:      planNodeID,
						TextContent: &jsonArt,
						CreatedAt:   time.Now().UTC(),
					},
				},
			},
			nodes: []d.AgentRunNode{
				{ID: planNodeID, RunID: runID, NodeKey: "outline_step", Role: d.RoleStructure, Status: d.NodeStatusSucceeded},
				{
					ID:        writeNodeID,
					RunID:     runID,
					NodeKey:   "writer_step",
					Role:      d.RoleWriter,
					DependsOn: []string{"outline_step"},
					InputBindings: []d.Binding{
						{
							TargetParameter: "scene_beat",
							SourceNode:      "outline_step",
							SourcePointer:   "/beat_sheet",
						},
					},
					Status: d.NodeStatusReady,
				},
			},
		},
	}

	mgr := newTestUoWManager(t)
	sched, err := NewScheduler(repo, &multiDefGovRepo{}, noopJobsPort{}, &stubModelGateway{}, &stubToolExecutor{}, &RunService{repo: repo}, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	handoff, err := sched.buildUpstreamHandoff(context.Background(), tenantID, runID, repo.nodes[1])
	if err != nil {
		t.Fatalf("buildUpstreamHandoff: %v", err)
	}
	if !strings.Contains(handoff, `<input_binding name="scene_beat" source_node="outline_step"`) {
		t.Fatalf("expected input_binding tag in handoff, got: %s", handoff)
	}
	if !strings.Contains(handoff, "主角潜入古城地宫") {
		t.Fatalf("expected extracted JSON field value in handoff, got: %s", handoff)
	}
	if strings.Contains(handoff, `<upstream_handoff node_key="outline_step"`) {
		t.Fatalf("explicit input binding must exclude unrelated upstream data, got: %s", handoff)
	}
}

func TestRecordModelUsagePersistsPerNodeAttribution(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	receiptID := uuid.NewString()

	repo := &telemetryMemRepo{
		subagentAwareRunRepo: &subagentAwareRunRepo{
			memRunRepo: &memRunRepo{
				run: &d.AgentRun{
					ID:       runID,
					TenantID: tenantID,
					Revision: 1,
				},
				nextSeq: 2,
			},
			nodes: []d.AgentRunNode{
				{ID: nodeID, RunID: runID, NodeKey: "sub_chapter_writer_1", Role: d.RoleWriter, Status: d.NodeStatusRunning},
			},
		},
	}
	mgr := newTestUoWManager(t)
	sched, err := NewScheduler(repo, &multiDefGovRepo{}, noopJobsPort{}, &stubModelGateway{}, &stubToolExecutor{}, &RunService{repo: repo}, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	out := &d.ModelGenerateOutput{
		InputTokens:    1200,
		OutputTokens:   450,
		CachedTokens:   200,
		CostMicros:     3400,
		ModelUsed:      "gemini-4-hydrogen",
		Estimated:      false,
		UsageReceiptID: &receiptID,
	}
	if err := sched.recordModelUsage(context.Background(), tenantID, runID, nodeID, "sub_chapter_writer_1", out); err != nil {
		t.Fatalf("recordModelUsage: %v", err)
	}

	if len(repo.nodeUsageCalls) != 1 {
		t.Fatalf("expected 1 AddNodeUsage call, got %d", len(repo.nodeUsageCalls))
	}
	call := repo.nodeUsageCalls[0]
	if call.nodeID != nodeID || call.inputTokens != 1200 || call.outputTokens != 450 || call.costMicros != 3400 || call.modelUsed != "gemini-4-hydrogen" {
		t.Fatalf("unexpected node usage attribution: %+v", call)
	}
	if len(repo.events) != 1 || repo.events[0].EventName != "usage.updated" {
		t.Fatalf("expected usage.updated event, got %+v", repo.events)
	}
	var payload d.UsageUpdatedPayload
	if err := json.Unmarshal(repo.events[0].Payload, &payload); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	if payload.NodeID != nodeID || payload.NodeKey != "sub_chapter_writer_1" || payload.ModelUsed != "gemini-4-hydrogen" {
		t.Fatalf("unexpected usage payload: %+v", payload)
	}
}
