package infrastructure

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	d "InkLore/internal/agent/domain"
)

// --- Approvals ---

type approvalRow struct {
	ID             string         `gorm:"column:id"`
	TenantID       string         `gorm:"column:tenant_id"`
	CreatedAt      time.Time      `gorm:"column:created_at"`
	UpdatedAt      time.Time      `gorm:"column:updated_at"`
	Revision       int64          `gorm:"column:revision"`
	OwnerUserID    string         `gorm:"column:owner_user_id"`
	RunID          string         `gorm:"column:run_id"`
	NodeID         string         `gorm:"column:node_id"`
	ExecutionID    string         `gorm:"column:execution_id"`
	ToolVersionID  string         `gorm:"column:tool_version_id"`
	ToolKey        string         `gorm:"column:tool_key"`
	ToolTitle      string         `gorm:"column:tool_title"`
	SideEffect     string         `gorm:"column:side_effect"`
	ArgumentsHash  string         `gorm:"column:arguments_hash"`
	SourceRevision int64          `gorm:"column:source_revision"`
	Status         string         `gorm:"column:status"`
	ExpiresAt      time.Time      `gorm:"column:expires_at"`
	DecidedAt      sql.NullTime   `gorm:"column:decided_at"`
	DecisionReason sql.NullString `gorm:"column:decision_reason"`
}

func (row *approvalRow) toDomain() *d.AgentApproval {
	var decidedAt *time.Time
	if row.DecidedAt.Valid {
		decidedAt = &row.DecidedAt.Time
	}
	var decReason *string
	if row.DecisionReason.Valid {
		decReason = &row.DecisionReason.String
	}

	return &d.AgentApproval{
		ID:             row.ID,
		TenantID:       row.TenantID,
		CreatedAt:      row.CreatedAt,
		UpdatedAt:      row.UpdatedAt,
		Revision:       row.Revision,
		OwnerUserID:    row.OwnerUserID,
		RunID:          row.RunID,
		NodeID:         row.NodeID,
		ExecutionID:    row.ExecutionID,
		ToolVersionID:  row.ToolVersionID,
		ToolKey:        row.ToolKey,
		ToolTitle:      row.ToolTitle,
		SideEffect:     row.SideEffect,
		ArgumentsHash:  row.ArgumentsHash,
		SourceRevision: row.SourceRevision,
		Status:         d.ApprovalStatus(row.Status),
		ExpiresAt:      row.ExpiresAt,
		DecidedAt:      decidedAt,
		DecisionReason: decReason,
	}
}

func (r *RunRepositoryPostgres) CreateApproval(ctx context.Context, tenantID string, app *d.AgentApproval) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	return db.Exec(`
		INSERT INTO agent_approvals (
			id, tenant_id, created_at, updated_at, revision, owner_user_id,
			run_id, node_id, execution_id, tool_version_id, arguments_hash,
			source_revision, status, expires_at
		) VALUES (
			?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?,
			?, ?, ?
		)
	`,
		app.ID, tenantID, app.CreatedAt, app.UpdatedAt, app.Revision, app.OwnerUserID,
		app.RunID, app.NodeID, app.ExecutionID, app.ToolVersionID, app.ArgumentsHash,
		app.SourceRevision, string(app.Status), app.ExpiresAt,
	).Error
}

func (r *RunRepositoryPostgres) GetApproval(ctx context.Context, tenantID, approvalID string) (*d.AgentApproval, *d.AgentExecution, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, err
	}

	var row approvalRow
	q := db.Raw(`
		SELECT a.*, t.tool_key, t.title AS tool_title, tv.side_effect
		FROM agent_approvals a
		JOIN agent_tool_versions tv ON tv.tenant_id = a.tenant_id AND tv.id = a.tool_version_id
		JOIN agent_tools t ON t.tenant_id = tv.tenant_id AND t.id = tv.tool_id
		WHERE a.tenant_id = ? AND a.id = ?
	`, tenantID, approvalID).Scan(&row)
	if q.Error != nil {
		return nil, nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, nil, d.ErrNotFound()
	}

	exec, err := r.GetExecutionByID(ctx, tenantID, row.ExecutionID)
	if err != nil {
		return row.toDomain(), nil, nil
	}

	return row.toDomain(), exec, nil
}

