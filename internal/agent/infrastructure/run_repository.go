package infrastructure

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// RunRepositoryPostgres implements d.RunRepository for PostgreSQL.
type RunRepositoryPostgres struct {
	manager *uow.Manager
}

// NewRunRepository constructs a RunRepositoryPostgres instance.
func NewRunRepository(manager *uow.Manager) (*RunRepositoryPostgres, error) {
	if manager == nil {
		return nil, errors.New("agent run repository: uow manager required")
	}
	return &RunRepositoryPostgres{manager: manager}, nil
}

func (r *RunRepositoryPostgres) db(ctx context.Context, write bool) (*gorm.DB, error) {
	var db *gorm.DB
	var err error
	if write {
		db, err = r.manager.Require(ctx)
	} else {
		db, err = r.manager.DB(ctx)
	}
	if err != nil {
		return nil, err
	}
	return db.Session(&gorm.Session{Logger: logger.Discard}), nil
}

// --- Runs ---

type runRow struct {
	ID                     string          `gorm:"column:id"`
	TenantID               string          `gorm:"column:tenant_id"`
	CreatedAt              time.Time       `gorm:"column:created_at"`
	UpdatedAt              time.Time       `gorm:"column:updated_at"`
	Revision               int64           `gorm:"column:revision"`
	OwnerUserID            string          `gorm:"column:owner_user_id"`
	OwnerSessionID         sql.NullString  `gorm:"column:owner_session_id"`
	PlatformJobID          string          `gorm:"column:platform_job_id"`
	Kind                   string          `gorm:"column:kind"`
	TaskKind               string          `gorm:"column:task_kind"`
	DiagnosticProbeKey     sql.NullString  `gorm:"column:diagnostic_probe_key"`
	TaskKey                string          `gorm:"column:task_key"`
	ResourceType           sql.NullString  `gorm:"column:resource_type"`
	ResourceID             sql.NullString  `gorm:"column:resource_id"`
	NovelID                sql.NullString  `gorm:"column:novel_id"`
	ChapterID              sql.NullString  `gorm:"column:chapter_id"`
	SourceRevision         sql.NullInt64   `gorm:"column:source_revision"`
	SourceHash             sql.NullString  `gorm:"column:source_hash"`
	SelectionStart         sql.NullInt64   `gorm:"column:selection_start_offset"`
	SelectionEnd           sql.NullInt64   `gorm:"column:selection_end_offset"`
	SelectionHash          sql.NullString  `gorm:"column:selection_source_hash"`
	SelectionScopeVerified bool            `gorm:"column:selection_scope_verified"`
	Instruction            string          `gorm:"column:instruction"`
	DefinitionVersionID    sql.NullString  `gorm:"column:definition_version_id"`
	WorkflowVersionID      sql.NullString  `gorm:"column:workflow_version_id"`
	PolicyVersionID        string          `gorm:"column:policy_version_id"`
	ApprovalMode           string          `gorm:"column:approval_mode"`
	AgentOverridesJSON     sql.NullString  `gorm:"column:agent_overrides"`
	DecisionModelID        sql.NullString  `gorm:"column:decision_model_id"`
	Temperature            sql.NullFloat64 `gorm:"column:temperature"`
	WebSearchEnabled       bool            `gorm:"column:web_search_enabled"`
	McpEnabled             bool            `gorm:"column:mcp_enabled"`
	MaxBudgetMicros        sql.NullInt64   `gorm:"column:max_budget_micros"`
	ContextAssemblyJSON    sql.NullString  `gorm:"column:context_assembly"`
	Status                 string          `gorm:"column:status"`
	NextSeq                int64           `gorm:"column:next_seq"`
	RetainedFromSeq        int64           `gorm:"column:retained_from_seq"`
	DeadlineAt             time.Time       `gorm:"column:deadline_at"`
	StartedAt              sql.NullTime    `gorm:"column:started_at"`
	FinishedAt             sql.NullTime    `gorm:"column:finished_at"`
	ErrorCode              sql.NullString  `gorm:"column:error_code"`
	TerminalReason         sql.NullString  `gorm:"column:terminal_reason"`
	Retryable              bool            `gorm:"column:retryable"`
	UsageReceiptIDs        TextArray       `gorm:"column:usage_receipt_ids;type:text[]"`
	DeletedAt              sql.NullTime    `gorm:"column:deleted_at"`
}

