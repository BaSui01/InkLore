package application

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
)

// ApprovalService manages human-in-the-loop approvals for agent tool invocations.
type ApprovalService struct {
	repo      d.RunRepository
	runs      *RunService
	jobs      d.JobsPort
	resources d.TaskResourcePort
	manager   *uow.Manager
}

// NewApprovalService constructs an ApprovalService.
func NewApprovalService(
	repo d.RunRepository,
	runs *RunService,
	jobs d.JobsPort,
	resources d.TaskResourcePort,
	manager *uow.Manager,
) (*ApprovalService, error) {
	if repo == nil {
		return nil, errors.New("agent approval service: repository required")
	}
	if runs == nil {
		return nil, errors.New("agent approval service: run service required")
	}
	if manager == nil || jobs == nil {
		return nil, errors.New("agent approval service: jobs and uow manager required")
	}
	return &ApprovalService{
		repo:      repo,
		runs:      runs,
		jobs:      jobs,
		resources: resources,
		manager:   manager,
	}, nil
}

// AuthorizeCreator verifies that the principal is an authenticated creator.
func (s *ApprovalService) AuthorizeCreator(p identity.Principal) error {
	if p.Audience != "creator" {
		return d.ErrForbidden()
	}
	for _, r := range p.Roles {
		if r == "creator" {
			return nil
		}
	}
	return d.ErrForbidden()
}

// ListApprovals lists pending approvals for the creator.
func (s *ApprovalService) ListApprovals(ctx context.Context, p identity.Principal, query d.ListQuery) ([]d.ApprovalView, *string, bool, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, nil, false, err
	}
	items, cursor, more, err := s.repo.ListPendingApprovals(ctx, p.TenantID, p.UserID, query)
	if err != nil {
		return nil, nil, false, err
	}
	visible := make([]d.ApprovalView, 0, len(items))
	for _, item := range items {
		if err := s.runs.AuthorizeRun(ctx, p, item.RunID); err != nil {
			if hiddenResource(err) {
				continue
			}
			return nil, nil, false, err
		}
		visible = append(visible, item)
	}
	return visible, cursor, more, nil
}

// GetApproval retrieves a single approval by ID.
func (s *ApprovalService) GetApproval(ctx context.Context, p identity.Principal, approvalID string) (*d.ApprovalView, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(approvalID) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid approval_id"})
	}

	app, exec, err := s.repo.GetApproval(ctx, p.TenantID, approvalID)
	if err != nil {
		return nil, err
	}
	if app.OwnerUserID != p.UserID && p.Audience != "admin" {
		return nil, d.ErrNotFound()
	}

	if err := s.runs.AuthorizeRun(ctx, p, app.RunID); err != nil {
		return nil, err
	}
	argsJSON := ""
	if exec != nil && len(exec.FrozenArguments) > 0 {
		argsJSON = string(exec.FrozenArguments)
	}

	return &d.ApprovalView{
		ID:             app.ID,
		Revision:       app.Revision,
		CreatedAt:      app.CreatedAt,
		UpdatedAt:      app.UpdatedAt,
		RunID:          app.RunID,
		NodeID:         app.NodeID,
		OwnerUserID:    app.OwnerUserID,
		ToolVersionID:  app.ToolVersionID,
		ToolKey:        app.ToolKey,
		ToolTitle:      app.ToolTitle,
		SideEffect:     app.SideEffect,
		ArgumentsHash:  app.ArgumentsHash,
		ArgumentsJSON:  argsJSON,
		SourceRevision: app.SourceRevision,
		Status:         app.Status,
		ExpiresAt:      app.ExpiresAt,
		DecidedAt:      app.DecidedAt,
		DecisionReason: app.DecisionReason,
	}, nil
}

func (s *ApprovalService) Approve(ctx context.Context, p identity.Principal, id string, in d.ApprovalDecisionInput, _ string) (*d.ApprovalView, error) {
	return s.decide(ctx, p, id, in, d.ApprovalStatusConsumed)
}

func (s *ApprovalService) Reject(ctx context.Context, p identity.Principal, id string, in d.ApprovalDecisionInput, _ string) (*d.ApprovalView, error) {
	return s.decide(ctx, p, id, in, d.ApprovalStatusRejected)
}