type approvalJoinedRow struct {
	Approval        approvalRow `gorm:"embedded"`
	FrozenArguments string      `gorm:"column:frozen_arguments"`
}

func (r *RunRepositoryPostgres) ListPendingApprovals(ctx context.Context, tenantID, ownerID string, query d.ListQuery) ([]d.ApprovalView, *string, bool, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, false, err
	}

	limit := query.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}

	qb := db.Table("agent_approvals a").
		Select("a.*, e.frozen_arguments, t.tool_key, t.title AS tool_title, tv.side_effect").
		Joins("JOIN agent_executions e ON e.tenant_id = a.tenant_id AND e.id = a.execution_id").
		Joins("JOIN agent_tool_versions tv ON tv.tenant_id = a.tenant_id AND tv.id = a.tool_version_id").
		Joins("JOIN agent_tools t ON t.tenant_id = tv.tenant_id AND t.id = tv.tool_id").
		Where("a.tenant_id = ? AND a.owner_user_id = ? AND a.status = 'pending'", tenantID, ownerID)

	if query.BeforeTime != "" && query.BeforeID != "" {
		qb = qb.Where("(a.created_at, a.id) < (?, ?)", query.BeforeTime, query.BeforeID)
	}

	var rows []approvalJoinedRow
	if err := qb.Order("a.created_at DESC, a.id DESC").Limit(limit + 1).Find(&rows).Error; err != nil {
		return nil, nil, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}

	views := make([]d.ApprovalView, 0, len(rows))
	for _, r := range rows {
		dom := r.Approval.toDomain()
		views = append(views, d.ApprovalView{
			ID:             dom.ID,
			Revision:       dom.Revision,
			CreatedAt:      dom.CreatedAt,
			UpdatedAt:      dom.UpdatedAt,
			RunID:          dom.RunID,
			NodeID:         dom.NodeID,
			OwnerUserID:    dom.OwnerUserID,
			ToolVersionID:  dom.ToolVersionID,
			ToolKey:        dom.ToolKey,
			ToolTitle:      dom.ToolTitle,
			SideEffect:     dom.SideEffect,
			ArgumentsHash:  dom.ArgumentsHash,
			ArgumentsJSON:  r.FrozenArguments,
			SourceRevision: dom.SourceRevision,
			Status:         dom.Status,
			ExpiresAt:      dom.ExpiresAt,
			DecidedAt:      dom.DecidedAt,
			DecisionReason: dom.DecisionReason,
		})
	}

	var nextCursor *string
	if hasMore && len(rows) > 0 {
		last := rows[len(rows)-1]
		c := fmt.Sprintf("%s_%s", last.Approval.CreatedAt.UTC().Format(time.RFC3339Nano), last.Approval.ID)
		nextCursor = &c
	}

	return views, nextCursor, hasMore, nil
}

func (r *RunRepositoryPostgres) transitionApprovalStatus(ctx context.Context, tenantID, approvalID string, expectedRev int64, targetStatus, reason string) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	q := db.Exec(`
		UPDATE agent_approvals
		SET status = ?, decided_at = now(), decision_reason = NULLIF(?, ''),
		    revision = revision + 1, updated_at = now()
		WHERE tenant_id = ? AND id = ? AND revision = ? AND status = 'pending'
	`, targetStatus, reason, tenantID, approvalID, expectedRev)

	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"approval_id": approvalID, "expected_revision": expectedRev})
	}
	return nil
}

func (r *RunRepositoryPostgres) ConsumeApproval(ctx context.Context, tenantID, approvalID string, expectedRev int64, reason string) error {
	return r.transitionApprovalStatus(ctx, tenantID, approvalID, expectedRev, "consumed", reason)
}

func (r *RunRepositoryPostgres) RejectApproval(ctx context.Context, tenantID, approvalID string, expectedRev int64, reason string) error {
	return r.transitionApprovalStatus(ctx, tenantID, approvalID, expectedRev, "rejected", reason)
}

func (r *RunRepositoryPostgres) CancelApproval(ctx context.Context, tenantID, approvalID string, expectedRev int64, reason string) error {
	return r.transitionApprovalStatus(ctx, tenantID, approvalID, expectedRev, "cancelled", reason)
}