func (row *runRow) toDomain() *d.AgentRun {
	var probeKey *string
	if row.DiagnosticProbeKey.Valid {
		probeKey = &row.DiagnosticProbeKey.String
	}
	var resType *string
	if row.ResourceType.Valid {
		resType = &row.ResourceType.String
	}
	var resID *string
	if row.ResourceID.Valid {
		resID = &row.ResourceID.String
	}
	var novelID *string
	if row.NovelID.Valid {
		novelID = &row.NovelID.String
	}
	var chapID *string
	if row.ChapterID.Valid {
		chapID = &row.ChapterID.String
	}
	var sourceRev *int64
	if row.SourceRevision.Valid {
		sourceRev = &row.SourceRevision.Int64
	}
	var sourceHash *string
	if row.SourceHash.Valid {
		sourceHash = &row.SourceHash.String
	}
	var selection *d.Selection
	if row.SelectionStart.Valid && row.SelectionEnd.Valid && row.SelectionHash.Valid {
		selection = &d.Selection{StartOffset: int(row.SelectionStart.Int64), EndOffset: int(row.SelectionEnd.Int64), SourceHash: row.SelectionHash.String}
	}
	var defVerID *string
	if row.DefinitionVersionID.Valid {
		defVerID = &row.DefinitionVersionID.String
	}
	var wfVerID *string
	if row.WorkflowVersionID.Valid {
		wfVerID = &row.WorkflowVersionID.String
	}
	var startedAt *time.Time
	if row.StartedAt.Valid {
		startedAt = &row.StartedAt.Time
	}
	var finishedAt *time.Time
	if row.FinishedAt.Valid {
		finishedAt = &row.FinishedAt.Time
	}
	var errCode *string
	if row.ErrorCode.Valid {
		errCode = &row.ErrorCode.String
	}
	var termReason *string
	if row.TerminalReason.Valid {
		termReason = &row.TerminalReason.String
	}
	var deletedAt *time.Time
	if row.DeletedAt.Valid {
		deletedAt = &row.DeletedAt.Time
	}
	var agentOverrides map[string]d.AgentModelOverride
	if row.AgentOverridesJSON.Valid && strings.TrimSpace(row.AgentOverridesJSON.String) != "" {
		_ = json.Unmarshal([]byte(row.AgentOverridesJSON.String), &agentOverrides)
	}
	var decisionModelID *string
	if row.DecisionModelID.Valid && strings.TrimSpace(row.DecisionModelID.String) != "" {
		v := row.DecisionModelID.String
		decisionModelID = &v
	}
	var temp *float64
	if row.Temperature.Valid {
		v := row.Temperature.Float64
		temp = &v
	}
	var maxBudget *int64
	if row.MaxBudgetMicros.Valid {
		v := row.MaxBudgetMicros.Int64
		maxBudget = &v
	}

	return &d.AgentRun{
		ID:                     row.ID,
		TenantID:               row.TenantID,
		CreatedAt:              row.CreatedAt,
		UpdatedAt:              row.UpdatedAt,
		Revision:               row.Revision,
		OwnerUserID:            row.OwnerUserID,
		OwnerSessionID:         row.OwnerSessionID.String,
		PlatformJobID:          row.PlatformJobID,
		Kind:                   row.Kind,
		TaskKind:               row.TaskKind,
		DiagnosticProbeKey:     probeKey,
		TaskKey:                row.TaskKey,
		ResourceType:           resType,
		ResourceID:             resID,
		NovelID:                novelID,
		ChapterID:              chapID,
		SourceRevision:         sourceRev,
		SourceHash:             sourceHash,
		Selection:              selection,
		SelectionScopeVerified: row.SelectionScopeVerified,
		Instruction:            row.Instruction,
		DefinitionVersionID:    defVerID,
		WorkflowVersionID:      wfVerID,
		PolicyVersionID:        row.PolicyVersionID,
		ApprovalMode:           d.ApprovalMode(row.ApprovalMode),
		AgentOverrides:         agentOverrides,
		DecisionModelID:        decisionModelID,
		Temperature:            temp,
		WebSearchEnabled:       row.WebSearchEnabled,
		McpEnabled:             row.McpEnabled,
		MaxBudgetMicros:        maxBudget,
		ContextAssembly:        json.RawMessage(strings.TrimSpace(row.ContextAssemblyJSON.String)),
		Status:                 d.RunStatus(row.Status),
		NextSeq:                row.NextSeq,
		RetainedFromSeq:        row.RetainedFromSeq,
		DeadlineAt:             row.DeadlineAt,
		StartedAt:              startedAt,
		FinishedAt:             finishedAt,
		ErrorCode:              errCode,
		TerminalReason:         termReason,
		Retryable:              row.Retryable,
		UsageReceiptIDs:        []string(row.UsageReceiptIDs),
		DeletedAt:              deletedAt,
	}
}

func (r *RunRepositoryPostgres) CreateRun(ctx context.Context, tenantID string, run *d.AgentRun, nodes []d.AgentRunNode) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	var selectionStart, selectionEnd, selectionHash any
	if run.Selection != nil {
		selectionStart, selectionEnd, selectionHash = run.Selection.StartOffset, run.Selection.EndOffset, run.Selection.SourceHash
	}
	receipts := TextArray(run.UsageReceiptIDs)
	if receipts == nil {
		receipts = TextArray{}
	}

	approvalMode := string(run.ApprovalMode)
	if approvalMode == "" {
		approvalMode = string(d.ApprovalModeDecisionAuto)
	}

	var ownerSessionID any
	if scope.ValidID(run.OwnerSessionID) {
		ownerSessionID = run.OwnerSessionID
	}
	var agentOverridesJSON any
	if len(run.AgentOverrides) > 0 {
		if b, mErr := json.Marshal(run.AgentOverrides); mErr == nil {
			agentOverridesJSON = string(b)
		}
	}
	var decisionModelID any
	if run.DecisionModelID != nil && scope.ValidID(*run.DecisionModelID) {
		decisionModelID = *run.DecisionModelID
	}

	q := db.Exec(`
		INSERT INTO agent_runs (
			id, tenant_id, created_at, updated_at, revision, owner_user_id, owner_session_id, platform_job_id,
			kind, task_kind, diagnostic_probe_key, task_key, resource_type, resource_id,
			novel_id, chapter_id, source_revision, source_hash, instruction,
			selection_start_offset, selection_end_offset, selection_source_hash, selection_scope_verified,
			definition_version_id, workflow_version_id, policy_version_id, approval_mode,
			agent_overrides, decision_model_id, temperature, web_search_enabled, mcp_enabled, max_budget_micros,
			status,
			next_seq, retained_from_seq, deadline_at, started_at, finished_at,
			error_code, terminal_reason, retryable, usage_receipt_ids
		) VALUES (
			?, ?, ?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?,
			?, ?, ?, ?,
			?, ?, ?, ?,
			?::jsonb, ?, ?, ?, ?, ?,
			?,
			?, ?, ?, ?, ?,
			?, ?, ?, ?
		)
	`,
		run.ID, tenantID, run.CreatedAt, run.UpdatedAt, run.Revision, run.OwnerUserID, ownerSessionID, run.PlatformJobID,
		run.Kind, run.TaskKind, run.DiagnosticProbeKey, run.TaskKey, run.ResourceType, run.ResourceID,
		run.NovelID, run.ChapterID, run.SourceRevision, run.SourceHash, run.Instruction,
		selectionStart, selectionEnd, selectionHash, run.SelectionScopeVerified,
		run.DefinitionVersionID, run.WorkflowVersionID, run.PolicyVersionID, approvalMode,
		agentOverridesJSON, decisionModelID, run.Temperature, run.WebSearchEnabled, run.McpEnabled, run.MaxBudgetMicros,
		string(run.Status),
		run.NextSeq, run.RetainedFromSeq, run.DeadlineAt, run.StartedAt, run.FinishedAt,
		run.ErrorCode, run.TerminalReason, run.Retryable, receipts,
	)
	if q.Error != nil {
		return q.Error
	}

	for _, n := range nodes {
		deps := TextArray(n.DependsOn)
		if deps == nil {
			deps = TextArray{}
		}
		bindingsJSON := "[]"
		if len(n.InputBindings) > 0 {
			if b, bErr := json.Marshal(n.InputBindings); bErr == nil {
				bindingsJSON = string(b)
			}
		}
		nq := db.Exec(`
			INSERT INTO agent_run_nodes (
				id, tenant_id, created_at, updated_at, revision, run_id, node_key,
				role, depends_on, input_bindings, required, definition_version_id, tool_version_id,
				status, phase, iteration, attempt, lease_owner, lease_until,
				fencing_token, job_epoch, next_attempt_at, checkpoint, error_code,
				started_at, finished_at
			) VALUES (
				?, ?, ?, ?, ?, ?, ?,
				?, ?, ?::jsonb, ?, ?, ?,
				?, ?, ?, ?, ?, ?,
				?, ?, ?, ?::jsonb, ?,
				?, ?
			)
		`,
			n.ID, tenantID, n.CreatedAt, n.UpdatedAt, n.Revision, n.RunID, n.NodeKey,
			string(n.Role), deps, bindingsJSON, n.Required, n.DefinitionVersionID, n.ToolVersionID,
			string(n.Status), string(n.Phase), n.Iteration, n.Attempt, n.LeaseOwner, n.LeaseUntil,
			n.FencingToken, n.JobEpoch, n.NextAttemptAt, string(n.Checkpoint), n.ErrorCode,
			n.StartedAt, n.FinishedAt,
		)
		if nq.Error != nil {
			return nq.Error
		}
	}

	return nil
}

