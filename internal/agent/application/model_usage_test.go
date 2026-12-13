package application

import (
	"context"
	"encoding/json"
	"testing"

	d "InkLore/internal/agent/domain"
)

type usageSweepGatewayStub struct {
	d.ModelGatewayPort
	rows []d.ModelSettledUsage
}

func (g *usageSweepGatewayStub) ListSettledAgentUsage(context.Context, string, int) ([]d.ModelSettledUsage, error) {
	return g.rows, nil
}

type usageReconcileRepoStub struct {
	d.RunRepository
	missingNodes   map[string]bool
	nodeToRun      map[string]string
	receiptsByRun  map[string][]string
	appendedEvents []string
}

func (r *usageReconcileRepoStub) FindRunIDByNode(_ context.Context, _, nodeID string) (string, error) {
	if r.missingNodes[nodeID] {
		return "", d.ErrNotFound()
	}
	if runID, ok := r.nodeToRun[nodeID]; ok {
		return runID, nil
	}
	return "", d.ErrNotFound()
}

func (r *usageReconcileRepoStub) LockRun(_ context.Context, _, runID string) (*d.AgentRun, error) {
	return &d.AgentRun{
		ID:              runID,
		Revision:        1,
		UsageReceiptIDs: append([]string(nil), r.receiptsByRun[runID]...),
	}, nil
}

func (r *usageReconcileRepoStub) AppendUsageReceipt(_ context.Context, _, runID string, _ int64, receiptID string) error {
	r.receiptsByRun[runID] = append(r.receiptsByRun[runID], receiptID)
	return nil
}

func (r *usageReconcileRepoStub) AddNodeUsage(context.Context, string, string, int64, int64, int64, string) error {
	return nil
}

func (r *usageReconcileRepoStub) AllocateNextSeq(context.Context, string, string) (int64, error) {
	return 1, nil
}

func (r *usageReconcileRepoStub) AppendEvent(_ context.Context, _ string, ev *d.AgentRunEvent) error {
	r.appendedEvents = append(r.appendedEvents, ev.EventName)
	return nil
}

func TestReconcileSettledUsageSkipsErrNotFoundAndAdvancesCursor(t *testing.T) {
	mgr := newTestUoWManager(t)
	missingNodeID := "11111111-1111-4111-8111-111111111111"
	validNodeID := "22222222-2222-4222-8222-222222222222"
	runID := "33333333-3333-4333-8333-333333333333"
	receiptID := "44444444-4444-4444-8444-444444444444"

	repo := &usageReconcileRepoStub{
		missingNodes:  map[string]bool{missingNodeID: true},
		nodeToRun:     map[string]string{validNodeID: runID},
		receiptsByRun: map[string][]string{},
	}
	gw := &usageSweepGatewayStub{
		rows: []d.ModelSettledUsage{
			{Cursor: "cur-1", TenantID: "t1", NodeID: missingNodeID, Output: &d.ModelGenerateOutput{}},
			{
				Cursor:   "cur-2",
				TenantID: "t1",
				NodeID:   validNodeID,
				Output: &d.ModelGenerateOutput{
					ModelUsed:      "stub-model",
					InputTokens:    42,
					OutputTokens:   18,
					CostMicros:     120,
					UsageReceiptID: &receiptID,
				},
			},
		},
	}

	sched := &Scheduler{
		repo:    repo,
		gateway: gw,
		manager: mgr,
	}

	next, done, err := sched.ReconcileSettledUsage(context.Background(), "", 10)
	if err != nil {
		t.Fatalf("expected ReconcileSettledUsage to skip ErrNotFound row without error, got: %v", err)
	}
	if !done || next != "" {
		t.Fatalf("expected terminal sweep completion with len(rows) < limit, got next=%q done=%v", next, done)
	}
	if len(repo.receiptsByRun[runID]) != 1 || repo.receiptsByRun[runID][0] != receiptID {
		t.Fatalf("expected valid run receipt %s to be appended, got %v", receiptID, repo.receiptsByRun[runID])
	}
	if len(repo.appendedEvents) != 1 || repo.appendedEvents[0] != "usage.updated" {
		t.Fatalf("expected usage.updated event, got %v", repo.appendedEvents)
	}

	// Verify nil-JSON payload assumptions stay valid for unused marshaling helper paths.
	if b, mErr := json.Marshal([]string{}); mErr != nil || string(b) != "[]" {
		t.Fatalf("unexpected marshal check: %v", mErr)
	}
}

func TestReconcileSettledUsageSkipsUnmappedRowsAndAdvancesCursor(t *testing.T) {
	mgr := newTestUoWManager(t)
	repo := &usageReconcileRepoStub{
		missingNodes:  map[string]bool{},
		nodeToRun:     map[string]string{},
		receiptsByRun: map[string][]string{},
	}
	gw := &usageSweepGatewayStub{rows: []d.ModelSettledUsage{
		{Cursor: "cur-1", TenantID: "t1"},
		{Cursor: "cur-2", TenantID: "t1"},
	}}
	sched := &Scheduler{repo: repo, gateway: gw, manager: mgr}

	next, done, err := sched.ReconcileSettledUsage(context.Background(), "", 2)
	if err != nil {
		t.Fatalf("unmapped receipts must not stall the sweep: %v", err)
	}
	if done || next != "cur-2" {
		t.Fatalf("expected cursor to advance past unmapped rows, got next=%q done=%v", next, done)
	}
	if len(repo.appendedEvents) != 0 {
		t.Fatalf("unmapped rows must not produce usage events, got %v", repo.appendedEvents)
	}
}