func (s *ApprovalService) decide(ctx context.Context, p identity.Principal, id string, in d.ApprovalDecisionInput, target d.ApprovalStatus) (*d.ApprovalView, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid approval_id"})
	}
	app, _, err := s.repo.GetApproval(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}
	if app.TenantID != p.TenantID || app.OwnerUserID != p.UserID {
		return nil, d.ErrNotFound()
	}
	if err = s.runs.AuthorizeRun(ctx, p, app.RunID); err != nil {
		return nil, err
	}
	if app.Status == d.ApprovalStatusExpired {
		return nil, d.ErrApprovalExpired(nil)
	}
	if app.Status != d.ApprovalStatusPending {
		return nil, d.ErrApprovalConsumed(nil)
	}
	binding, err := s.repo.GetRunOnly(ctx, p.TenantID, app.RunID)
	if err != nil {
		return nil, err
	}
	var committed error
	err = s.manager.Within(ctx, func(tx context.Context) error {
		// Job → Run → ticket. Use the same lock order as cancellation and
		// worker completion, including while other nodes are still active.
		if err := s.jobs.LockRunJobCommand(tx, p.TenantID, binding.PlatformJobID); err != nil {
			return err
		}
		run, err := s.repo.LockRun(tx, p.TenantID, app.RunID)
		if err != nil {
			return err
		}
		if run.OwnerUserID != p.UserID || run.PlatformJobID != binding.PlatformJobID {
			return d.ErrNotFound()
		}
		if run.Status != d.RunStatusWaitingApproval && run.Status != d.RunStatusRunning {
			return d.ErrApprovalConsumed(nil)
		}
		app, exec, err := s.repo.GetApproval(tx, p.TenantID, id)
		if err != nil {
			return err
		}
		if app.RunID != run.ID || app.OwnerUserID != p.UserID {
			return d.ErrNotFound()
		}
		if app.Status == d.ApprovalStatusExpired {
			return d.ErrApprovalExpired(nil)
		}
		if app.Status != d.ApprovalStatusPending {
			return d.ErrApprovalConsumed(nil)
		}
		now, err := s.repo.DatabaseTime(tx)
		if err != nil {
			return err
		}
		fail := func(code string, public error) error {
			_, err := s.runs.Terminate(tx, p.TenantID, run.ID, run.Revision, d.RunStatusFailed, "", code, false, nil)
			if err == nil {
				committed = public
			}
			return err
		}
		expire := func() error {
			return fail("agent.approval_expired", d.ErrApprovalExpired(map[string]any{"expires_at": app.ExpiresAt}))
		}
		if !app.ExpiresAt.After(now) || !run.DeadlineAt.After(now) {
			return expire()
		}
		if in.ExpectedRevision != app.Revision {
			return d.ErrVersionConflict(map[string]any{"current_revision": app.Revision})
		}
		if exec == nil || exec.Status != d.ExecutionStatusPrepared || exec.ID != app.ExecutionID || exec.NodeID != app.NodeID ||
			exec.RunID != app.RunID || exec.ToolVersionID != app.ToolVersionID || exec.ArgumentsHash != app.ArgumentsHash ||
			in.ArgumentsHash != app.ArgumentsHash || in.SourceRevision != app.SourceRevision {
			return d.ErrApprovalBindingMismatch(nil)
		}
		node, err := s.repo.GetNodeByID(tx, p.TenantID, app.RunID, app.NodeID)
		if err != nil {
			return err
		}
		var cp nodeCheckpoint
		if node.Status != d.NodeStatusWaitingApproval || json.Unmarshal(node.Checkpoint, &cp) != nil || cp.PendingApprovalID != app.ID {
			return d.ErrApprovalBindingMismatch(nil)
		}
		if target == d.ApprovalStatusConsumed {
			if app.TargetRevoked {
				return fail("agent.approval_source_changed", d.ErrApprovalSourceChanged(map[string]any{"approval_id": id, "reason": "tool_binding_changed"}))
			}
			if s.resources == nil || run.ResourceID == nil || run.ResourceType == nil {
				return d.ErrApprovalBindingMismatch(nil)
			}
			expectedHash := ""
			if run.SourceHash != nil {
				expectedHash = *run.SourceHash
			}
			unchanged, err := s.resources.VerifySourceUnchanged(tx, p, run.TaskKind, s.runs.buildRunView(run, nil).Resource, app.SourceRevision, expectedHash)
			if err != nil {
				return err
			}
			if !unchanged {
				return fail("agent.approval_source_changed", d.ErrApprovalSourceChanged(map[string]any{"approval_id": id, "source_revision": app.SourceRevision}))
			}
		}
		decision, err := s.repo.DecideApproval(tx, app, p.UserID, target, in.Reason)
		if err != nil {
			return err
		}
		if err = emitApprovalDecision(tx, s.repo, decision); err != nil {
			return err
		}
		if decision.Status == d.ApprovalStatusExpired {
			return expire()
		}
		if decision.Status == d.ApprovalStatusRejected {
			_, err = s.runs.Terminate(tx, p.TenantID, run.ID, run.Revision, d.RunStatusCancelled, "approval_rejected", "", false, nil)
			return err
		}
		if decision.Status != d.ApprovalStatusConsumed {
			return d.ErrApprovalBindingMismatch(nil)
		}
		if err = s.repo.UpdateNodeStatus(tx, p.TenantID, node.ID, node.Revision, d.NodeStatusReady); err != nil {
			return err
		}
		if err = approvalEvent(tx, s.repo, decision, "node.updated", d.NodeUpdatedPayload{NodeID: node.ID, Status: d.NodeStatusReady}); err != nil {
			return err
		}
		// A worker with an active sibling must keep its lease. It rechecks
		// readiness under the Job lock immediately before suspension.
		if run.Status == d.RunStatusWaitingApproval {
			if _, err = s.repo.UpdateRunStatus(tx, p.TenantID, run.ID, run.Revision, d.RunStatusRunning); err != nil {
				return err
			}
			return s.jobs.WakeRunJob(tx, p.TenantID, run.PlatformJobID)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if committed != nil {
		return nil, committed
	}
	return s.GetApproval(ctx, p, id)
}

func approvalEvent(ctx context.Context, repo d.RunRepository, app *d.AgentApproval, name string, payload any) error {
	if app.DecidedAt == nil {
		return d.ErrApprovalBindingMismatch(nil)
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	seq, err := repo.AllocateNextSeq(ctx, app.TenantID, app.RunID)
	if err != nil {
		return err
	}
	return repo.AppendEvent(ctx, app.TenantID, &d.AgentRunEvent{
		ID: uuid.NewString(), TenantID: app.TenantID, RunID: app.RunID, CreatedAt: *app.DecidedAt, UpdatedAt: *app.DecidedAt, ExpiresAt: app.DecidedAt.Add(7 * 24 * time.Hour),
		Seq: seq, EventName: name, Payload: data,
	})
}

func emitApprovalDecision(ctx context.Context, repo d.RunRepository, app *d.AgentApproval) error {
	if app.DecidedAt == nil {
		return d.ErrApprovalBindingMismatch(nil)
	}
	return approvalEvent(ctx, repo, app, "approval.decided", d.ApprovalDecidedPayload{
		ApprovalID: app.ID, NodeID: app.NodeID, Status: app.Status, DecidedBy: app.DecidedBy, DecidedAt: *app.DecidedAt,
	})
}

func closePendingApprovals(ctx context.Context, repo d.RunRepository, tenantID, runID string) error {
	closed, err := repo.CloseApprovals(ctx, tenantID, runID)
	if err != nil {
		return err
	}
	for idx := range closed {
		if err := emitApprovalDecision(ctx, repo, &closed[idx]); err != nil {
			return err
		}
	}
	return nil
}

// An approval may arrive before a sibling finishes. Recheck node readiness
// under the same Job and Run locks as the callback before releasing the lease.
func (s *Scheduler) waitForApproval(ctx context.Context, lease *d.RunJobLease) error {
	return s.jobs.WithRunJobLease(ctx, lease, func(tx context.Context) error {
		run, err := s.repo.LockRun(tx, lease.TenantID, lease.RunID)
		if err != nil {
			return err
		}
		now, err := s.repo.DatabaseTime(tx)
		if err != nil {
			return err
		}
		ready, err := s.repo.ListReadyNodes(tx, run.TenantID, run.ID, 1)
		if err != nil {
			return err
		}
		if len(ready) > 0 {
			return s.jobs.SuspendRunJob(tx, lease, now)
		}
		expires, err := s.repo.NextApprovalExpiry(tx, run.TenantID, run.ID)
		if err != nil {
			return err
		}
		if expires == nil {
			return s.completeRun(tx, lease, run.Revision, d.RunStatusFailed, "agent.approval_binding_mismatch")
		}
		wake := *expires
		if run.DeadlineAt.Before(wake) {
			wake = run.DeadlineAt
		}
		if !wake.After(now) {
			return s.completeRun(tx, lease, run.Revision, d.RunStatusFailed, "agent.approval_expired")
		}
		if run.Status != d.RunStatusWaitingApproval {
			if _, err = s.repo.UpdateRunStatus(tx, run.TenantID, run.ID, run.Revision, d.RunStatusWaitingApproval); err != nil {
				return err
			}
		}
		return s.jobs.SuspendRunJob(tx, lease, wake)
	})
}