// InsertRunNode persists a dynamically spawned subagent node inside an active run.
func (r *RunRepositoryPostgres) InsertRunNode(ctx context.Context, tenantID string, n *d.AgentRunNode) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	deps := TextArray(n.DependsOn)
	if deps == nil {
		deps = TextArray{}
	}
	bindingsJSON := "[]"
	if len(n.InputBindings) > 0 {
		if b, bErr := json.Marshal(n.InputBindings); bErr == nil {
			bindingsJSON = string(b)
		}
	}
	checkpoint := "{}"
	if len(n.Checkpoint) > 0 {
		checkpoint = string(n.Checkpoint)
	}
	return db.Exec(`
		INSERT INTO agent_run_nodes (
			id, tenant_id, created_at, updated_at, revision, run_id, node_key,
			role, depends_on, input_bindings, required, definition_version_id, tool_version_id,
			status, phase, iteration, attempt, lease_owner, lease_until,
			fencing_token, job_epoch, next_attempt_at, checkpoint, error_code,
			started_at, finished_at
		) VALUES (
			?, ?, ?, ?, ?, ?, ?,
			?, ?, ?::jsonb, ?, ?, ?,
			?, ?, ?, ?, ?, ?,
			?, ?, ?, ?::jsonb, ?,
			?, ?
		)
	`,
		n.ID, tenantID, n.CreatedAt, n.UpdatedAt, n.Revision, n.RunID, n.NodeKey,
		string(n.Role), deps, bindingsJSON, n.Required, n.DefinitionVersionID, n.ToolVersionID,
		string(n.Status), string(n.Phase), n.Iteration, n.Attempt, n.LeaseOwner, n.LeaseUntil,
		n.FencingToken, n.JobEpoch, n.NextAttemptAt, checkpoint, n.ErrorCode,
		n.StartedAt, n.FinishedAt,
	).Error
}

func (r *RunRepositoryPostgres) FindRunIDByNode(ctx context.Context, tenantID, nodeID string) (string, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return "", err
	}
	var runID string
	q := db.Raw("SELECT run_id::text FROM agent_run_nodes WHERE tenant_id=? AND id=?", tenantID, nodeID).Scan(&runID)
	if q.Error != nil {
		return "", q.Error
	}
	if q.RowsAffected != 1 {
		return "", d.ErrNotFound()
	}
	return runID, nil

}

func (r *RunRepositoryPostgres) GetRun(ctx context.Context, tenantID, runID string) (*d.AgentRun, []d.AgentRunNode, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, err
	}

	var row runRow
	q := db.Raw(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL`, tenantID, runID).Scan(&row)
	if q.Error != nil {
		return nil, nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, nil, d.ErrNotFound()
	}

	nodes, err := r.ListNodes(ctx, tenantID, runID)
	if err != nil {
		return nil, nil, err
	}

	return row.toDomain(), nodes, nil
}

func (r *RunRepositoryPostgres) GetRunOnly(ctx context.Context, tenantID, runID string) (*d.AgentRun, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}

	var row runRow
	q := db.Raw(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL`, tenantID, runID).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrNotFound()
	}
	return row.toDomain(), nil
}

