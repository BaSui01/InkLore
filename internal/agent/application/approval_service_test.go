package application

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"
)

func mustApprovalCheckpoint(t *testing.T, id string) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(nodeCheckpoint{PendingApprovalID: id})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func (r *memRunRepo) LockRun(ctx context.Context, tenantID, runID string) (*d.AgentRun, error) {
	return r.GetRunOnly(ctx, tenantID, runID)
}

func (r *memRunRepo) CloseApprovals(ctx context.Context, tenantID, runID string) ([]d.AgentApproval, error) {
	if !uow.InTransaction(ctx) {
		return nil, uow.ErrTransactionRequired
	}
	var closed []d.AgentApproval
	now := time.Now().UTC()
	for _, a := range r.approvals {
		if a.Status != d.ApprovalStatusPending || a.TenantID != tenantID || a.RunID != runID {
			continue
		}
		a.DecidedAt = &now
		a.Status = d.ApprovalStatusCancelled
		if !a.ExpiresAt.After(now) {
			a.Status = d.ApprovalStatusExpired
		}
		closed = append(closed, *a)
	}
	return closed, nil
}

func (stubJobs) LockRunJobCommand(context.Context, string, string) error           { return nil }
func (stubJobs) CancelRunJobCommand(context.Context, string, string, string) error { return nil }

type approvalWindowRepo struct {
	*loopAwareRunRepo
}

func (r *approvalWindowRepo) GetApproval(ctx context.Context, tenantID, id string) (*d.AgentApproval, *d.AgentExecution, error) {
	return (&approvalTestRepo{memRunRepo: r.memRunRepo}).GetApproval(ctx, tenantID, id)
}
func (r *approvalWindowRepo) NextApprovalExpiry(context.Context, string, string) (*time.Time, error) {
	return &r.approvals[0].ExpiresAt, nil
}
func (r *approvalWindowRepo) ListReadyNodes(context.Context, string, string, int) ([]d.AgentRunNode, error) {
	return nil, nil
}

type approvalWindowJobs struct {
	stubJobs
	mgr  *uow.Manager
	wake time.Time
}

func (j *approvalWindowJobs) WithRunJobLease(ctx context.Context, _ *d.RunJobLease, fn func(context.Context) error) error {
	return j.mgr.Within(ctx, fn)
}
func (j *approvalWindowJobs) SuspendRunJob(_ context.Context, _ *d.RunJobLease, wake time.Time) error {
	j.wake = wake
	return nil
}
func (j *approvalWindowJobs) CompleteRunJob(context.Context, *d.RunJobLease, string, string) error {
	return nil
}

func TestApprovalExpirationClosesRun(t *testing.T) {
	const approvalID = "55555555-5555-4555-8555-555555555555"
	const runID = "66666666-6666-4666-8666-666666666666"
	const userID = "77777777-7777-4777-8777-777777777777"
	const tenantID = "88888888-8888-4888-8888-888888888888"
	for _, action := range []string{"worker", "approve", "reject"} {
		t.Run(action, func(t *testing.T) {
			mgr := newTestUoWManager(t)
			jobs := &approvalWindowJobs{mgr: mgr}
			now := time.Now().UTC()
			a := &d.AgentApproval{ID: approvalID, TenantID: tenantID, RunID: runID, OwnerUserID: userID, Revision: 1, Status: d.ApprovalStatusPending, ExpiresAt: now.Add(time.Minute)}
			run := &d.AgentRun{ID: runID, TenantID: tenantID, OwnerUserID: userID, Revision: 1, DeadlineAt: now.Add(2 * time.Minute), Status: d.RunStatusWaitingApproval}
			repo := &approvalWindowRepo{&loopAwareRunRepo{memRunRepo: &memRunRepo{run: run, node: d.AgentRunNode{Status: d.NodeStatusWaitingApproval}, approvals: []*d.AgentApproval{a}}}}
			runs := &RunService{repo: repo, jobs: jobs, manager: mgr, resources: &stubResources{}}
			s := &Scheduler{repo: repo, jobs: jobs, manager: mgr, runs: runs}
			lease := &d.RunJobLease{TenantID: tenantID, RunID: runID}
			ctx := context.Background()
			if err := s.waitForApproval(ctx, lease); err != nil || !jobs.wake.Equal(a.ExpiresAt) {
				t.Fatalf("expected wake at ticket expiry, got %v (%v)", jobs.wake, err)
			}
			a.ExpiresAt = now.Add(-time.Second)
			if action == "worker" {
				if err := s.waitForApproval(ctx, lease); err != nil {
					t.Fatal(err)
				}
			} else {
				svc := &ApprovalService{repo: repo, jobs: jobs, manager: mgr, runs: runs}
				p := identity.Principal{TenantID: tenantID, UserID: userID, Audience: "creator", Roles: []string{"creator"}}
				decide := svc.Approve
				if action == "reject" {
					decide = svc.Reject
				}
				_, err := decide(ctx, p, approvalID, d.ApprovalDecisionInput{}, "")
				var public *pe.AppError
				if !errors.As(err, &public) || public.Code != "agent.approval_expired" {
					t.Fatalf("expected expiry, got %v", err)
				}
			}
			if repo.terminatedCode != "agent.approval_expired" || repo.run.Status != d.RunStatusFailed || repo.node.Status != d.NodeStatusCancelled || a.Status != d.ApprovalStatusExpired {
				t.Fatal("expiry did not close ticket, node and run")
			}
			if len(repo.events) != 2 || repo.events[0].EventName != "approval.decided" || repo.events[1].EventName != "run.failed" {
				t.Fatal("decision must precede terminal event")
			}
		})
	}
}
