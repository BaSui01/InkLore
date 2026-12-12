package application

import (
	"context"
	"errors"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
)

func authorizeRunAudit(p identity.Principal) error {
	if p.Audience != "admin" || !scope.ValidID(p.TenantID) || !scope.ValidID(p.UserID) {
		return d.ErrForbidden()
	}
	for _, role := range p.Roles {
		if role == "operator" || role == "auditor" {
			return nil
		}
	}
	return d.ErrForbidden()
}

func (s *RunService) auditView(ctx context.Context, tenantID string, record d.AuditRunRecord) (d.AuditRunView, error) {
	view := record.View
	if len(record.ReceiptIDs) == 0 {
		// Missing receipts cannot establish that a model-backed run was free.
		view.CostMicros = nil
		return view, nil
	}
	usage, ok := s.gateway.(d.RunUsagePort)
	if !ok {
		return d.AuditRunView{}, errors.New("agent run audit: usage reader unavailable")
	}
	cost, err := usage.SumReceiptCostMicros(ctx, tenantID, record.ReceiptIDs)
	if err != nil {
		return d.AuditRunView{}, err
	}
	view.CostMicros = &cost
	return view, nil
}

func (s *RunService) ListAuditRuns(ctx context.Context, p identity.Principal, query d.ListQuery) (*d.AuditRunPage, error) {
	if err := authorizeRunAudit(p); err != nil {
		return nil, err
	}
	records, more, err := s.repo.ListAuditRuns(ctx, p.TenantID, query)
	if err != nil {
		return nil, err
	}
	page := &d.AuditRunPage{Items: make([]d.AuditRunView, 0, len(records)), HasMore: more}
	for _, record := range records {
		view, err := s.auditView(ctx, p.TenantID, record)
		if err != nil {
			return nil, err
		}
		page.Items = append(page.Items, view)
	}
	return page, nil
}

func (s *RunService) GetAuditRun(ctx context.Context, p identity.Principal, id string) (*d.AuditRunView, error) {
	if err := authorizeRunAudit(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrNotFound()
	}
	record, err := s.repo.GetAuditRun(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}
	view, err := s.auditView(ctx, p.TenantID, *record)
	return &view, err
}

func authorizeRunOperator(p identity.Principal) error {
	if p.Audience != "admin" || !scope.ValidID(p.TenantID) || !scope.ValidID(p.UserID) {
		return d.ErrForbidden()
	}
	for _, role := range p.Roles {
		if role == "operator" {
			return nil
		}
	}
	return d.ErrForbidden()
}

func (s *RunService) GetAuditRunDetail(ctx context.Context, p identity.Principal, id string) (*d.AuditRunDetailView, error) {
	if err := authorizeRunAudit(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrNotFound()
	}
	detailRepo, ok := s.repo.(d.AuditRunDetailRepository)
	if !ok {
		rec, err := s.repo.GetAuditRun(ctx, p.TenantID, id)
		if err != nil {
			return nil, err
		}
		view, err := s.auditView(ctx, p.TenantID, *rec)
		if err != nil {
			return nil, err
		}
		return &d.AuditRunDetailView{
			Run:          view,
			ReceiptCount: len(rec.ReceiptIDs),
			Nodes:        []d.AuditRunNodeSummary{},
			Events:       []d.AuditRunEventSummary{},
		}, nil
	}
	rec, err := detailRepo.GetAuditRunDetail(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}
	view, err := s.auditView(ctx, p.TenantID, rec.Run)
	if err != nil {
		return nil, err
	}
	return &d.AuditRunDetailView{
		Run:             view,
		ContextAssembly: rec.ContextAssembly,
		ReceiptCount:    len(rec.Run.ReceiptIDs),
		Nodes:           rec.Nodes,
		Events:          rec.Events,
	}, nil
}

func (s *RunService) ForceCancelAuditRun(ctx context.Context, p identity.Principal, id string) (*d.AuditRunView, error) {
	if err := authorizeRunOperator(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrNotFound()
	}
	run, _, err := s.repo.GetRun(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}
	if !run.Status.IsTerminal() {
		if run.Status == d.RunStatusRunning {
			if err := s.manager.Within(ctx, func(tx context.Context) error {
				if err := s.jobs.LockRunJobCommand(tx, p.TenantID, run.PlatformJobID); err != nil {
					return err
				}
				updated, err := s.repo.UpdateRunStatus(tx, p.TenantID, id, run.Revision, d.RunStatusCancelling)
				if err != nil {
					return err
				}
				run = updated
				return nil
			}); err != nil {
				return nil, err
			}
		}
		if _, err := s.Terminate(ctx, p.TenantID, id, run.Revision, d.RunStatusCancelled, "admin_force_cancelled", "agent.admin_force_cancelled", false, nil); err != nil {
			return nil, err
		}
	}
	return s.GetAuditRun(ctx, p, id)
}