func (r *RunRepositoryPostgres) ListRunsByOwner(ctx context.Context, tenantID, ownerID, status string, query d.ListQuery) ([]d.RunSummaryView, *string, bool, error) {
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

	qb := db.Table("agent_runs").
		Where("tenant_id = ? AND owner_user_id = ? AND deleted_at IS NULL", tenantID, ownerID)

	if status != "" {
		qb = qb.Where("status = ?", status)
	}

	if query.BeforeTime != "" && query.BeforeID != "" {
		qb = qb.Where("(updated_at, id) < (?, ?)", query.BeforeTime, query.BeforeID)
	}

	var rows []runRow
	if err := qb.Order("updated_at DESC, id DESC").Limit(limit + 1).Find(&rows).Error; err != nil {
		return nil, nil, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}

	views := make([]d.RunSummaryView, 0, len(rows))
	for _, row := range rows {
		dom := row.toDomain()
		var res *d.ResourceRef
		if dom.ResourceID != nil && dom.ResourceType != nil && dom.SourceRevision != nil {
			res = &d.ResourceRef{
				ResourceID:             *dom.ResourceID,
				ResourceType:           *dom.ResourceType,
				SourceRevision:         *dom.SourceRevision,
				NovelID:                dom.NovelID,
				SourceHash:             dom.SourceHash,
				Selection:              dom.Selection,
				SelectionScopeVerified: dom.SelectionScopeVerified,
			}
		}
		views = append(views, d.RunSummaryView{
			ID:           dom.ID,
			Revision:     dom.Revision,
			CreatedAt:    dom.CreatedAt,
			UpdatedAt:    dom.UpdatedAt,
			TaskKind:     dom.TaskKind,
			Status:       dom.Status,
			ApprovalMode: dom.ApprovalMode,
			Resource:     res,
			ErrorCode:    dom.ErrorCode,
		})
	}

	var nextCursor *string
	if hasMore && len(rows) > 0 {
		last := rows[len(rows)-1]
		c := fmt.Sprintf("%s_%s", last.UpdatedAt.UTC().Format(time.RFC3339Nano), last.ID)
		nextCursor = &c
	}

	return views, nextCursor, hasMore, nil
}

func (r *RunRepositoryPostgres) LockAndCountActiveRunsByOwner(ctx context.Context, tenantID, ownerID string) (int, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return 0, err
	}
	// A fresh statement snapshot under READ COMMITTED sees the previous
	// holder's insertion after this owner-scoped lock has been acquired.
	if err := db.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, "agent:capacity:"+tenantID+":"+ownerID).Error; err != nil {
		return 0, err
	}
	var count int64
	err = db.Raw(`
		SELECT COUNT(*) FROM agent_runs
		WHERE tenant_id = ? AND owner_user_id = ?
		  AND status NOT IN ('succeeded', 'failed', 'cancelled')
		  AND deleted_at IS NULL
	`, tenantID, ownerID).Scan(&count).Error
	return int(count), err
}

// BindRunNovel attaches a newly created novel to an existing workspace run.
func (r *RunRepositoryPostgres) BindRunNovel(ctx context.Context, tenantID, runID, novelID string) error {
	exec := func(txCtx context.Context) error {
		db, err := r.db(txCtx, true)
		if err != nil {
			return err
		}
		q := db.Exec(`
			UPDATE agent_runs
			SET novel_id = ?,
			    resource_type = COALESCE(NULLIF(resource_type, ''), 'novel'),
			    resource_id = COALESCE(resource_id, ?::uuid),
			    updated_at = NOW()
			WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL AND (novel_id IS NULL OR novel_id = ?::uuid)
		`, novelID, novelID, tenantID, runID, novelID)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return d.ErrNotFound()
		}
		return nil
	}
	if uow.InTransaction(ctx) {
		return exec(ctx)
	}
	return r.manager.Within(ctx, exec)
}

func (r *RunRepositoryPostgres) UpdateRunStatus(ctx context.Context, tenantID, runID string, expectedRev int64, newStatus d.RunStatus) (*d.AgentRun, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return nil, err
	}

	var row runRow
	q := db.Raw(`
		UPDATE agent_runs
		SET status = ?, revision = revision + 1, updated_at = now()
		WHERE tenant_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL
		RETURNING *
	`, string(newStatus), tenantID, runID, expectedRev).Scan(&row)

	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrVersionConflict(map[string]any{"expected_revision": expectedRev})
	}
	return row.toDomain(), nil
}

func (r *RunRepositoryPostgres) TerminateRun(
	ctx context.Context,
	tenantID, runID string,
	expectedRev int64,
	targetStatus d.RunStatus,
	reason, errorCode string,
	retryable bool,
	receiptIDs []string,
) (*d.AgentRun, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return nil, err
	}

	receipts := TextArray(receiptIDs)
	if receipts == nil {
		receipts = TextArray{}
	}

	var row runRow
	q := db.Raw(`
		UPDATE agent_runs
		SET status = ?, finished_at = now(), revision = revision + 1,
		    error_code = NULLIF(?, ''), terminal_reason = NULLIF(?, ''),
		    retryable = ?, usage_receipt_ids = ARRAY(SELECT DISTINCT receipt_id
		      FROM unnest(usage_receipt_ids || ?::uuid[]) AS receipt_id ORDER BY receipt_id), updated_at = now()
		WHERE tenant_id = ? AND id = ? AND revision = ?
		  AND status NOT IN ('succeeded', 'failed', 'cancelled')
		  AND deleted_at IS NULL
		RETURNING *
	`, string(targetStatus), errorCode, reason, retryable, receipts, tenantID, runID, expectedRev).Scan(&row)

	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrVersionConflict(map[string]any{"expected_revision": expectedRev, "reason": "already terminal or version mismatch"})
	}
	return row.toDomain(), nil
}

func (r *RunRepositoryPostgres) AllocateNextSeq(ctx context.Context, tenantID, runID string) (int64, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return 0, err
	}
	var nextSeq int64
	q := db.Raw(`
		UPDATE agent_runs
		SET next_seq = next_seq + 1, updated_at = now()
		WHERE tenant_id = ? AND id = ?
		RETURNING next_seq - 1
	`, tenantID, runID).Scan(&nextSeq)
	if q.Error != nil {
		return 0, q.Error
	}
	if q.RowsAffected == 0 {
		return 0, d.ErrNotFound()
	}
	return nextSeq, nil
}

