package application

import (
	"context"
	"errors"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"
)

type expiredApprovalRepoStub struct {
	d.RunRepository
	approval     *d.AgentApproval
	cancelCalled bool
	cancelInTx   bool
	cancelReason string
}

func (r *expiredApprovalRepoStub) GetApproval(context.Context, string, string) (*d.AgentApproval, *d.AgentExecution, error) {
	cp := *r.approval
	return &cp, nil, nil
}

func (r *expiredApprovalRepoStub) CancelApproval(ctx context.Context, _, _ string, _ int64, reason string) error {
	r.cancelCalled = true
	r.cancelInTx = uow.InTransaction(ctx)
	r.cancelReason = reason
	if !r.cancelInTx {
		return uow.ErrTransactionRequired
	}
	return nil
}

func (r *expiredApprovalRepoStub) GetRunOnly(context.Context, string, string) (*d.AgentRun, error) {
	return &d.AgentRun{ID: r.approval.RunID, Revision: 1}, nil
}

func TestApprovalServiceExpiredTicketCancelsWithinTransaction(t *testing.T) {
	mgr := newTestUoWManager(t)
	approvalID := "55555555-5555-4555-8555-555555555555"
	runID := "66666666-6666-4666-8666-666666666666"
	userID := "77777777-7777-4777-8777-777777777777"
	tenantID := "88888888-8888-4888-8888-888888888888"

	for _, action := range []string{"approve", "reject"} {
		t.Run(action, func(t *testing.T) {
			repo := &expiredApprovalRepoStub{
				approval: &d.AgentApproval{
					ID:          approvalID,
					TenantID:    tenantID,
					Revision:    1,
					OwnerUserID: userID,
					RunID:       runID,
					ToolKey:     "novel_chapters",
					ToolTitle:   "章节读写管理",
					SideEffect:  string(d.SideEffectTransactional),
					Status:      d.ApprovalStatusPending,
					ExpiresAt:   time.Now().UTC().Add(-time.Minute),
				},
			}
			svc := &ApprovalService{repo: repo, manager: mgr}
			p := identity.Principal{TenantID: tenantID, UserID: userID, Audience: "creator", Roles: []string{"creator"}}

			var err error
			if action == "approve" {
				_, err = svc.Approve(context.Background(), p, approvalID, d.ApprovalDecisionInput{}, "")
			} else {
				_, err = svc.Reject(context.Background(), p, approvalID, d.ApprovalDecisionInput{}, "")
			}

			var appErr *pe.AppError
			if !errors.As(err, &appErr) || appErr.Code != "agent.approval_expired" {
				t.Fatalf("expected agent.approval_expired, got %v", err)
			}
			if !repo.cancelCalled || !repo.cancelInTx || repo.cancelReason != "expired" {
				t.Fatalf("expected CancelApproval(reason=expired) inside UoW tx, got called=%v inTx=%v reason=%q", repo.cancelCalled, repo.cancelInTx, repo.cancelReason)
			}
		})
	}
}
