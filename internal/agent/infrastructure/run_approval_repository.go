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
	TargetRevoked  bool           `gorm:"column:target_revoked"`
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
	DecidedBy      *string        `gorm:"column:decided_by"`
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
		TargetRevoked:  row.TargetRevoked,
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
		DecidedBy:      row.DecidedBy,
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
		SELECT a.*, t.tool_key, t.title AS tool_title, tv.side_effect,
			(NOT t.enabled OR t.deleted_at IS NOT NULL OR (tv.mcp_server_id IS NOT NULL AND NOT EXISTS (
				SELECT 1 FROM agent_mcp_servers s WHERE s.tenant_id=tv.tenant_id AND s.id=tv.mcp_server_id
					AND s.revision=tv.mcp_server_revision AND s.enabled AND s.credential_bound AND s.deleted_at IS NULL
			))) AS target_revoked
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
		return nil, nil, err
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
		Where("a.tenant_id = ? AND a.owner_user_id = ? AND a.status = 'pending' AND a.expires_at > clock_timestamp()", tenantID, ownerID)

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

func (r *RunRepositoryPostgres) NextApprovalExpiry(ctx context.Context, tenantID, runID string) (*time.Time, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var result struct{ ExpiresAt time.Time }
	q := db.Raw(`SELECT expires_at FROM agent_approvals
		WHERE tenant_id=? AND run_id=? AND status='pending'
		ORDER BY expires_at LIMIT 1`, tenantID, runID).Scan(&result)
	if q.Error != nil || q.RowsAffected == 0 {
		return nil, q.Error
	}
	return &result.ExpiresAt, nil
}

// The caller holds the Job and Run locks. Use one database timestamp for
// deadline comparison and the recorded decision, including a late callback.
func (r *RunRepositoryPostgres) DecideApproval(ctx context.Context, app *d.AgentApproval, actor string, target d.ApprovalStatus, reason string) (*d.AgentApproval, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return nil, err
	}
	if target != d.ApprovalStatusConsumed && target != d.ApprovalStatusRejected {
		return nil, d.ErrValidationFailed(nil)
	}
	var row approvalRow
	q := db.Raw(`WITH decision AS MATERIALIZED (
		SELECT a.id, clock_timestamp() AS at, LEAST(a.expires_at,r.deadline_at) AS deadline
		FROM agent_approvals a JOIN agent_runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id
		WHERE a.tenant_id=? AND a.run_id=? AND a.id=? AND a.owner_user_id=? AND a.status='pending' AND a.revision=?
			AND r.status IN ('waiting_approval','running') AND r.deleted_at IS NULL
		FOR UPDATE OF a
	)
	UPDATE agent_approvals a SET
		status=CASE WHEN d.at>=d.deadline THEN 'expired' ELSE ? END,
		decided_by=CASE WHEN d.at<d.deadline THEN a.owner_user_id END,
		decision_reason=CASE WHEN d.at>=d.deadline THEN 'expired' ELSE NULLIF(?, '') END,
		decided_at=d.at, updated_at=d.at, revision=a.revision+1
	FROM decision d WHERE a.tenant_id=? AND a.id=d.id AND a.status='pending'
	RETURNING a.*`, app.TenantID, app.RunID, app.ID, actor, app.Revision, string(target), reason, app.TenantID).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected != 1 {
		return nil, d.ErrVersionConflict(map[string]any{"approval_id": app.ID})
	}
	return row.toDomain(), nil
}

// Closing a Run also closes every remaining ticket, even on cancellation
// while another sibling is still running.
func (r *RunRepositoryPostgres) CloseApprovals(ctx context.Context, tenantID, runID string) ([]d.AgentApproval, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return nil, err
	}
	var rows []approvalRow
	err = db.Raw(`WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS at)
	UPDATE agent_approvals a SET
		status=CASE WHEN t.at>=LEAST(a.expires_at,r.deadline_at) THEN 'expired' ELSE 'cancelled' END,
		decided_at=t.at,updated_at=t.at,revision=a.revision+1
	FROM agent_runs r,instant t WHERE a.tenant_id=? AND a.run_id=? AND a.status='pending'
		AND r.tenant_id=a.tenant_id AND r.id=a.run_id AND r.status IN ('succeeded','failed','cancelled')
	RETURNING a.*`, tenantID, runID).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	// Every not-yet-dispatched execution is now unreachable. Never rewrite
	// a dispatched operation whose outcome may still be unknown.
	if err := db.Exec(`UPDATE agent_executions e SET status='failed',error_code=COALESCE(r.error_code,'agent.cancelled'),
			finished_at=clock_timestamp(),updated_at=clock_timestamp(),revision=e.revision+1
		FROM agent_runs r WHERE e.tenant_id=? AND e.run_id=? AND e.status='prepared'
			AND r.tenant_id=e.tenant_id AND r.id=e.run_id AND r.status IN ('succeeded','failed','cancelled')`,
		tenantID, runID).Error; err != nil {
		return nil, err
	}
	result := make([]d.AgentApproval, 0, len(rows))
	for _, row := range rows {
		result = append(result, *row.toDomain())
	}
	return result, nil
}