// --- Nodes ---

type nodeRow struct {
	ID                  string         `gorm:"column:id"`
	TenantID            string         `gorm:"column:tenant_id"`
	CreatedAt           time.Time      `gorm:"column:created_at"`
	UpdatedAt           time.Time      `gorm:"column:updated_at"`
	Revision            int64          `gorm:"column:revision"`
	RunID               string         `gorm:"column:run_id"`
	NodeKey             string         `gorm:"column:node_key"`
	Role                string         `gorm:"column:role"`
	DependsOn           TextArray      `gorm:"column:depends_on;type:text[]"`
	InputBindingsJSON   string         `gorm:"column:input_bindings"`
	Required            bool           `gorm:"column:required"`
	DefinitionVersionID sql.NullString `gorm:"column:definition_version_id"`
	ToolVersionID       sql.NullString `gorm:"column:tool_version_id"`
	Status              string         `gorm:"column:status"`
	Phase               string         `gorm:"column:phase"`
	Iteration           int            `gorm:"column:iteration"`
	Attempt             int            `gorm:"column:attempt"`
	InputTokens         int64          `gorm:"column:input_tokens"`
	OutputTokens        int64          `gorm:"column:output_tokens"`
	CostMicros          int64          `gorm:"column:cost_micros"`
	ModelUsed           string         `gorm:"column:model_used"`
	RSIRounds           int            `gorm:"column:rsi_rounds"`
	RSIScoresJSON       string         `gorm:"column:rsi_scores"`
	LeaseOwner          sql.NullString `gorm:"column:lease_owner"`
	LeaseUntil          sql.NullTime   `gorm:"column:lease_until"`
	FencingToken        int64          `gorm:"column:fencing_token"`
	JobEpoch            int64          `gorm:"column:job_epoch"`
	NextAttemptAt       time.Time      `gorm:"column:next_attempt_at"`
	Checkpoint          string         `gorm:"column:checkpoint"`
	ErrorCode           sql.NullString `gorm:"column:error_code"`
	StartedAt           sql.NullTime   `gorm:"column:started_at"`
	FinishedAt          sql.NullTime   `gorm:"column:finished_at"`
}

func (row *nodeRow) toDomain() d.AgentRunNode {
	var defVerID *string
	if row.DefinitionVersionID.Valid {
		defVerID = &row.DefinitionVersionID.String
	}
	var toolVerID *string
	if row.ToolVersionID.Valid {
		toolVerID = &row.ToolVersionID.String
	}
	var leaseOwner *string
	if row.LeaseOwner.Valid {
		leaseOwner = &row.LeaseOwner.String
	}
	var leaseUntil *time.Time
	if row.LeaseUntil.Valid {
		leaseUntil = &row.LeaseUntil.Time
	}
	var errCode *string
	if row.ErrorCode.Valid {
		errCode = &row.ErrorCode.String
	}
	var startedAt *time.Time
	if row.StartedAt.Valid {
		startedAt = &row.StartedAt.Time
	}
	var finishedAt *time.Time
	if row.FinishedAt.Valid {
		finishedAt = &row.FinishedAt.Time
	}

	checkpoint := json.RawMessage(row.Checkpoint)
	if len(checkpoint) == 0 {
		checkpoint = json.RawMessage("{}")
	}
	var bindings []d.Binding
	if strings.TrimSpace(row.InputBindingsJSON) != "" {
		_ = json.Unmarshal([]byte(row.InputBindingsJSON), &bindings)
	}
	var rsiScores json.RawMessage
	if strings.TrimSpace(row.RSIScoresJSON) != "" && strings.TrimSpace(row.RSIScoresJSON) != "[]" {
		rsiScores = json.RawMessage(strings.TrimSpace(row.RSIScoresJSON))
	}

	return d.AgentRunNode{
		ID:                  row.ID,
		TenantID:            row.TenantID,
		CreatedAt:           row.CreatedAt,
		UpdatedAt:           row.UpdatedAt,
		Revision:            row.Revision,
		RunID:               row.RunID,
		NodeKey:             row.NodeKey,
		Role:                d.NodeRole(row.Role),
		DependsOn:           []string(row.DependsOn),
		InputBindings:       bindings,
		Required:            row.Required,
		DefinitionVersionID: defVerID,
		ToolVersionID:       toolVerID,
		Status:              d.NodeStatus(row.Status),
		Phase:               d.NodePhase(row.Phase),
		Iteration:           row.Iteration,
		Attempt:             row.Attempt,
		InputTokens:         row.InputTokens,
		OutputTokens:        row.OutputTokens,
		CostMicros:          row.CostMicros,
		ModelUsed:           row.ModelUsed,
		RSIRounds:           row.RSIRounds,
		RSIScores:           rsiScores,
		LeaseOwner:          leaseOwner,
		LeaseUntil:          leaseUntil,
		FencingToken:        row.FencingToken,
		JobEpoch:            row.JobEpoch,
		NextAttemptAt:       row.NextAttemptAt,
		Checkpoint:          checkpoint,
		ErrorCode:           errCode,
		StartedAt:           startedAt,
		FinishedAt:          finishedAt,
	}
}

func (r *RunRepositoryPostgres) GetNode(ctx context.Context, tenantID, runID, nodeKey string) (*d.AgentRunNode, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row nodeRow
	q := db.Raw(`SELECT * FROM agent_run_nodes WHERE tenant_id = ? AND run_id = ? AND node_key = ?`, tenantID, runID, nodeKey).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrNotFound()
	}
	res := row.toDomain()
	return &res, nil
}

func (r *RunRepositoryPostgres) GetNodeByID(ctx context.Context, tenantID, runID, nodeID string) (*d.AgentRunNode, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row nodeRow
	q := db.Raw(`SELECT * FROM agent_run_nodes WHERE tenant_id = ? AND run_id = ? AND id = ?`, tenantID, runID, nodeID).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrNotFound()
	}
	res := row.toDomain()
	return &res, nil
}

func (r *RunRepositoryPostgres) ListNodes(ctx context.Context, tenantID, runID string) ([]d.AgentRunNode, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var rows []nodeRow
	if err := db.Raw(`SELECT * FROM agent_run_nodes WHERE tenant_id = ? AND run_id = ? ORDER BY id ASC`, tenantID, runID).Scan(&rows).Error; err != nil {
		return nil, err
	}
	nodes := make([]d.AgentRunNode, 0, len(rows))
	for _, row := range rows {
		nodes = append(nodes, row.toDomain())
	}
	return nodes, nil
}

func (r *RunRepositoryPostgres) ListReadyNodes(ctx context.Context, tenantID, runID string, limit int) ([]d.AgentRunNode, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var rows []nodeRow
	q := db.Raw(`
		SELECT * FROM agent_run_nodes
		WHERE tenant_id = ? AND run_id = ? AND status = 'ready'
		ORDER BY id ASC
		LIMIT ?
	`, tenantID, runID, limit).Scan(&rows)
	if q.Error != nil {
		return nil, q.Error
	}
	nodes := make([]d.AgentRunNode, 0, len(rows))
	for _, row := range rows {
		nodes = append(nodes, row.toDomain())
	}
	return nodes, nil
}

func (r *RunRepositoryPostgres) ClaimNodeAttempt(
	ctx context.Context,
	tenantID, nodeID string,
	expectedRev int64,
	workerID string,
	leaseUntil time.Time,
	jobEpoch int64,
) (*d.AgentRunNode, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return nil, err
	}

	var row nodeRow
	q := db.Raw(`
		UPDATE agent_run_nodes
		SET status = 'running',
		    attempt = CASE WHEN status='ready' AND attempt>0 THEN attempt ELSE attempt+1 END,
		    fencing_token = fencing_token + 1,
		    job_epoch = ?,
		    lease_owner = ?,
		    lease_until = ?,
		    revision = revision + 1,
		    started_at = COALESCE(started_at, now()),
		    updated_at = now()
		WHERE tenant_id = ? AND id = ? AND revision = ? AND status IN ('ready', 'retry_wait')
  AND EXISTS (SELECT 1 FROM agent_runs ar JOIN platform_jobs j ON j.id=ar.platform_job_id AND j.tenant_id=ar.tenant_id
    WHERE ar.tenant_id=agent_run_nodes.tenant_id AND ar.id=agent_run_nodes.run_id AND ar.status='running'
      AND j.state='leased' AND j.lease_owner=? AND j.lease_epoch=? AND j.lease_until>clock_timestamp())
		RETURNING *
	`, jobEpoch, workerID, leaseUntil, tenantID, nodeID, expectedRev, workerID, jobEpoch).Scan(&row)

	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrVersionConflict(map[string]any{"expected_revision": expectedRev, "reason": "node lease lost or conflict"})
	}
	res := row.toDomain()
	return &res, nil
}

func (r *RunRepositoryPostgres) HeartbeatNodes(ctx context.Context, tenantID string, nodeIDs []string, workerID string, leaseUntil time.Time) error {
	if len(nodeIDs) == 0 {
		return nil
	}
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	return db.Exec(`
		UPDATE agent_run_nodes
		SET lease_until = ?, updated_at = now()
		WHERE tenant_id = ? AND id IN ? AND lease_owner = ? AND status = 'running'
	`, leaseUntil, tenantID, nodeIDs, workerID).Error
}

func (r *RunRepositoryPostgres) SaveNodeCheckpoint(
	ctx context.Context,
	tenantID, nodeID string,
	expectedRev int64,
	jobEpoch, fence int64,
	phase d.NodePhase,
	iteration int,
	status d.NodeStatus,
	checkpoint json.RawMessage,
	errorCode *string,
) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	q := db.Exec(`
		UPDATE agent_run_nodes
		SET phase = ?, iteration = ?, status = ?, checkpoint = ?::jsonb,
		    error_code = ?, revision = revision + 1, updated_at = now()
		WHERE tenant_id = ? AND id = ? AND revision = ? AND job_epoch = ? AND fencing_token = ?
  AND status='running' AND lease_until>clock_timestamp()
  AND EXISTS (SELECT 1 FROM agent_runs ar JOIN platform_jobs j ON j.id=ar.platform_job_id AND j.tenant_id=ar.tenant_id
    WHERE ar.tenant_id=agent_run_nodes.tenant_id AND ar.id=agent_run_nodes.run_id AND ar.status='running'
      AND j.state='leased' AND j.lease_epoch=agent_run_nodes.job_epoch AND j.lease_owner=agent_run_nodes.lease_owner AND j.lease_until>clock_timestamp())
	`, string(phase), iteration, string(status), string(checkpoint), errorCode, tenantID, nodeID, expectedRev, jobEpoch, fence)

	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"node_id": nodeID, "reason": "fence or epoch mismatch"})
	}
	return nil
}

func (r *RunRepositoryPostgres) FinishNode(
	ctx context.Context,
	tenantID, nodeID string,
	expectedRev int64,
	jobEpoch, fence int64,
	status d.NodeStatus,
	errorCode *string,
) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	q := db.Exec(`
		UPDATE agent_run_nodes
		SET status = ?, finished_at = now(), error_code = ?, revision = revision + 1, updated_at = now()
		WHERE tenant_id = ? AND id = ? AND revision = ? AND job_epoch = ? AND fencing_token = ?
  AND status='running' AND lease_until>clock_timestamp()
  AND EXISTS (SELECT 1 FROM agent_runs ar JOIN platform_jobs j ON j.id=ar.platform_job_id AND j.tenant_id=ar.tenant_id
    WHERE ar.tenant_id=agent_run_nodes.tenant_id AND ar.id=agent_run_nodes.run_id AND ar.status='running'
      AND j.state='leased' AND j.lease_epoch=agent_run_nodes.job_epoch AND j.lease_owner=agent_run_nodes.lease_owner AND j.lease_until>clock_timestamp())
	`, string(status), errorCode, tenantID, nodeID, expectedRev, jobEpoch, fence)

	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"node_id": nodeID, "reason": "fence or epoch mismatch"})
	}
	return nil
}

func (r *RunRepositoryPostgres) UpdateNodeStatus(ctx context.Context, tenantID, nodeID string, expectedRev int64, status d.NodeStatus) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	q := db.Exec(`
		UPDATE agent_run_nodes
		SET status = ?, revision = revision + 1, updated_at = now(),
		    finished_at=CASE WHEN ? IN ('cancelled','skipped','failed') THEN clock_timestamp() ELSE finished_at END
		WHERE tenant_id = ? AND id = ? AND revision = ?
	`, string(status), string(status), tenantID, nodeID, expectedRev)

	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"node_id": nodeID})
	}
	return nil
}

// --- Executions ---

type executionRow struct {
	ID              string         `gorm:"column:id"`
	TenantID        string         `gorm:"column:tenant_id"`
	CreatedAt       time.Time      `gorm:"column:created_at"`
	UpdatedAt       time.Time      `gorm:"column:updated_at"`
	Revision        int64          `gorm:"column:revision"`
	RunID           string         `gorm:"column:run_id"`
	NodeID          string         `gorm:"column:node_id"`
	ToolVersionID   string         `gorm:"column:tool_version_id"`
	ExecutionKey    string         `gorm:"column:execution_key"`
	Iteration       int            `gorm:"column:iteration"`
	CallIndex       int            `gorm:"column:call_index"`
	ArgumentsHash   string         `gorm:"column:arguments_hash"`
	FrozenArguments string         `gorm:"column:frozen_arguments"`
	Status          string         `gorm:"column:status"`
	FencingToken    int64          `gorm:"column:fencing_token"`
	JobEpoch        int64          `gorm:"column:job_epoch"`
	ResultFileID    sql.NullString `gorm:"column:result_file_id"`
	ResultHash      sql.NullString `gorm:"column:result_hash"`
	UpstreamReceipt sql.NullString `gorm:"column:upstream_receipt"`
	ErrorCode       sql.NullString `gorm:"column:error_code"`
	DispatchedAt    sql.NullTime   `gorm:"column:dispatched_at"`
	FinishedAt      sql.NullTime   `gorm:"column:finished_at"`
}

func (row *executionRow) toDomain() *d.AgentExecution {
	var resFileID *string
	if row.ResultFileID.Valid {
		resFileID = &row.ResultFileID.String
	}
	var resHash *string
	if row.ResultHash.Valid {
		resHash = &row.ResultHash.String
	}
	var receipt *string
	if row.UpstreamReceipt.Valid {
		receipt = &row.UpstreamReceipt.String
	}
	var errCode *string
	if row.ErrorCode.Valid {
		errCode = &row.ErrorCode.String
	}
	var dispatchedAt *time.Time
	if row.DispatchedAt.Valid {
		dispatchedAt = &row.DispatchedAt.Time
	}
	var finishedAt *time.Time
	if row.FinishedAt.Valid {
		finishedAt = &row.FinishedAt.Time
	}

	return &d.AgentExecution{
		ID:              row.ID,
		TenantID:        row.TenantID,
		CreatedAt:       row.CreatedAt,
		UpdatedAt:       row.UpdatedAt,
		Revision:        row.Revision,
		RunID:           row.RunID,
		NodeID:          row.NodeID,
		ToolVersionID:   row.ToolVersionID,
		ExecutionKey:    row.ExecutionKey,
		Iteration:       row.Iteration,
		CallIndex:       row.CallIndex,
		ArgumentsHash:   row.ArgumentsHash,
		FrozenArguments: json.RawMessage(row.FrozenArguments),
		Status:          d.ExecutionStatus(row.Status),
		FencingToken:    row.FencingToken,
		JobEpoch:        row.JobEpoch,
		ResultFileID:    resFileID,
		ResultHash:      resHash,
		UpstreamReceipt: receipt,
		ErrorCode:       errCode,
		DispatchedAt:    dispatchedAt,
		FinishedAt:      finishedAt,
	}
}

func (r *RunRepositoryPostgres) CreateExecution(ctx context.Context, tenantID string, exec *d.AgentExecution) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	return db.Exec(`
		INSERT INTO agent_executions (
			id, tenant_id, created_at, updated_at, revision, run_id, node_id, tool_version_id,
			execution_key, iteration, call_index, arguments_hash, frozen_arguments,
			status, fencing_token, job_epoch
		) VALUES (
			?, ?, ?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?::jsonb,
			?, ?, ?
		)
	`,
		exec.ID, tenantID, exec.CreatedAt, exec.UpdatedAt, exec.Revision, exec.RunID, exec.NodeID, exec.ToolVersionID,
		exec.ExecutionKey, exec.Iteration, exec.CallIndex, exec.ArgumentsHash, string(exec.FrozenArguments),
		string(exec.Status), exec.FencingToken, exec.JobEpoch,
	).Error
}

func (r *RunRepositoryPostgres) GetExecutionByKey(ctx context.Context, tenantID, executionKey string) (*d.AgentExecution, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row executionRow
	q := db.Raw(`SELECT * FROM agent_executions WHERE tenant_id = ? AND execution_key = ?`, tenantID, executionKey).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrNotFound()
	}
	return row.toDomain(), nil
}

func (r *RunRepositoryPostgres) GetExecutionByID(ctx context.Context, tenantID, executionID string) (*d.AgentExecution, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row executionRow
	q := db.Raw(`SELECT * FROM agent_executions WHERE tenant_id = ? AND id = ?`, tenantID, executionID).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrNotFound()
	}
	return row.toDomain(), nil
}

// DispatchExecution consumes a prepared intent once under the current node
// lease. A resumed approval has a new job epoch and fencing token.
func (r *RunRepositoryPostgres) DispatchExecution(ctx context.Context, tenantID, execID string, epoch, fence int64) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	q := db.Exec(`
	 UPDATE agent_executions e SET status='dispatching', dispatched_at=clock_timestamp(),
	     revision=e.revision+1,updated_at=clock_timestamp(),job_epoch=?,fencing_token=?
	 FROM agent_run_nodes n JOIN agent_runs r ON r.tenant_id=n.tenant_id AND r.id=n.run_id
	 JOIN platform_jobs j ON j.tenant_id=r.tenant_id AND j.id=r.platform_job_id
	 WHERE e.tenant_id=? AND e.id=? AND e.status='prepared'
	   AND e.node_id=n.id AND e.tenant_id=n.tenant_id AND n.run_id=e.run_id
	   AND n.status='running' AND n.fencing_token=? AND n.job_epoch=? AND n.lease_until>clock_timestamp()
	   AND r.status='running' AND r.deadline_at>clock_timestamp()
	   AND j.state='leased' AND j.lease_epoch=n.job_epoch AND j.lease_owner=n.lease_owner AND j.lease_until>clock_timestamp()
	   AND NOT EXISTS(SELECT 1 FROM agent_approvals a WHERE a.tenant_id=e.tenant_id AND a.execution_id=e.id AND a.status<>'consumed')
	`, epoch, fence, tenantID, execID, fence, epoch)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return d.ErrVersionConflict(nil)
	}
	return nil
}

func (r *RunRepositoryPostgres) UpdateExecution(
	ctx context.Context,
	tenantID, execID string,
	status d.ExecutionStatus,
	resultFileID *string,
	resultHash *string,
	receipt *string,
	errCode *string,
) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	q := db.Exec(`
		UPDATE agent_executions
		SET status = ?, result_file_id = ?, result_hash = ?, upstream_receipt = ?,
		    error_code = ?, finished_at = now(), updated_at = now(), revision = revision + 1
		WHERE tenant_id = ? AND id = ? AND status='dispatching'
	`, string(status), resultFileID, resultHash, receipt, errCode, tenantID, execID)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return d.ErrVersionConflict(nil)
	}
	return nil
}

func (r *RunRepositoryPostgres) AddNodeUsage(ctx context.Context, tenantID, nodeID string, inputTokens, outputTokens, costMicros int64, modelUsed string) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	return db.Exec(`
		UPDATE agent_run_nodes
		SET input_tokens = input_tokens + ?,
		    output_tokens = output_tokens + ?,
		    cost_micros = cost_micros + ?,
		    model_used = COALESCE(NULLIF(?, ''), model_used),
		    updated_at = now()
		WHERE tenant_id = ? AND id = ?
	`, inputTokens, outputTokens, costMicros, strings.TrimSpace(modelUsed), tenantID, nodeID).Error
}

func (r *RunRepositoryPostgres) UpdateRunContextAssembly(ctx context.Context, tenantID, runID, nodeID string, assembly json.RawMessage) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	raw := "{}"
	if len(assembly) > 0 {
		raw = string(assembly)
	}
	// Append each node once using a single row update. Concurrent nodes see
	// the preceding writer's committed totals after taking the Run lock.
	return db.Exec(`
		UPDATE agent_runs r SET context_assembly = jsonb_build_object(
			'node_ids',COALESCE(r.context_assembly->'node_ids','[]'::jsonb) || to_jsonb(n.id::text),
			'budget_chars',COALESCE((r.context_assembly->>'budget_chars')::bigint,0)+COALESCE((a.summary->>'budget_chars')::bigint,0),
			'total_chars',COALESCE((r.context_assembly->>'total_chars')::bigint,0)+COALESCE((a.summary->>'total_chars')::bigint,0),
			'budget_tokens',COALESCE((r.context_assembly->>'budget_tokens')::bigint,0)+COALESCE((a.summary->>'budget_tokens')::bigint,0),
			'estimated_tokens',COALESCE((r.context_assembly->>'estimated_tokens')::bigint,0)+COALESCE((a.summary->>'estimated_tokens')::bigint,0),
			'layers',COALESCE(r.context_assembly->'layers','[]'::jsonb) || COALESCE((
			 SELECT jsonb_agg(layer || jsonb_build_object('name',n.node_key || '/' || (layer->>'name')))
			 FROM jsonb_array_elements(NULLIF(a.summary->'layers','null'::jsonb)) layer
			),'[]'::jsonb)
		), updated_at=now()
		FROM agent_run_nodes n, (SELECT ?::jsonb AS summary) a
		WHERE r.tenant_id=? AND r.id=? AND n.id=? AND n.run_id=r.id AND n.tenant_id=r.tenant_id
		  AND NOT COALESCE(jsonb_exists(r.context_assembly->'node_ids',n.id::text),false)
	`, raw, tenantID, runID, nodeID).Error
}

func (r *RunRepositoryPostgres) UpdateNodeRSI(ctx context.Context, tenantID, nodeID string, rounds int, scores json.RawMessage) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	raw := "[]"
	if len(scores) > 0 {
		raw = string(scores)
	}
	return db.Exec(`
		UPDATE agent_run_nodes
		SET rsi_rounds = ?,
		    rsi_scores = ?::jsonb,
		    updated_at = now()
		WHERE tenant_id = ? AND id = ?
	`, rounds, raw, tenantID, nodeID).Error
}

var (
	_ d.RunRepository          = (*RunRepositoryPostgres)(nil)
	_ d.RunTelemetryRepository = (*RunRepositoryPostgres)(nil)
)

func (r *RunRepositoryPostgres) ArtifactIDs(ctx context.Context, tenantID, runID string) ([]string, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	err = db.Table("agent_artifacts").Where("tenant_id=? AND run_id=?", tenantID, runID).Order("created_at,id").Pluck("id", &ids).Error
	return ids, err
}
