package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"

	"gorm.io/gorm"
)

type auditRunRow struct {
	ID              string
	Revision        int64
	CreatedAt       time.Time
	UpdatedAt       time.Time
	Kind            string
	TaskKind        string
	Status          d.RunStatus
	NodeCount       int
	DurationMS      int64
	ErrorCode       *string
	UsageReceiptIDs TextArray `gorm:"column:usage_receipt_ids;type:text[]"`
}

func (row auditRunRow) record() d.AuditRunRecord {
	return d.AuditRunRecord{View: d.AuditRunView{
		ID: row.ID, Revision: row.Revision, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		Kind: row.Kind, TaskKind: row.TaskKind, Status: row.Status, NodeCount: row.NodeCount,
		DurationMS: row.DurationMS, ErrorCode: row.ErrorCode,
	}, ReceiptIDs: []string(row.UsageReceiptIDs)}
}

// Select only diagnostic metadata, including for the detail endpoint. Do not
// load a full run and rely on later JSON omission for the privacy boundary.
func auditRunQuery(db *gorm.DB, tenantID string) *gorm.DB {
	return db.Table("agent_runs AS r").Select(`r.id, r.revision, r.created_at, r.updated_at, r.kind, r.task_kind, r.status, r.error_code, r.usage_receipt_ids,
		(SELECT count(*) FROM agent_run_nodes AS n WHERE n.tenant_id = r.tenant_id AND n.run_id = r.id) AS node_count,
		CASE WHEN r.started_at IS NULL THEN 0 ELSE LEAST(2147483647, GREATEST(0, floor(EXTRACT(EPOCH FROM (COALESCE(r.finished_at, CURRENT_TIMESTAMP) - r.started_at)) * 1000))) END::bigint AS duration_ms`).
		Where("r.tenant_id = ? AND r.deleted_at IS NULL", tenantID)
}

func (r *RunRepositoryPostgres) ListAuditRuns(ctx context.Context, tenantID string, query d.ListQuery) ([]d.AuditRunRecord, bool, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, false, err
	}
	limit := query.Limit
	if limit < 1 || limit > 100 {
		return nil, false, d.ErrValidationFailed(nil)
	}
	q := auditRunQuery(db, tenantID)
	if s := strings.TrimSpace(query.Status); s != "" && s != "all" {
		q = q.Where("r.status = ?", s)
	}
	if tk := strings.TrimSpace(query.TaskKind); tk != "" && tk != "all" {
		q = q.Where("r.task_kind = ?", tk)
	}
	if kw := strings.TrimSpace(query.Keyword); kw != "" {
		pat := "%" + kw + "%"
		q = q.Where("(r.id::text ILIKE ? OR r.task_kind ILIKE ? OR COALESCE(r.error_code, '') ILIKE ?)", pat, pat, pat)
	}
	if st := strings.TrimSpace(query.StartTime); st != "" {
		if parsed, parseErr := time.Parse(time.RFC3339, st); parseErr == nil {
			q = q.Where("r.updated_at >= ?", parsed.UTC())
		} else if parsed, parseErr := time.Parse("2006-01-02", st); parseErr == nil {
			q = q.Where("r.updated_at >= ?", parsed.UTC())
		}
	}
	if et := strings.TrimSpace(query.EndTime); et != "" {
		if parsed, parseErr := time.Parse(time.RFC3339, et); parseErr == nil {
			q = q.Where("r.updated_at <= ?", parsed.UTC())
		} else if parsed, parseErr := time.Parse("2006-01-02", et); parseErr == nil {
			q = q.Where("r.updated_at < ?", parsed.UTC().Add(24*time.Hour))
		}
	}
	if query.BeforeTime != "" && query.BeforeID != "" {
		q = q.Where("(r.updated_at, r.id) < (?, ?)", query.BeforeTime, query.BeforeID)
	}
	var rows []auditRunRow
	if err := q.Order("r.updated_at DESC, r.id DESC").Limit(limit + 1).Scan(&rows).Error; err != nil {
		return nil, false, err
	}
	more := len(rows) > limit
	if more {
		rows = rows[:limit]
	}
	records := make([]d.AuditRunRecord, 0, len(rows))
	for _, row := range rows {
		records = append(records, row.record())
	}
	return records, more, nil
}

func (r *RunRepositoryPostgres) GetAuditRun(ctx context.Context, tenantID, id string) (*d.AuditRunRecord, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row auditRunRow
	err = auditRunQuery(db, tenantID).Where("r.id = ?", id).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, d.ErrNotFound()
	}
	if err != nil {
		return nil, err
	}
	record := row.record()
	return &record, nil
}

type auditNodeRow struct {
	ID           string
	NodeKey      string
	Role         string
	ParentNodeID *string
	Status       d.RunStatus
	Phase        d.NodePhase
	ModelID      *string
	ModelUsed    string
	InputTokens  int64
	OutputTokens int64
	CostMicros   int64
	RSIRounds    int
	RSIScores    []byte
	Iteration    int
	Attempt      int
	ErrorCode    *string
	StartedAt    *time.Time
	FinishedAt   *time.Time
}

type auditEventRow struct {
	Seq       int64
	EventName string
	CreatedAt time.Time
	Payload   []byte
}

// GetAuditRunDetail loads a strictly allowlisted, redacted drill-down trace for Admin audit.
func (r *RunRepositoryPostgres) GetAuditRunDetail(ctx context.Context, tenantID, id string, query d.AuditEventQuery) (*d.AuditRunDetailRecord, error) {
	rec, err := r.GetAuditRun(ctx, tenantID, id)
	if err != nil {
		return nil, err
	}
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}

	var assemblyRow struct {
		ContextAssembly []byte
	}
	if err := db.Table("agent_runs").Select("context_assembly - 'novel_id' - 'chapter_id' AS context_assembly").Where("tenant_id = ? AND id = ? AND deleted_at IS NULL", tenantID, id).Take(&assemblyRow).Error; err != nil {
		return nil, err
	}

	var nodeRows []auditNodeRow
	if err := db.Table("agent_run_nodes").
		Select("id, node_key, role, NULLIF(checkpoint->>'parent_node_id', '') AS parent_node_id, status, phase, NULLIF(COALESCE(checkpoint->>'user_model', model_used, ''), '') AS model_id, COALESCE(model_used, '') AS model_used, input_tokens, output_tokens, cost_micros, rsi_rounds, (SELECT jsonb_agg(jsonb_build_object('round',s->'round','score',s->'score','passed',s->'passed','refined',s->'refined')) FROM jsonb_array_elements(rsi_scores) AS s) AS rsi_scores, iteration, attempt, error_code, started_at, finished_at").
		Where("tenant_id = ? AND run_id = ?", tenantID, id).
		Order("created_at ASC, id ASC").
		Scan(&nodeRows).Error; err != nil {
		return nil, err
	}
	nodes := make([]d.AuditRunNodeSummary, 0, len(nodeRows))
	for _, nr := range nodeRows {
		scores := json.RawMessage(nr.RSIScores)
		if len(scores) == 0 {
			scores = json.RawMessage(`[]`)
		}
		nodes = append(nodes, d.AuditRunNodeSummary{
			ID:           nr.ID,
			NodeKey:      nr.NodeKey,
			Role:         nr.Role,
			ParentNodeID: nr.ParentNodeID,
			Status:       nr.Status,
			Phase:        nr.Phase,
			ModelID:      nr.ModelID,
			ModelUsed:    nr.ModelUsed,
			InputTokens:  nr.InputTokens,
			OutputTokens: nr.OutputTokens,
			CostMicros:   nr.CostMicros,
			RSIRounds:    nr.RSIRounds,
			RSIScores:    scores,
			Iteration:    nr.Iteration,
			Attempt:      nr.Attempt,
			ErrorCode:    nr.ErrorCode,
			StartedAt:    nr.StartedAt,
			FinishedAt:   nr.FinishedAt,
		})
	}

	var eventRows []auditEventRow
	if err := db.Table("agent_run_events").
		Select("seq, event_name, created_at, payload").
		Where("tenant_id = ? AND run_id = ? AND seq > ?", tenantID, id, query.AfterSeq).
		Order("seq ASC").
		Limit(query.Limit + 1).
		Scan(&eventRows).Error; err != nil {
		return nil, err
	}
	more := len(eventRows) > query.Limit
	if more {
		eventRows = eventRows[:query.Limit]
	}
	events := make([]d.AuditRunEventSummary, 0, len(eventRows))
	for _, er := range eventRows {
		ev := d.AuditRunEventSummary{
			Seq:        er.Seq,
			EventName:  er.EventName,
			OccurredAt: er.CreatedAt,
		}
		// Decode only operational fields. Model/tool text, raw arguments,
		// clarification answers and approval reasons never enter admin responses.
		var meta struct {
			NodeID       string   `json:"node_id"`
			ToolKey      string   `json:"tool_key"`
			ApprovalID   string   `json:"approval_id"`
			DecidedBy    string   `json:"decided_by"`
			Status       string   `json:"status"`
			Verdict      string   `json:"verdict"`
			Confidence   *float64 `json:"confidence"`
			Success      *bool    `json:"success"`
			DurationMS   *int64   `json:"duration_ms"`
			ResourceType string   `json:"resource_type"`
			Action       string   `json:"action"`
			ModelUsed    string   `json:"model_used"`
			InputTokens  *int64   `json:"input_tokens"`
			OutputTokens *int64   `json:"output_tokens"`
			CostMicros   *int64   `json:"cost_micros"`
			Round        *int     `json:"round"`
			Score        *int     `json:"score"`
			ErrorCode    string   `json:"error_code"`
		}
		if err := json.Unmarshal(er.Payload, &meta); err != nil {
			return nil, err
		}
		ev.NodeID, ev.ToolKey, ev.Success, ev.DurationMS = meta.NodeID, meta.ToolKey, meta.Success, meta.DurationMS
		ev.ResourceType, ev.Action, ev.ModelUsed = meta.ResourceType, meta.Action, meta.ModelUsed
		ev.InputTokens, ev.OutputTokens, ev.CostMicros = meta.InputTokens, meta.OutputTokens, meta.CostMicros
		ev.RSIRound, ev.RSIScore, ev.ErrorCode = meta.Round, meta.Score, meta.ErrorCode
		switch er.EventName {
		case "approval.decided":
			ev.ApprovalID, ev.DecidedBy, ev.Decision = meta.ApprovalID, meta.DecidedBy, meta.Status
		case "tool.guard_decided":
			ev.Decision, ev.Confidence = meta.Verdict, meta.Confidence
		}
		events = append(events, ev)
	}

	artifacts := []d.AuditArtifact{}
	if err := db.Raw(`
		SELECT a.id,a.node_id,a.content_hash,a.quality_status,a.quality_hash,
			(SELECT count(DISTINCT (s.source_domain,s.source_type,s.source_id,s.source_revision,s.chunk_index))
			 FROM agent_context_sources s WHERE s.tenant_id=a.tenant_id AND s.run_id=a.run_id AND s.node_id=a.node_id AND s.disposition<>'dropped') AS source_count
		FROM agent_artifacts a WHERE a.tenant_id=? AND a.run_id=? ORDER BY a.created_at,a.id`, tenantID, id).Scan(&artifacts).Error; err != nil {
		return nil, err
	}
	executions := []d.AuditExecution{}
	if err := db.Raw(`
		SELECT e.id,e.node_id,t.tool_key,e.tool_version_id,e.iteration,e.call_index,
		       e.arguments_hash,e.result_hash,e.status,a.id AS approval_id,a.decided_by,a.decided_at,a.status AS decision
		FROM agent_executions e
		JOIN agent_tool_versions v ON v.tenant_id=e.tenant_id AND v.id=e.tool_version_id
		JOIN agent_tools t ON t.tenant_id=v.tenant_id AND t.id=v.tool_id
		LEFT JOIN agent_approvals a ON a.tenant_id=e.tenant_id AND a.run_id=e.run_id AND a.execution_id=e.id
		WHERE e.tenant_id=? AND e.run_id=? ORDER BY e.created_at,e.id`, tenantID, id).Scan(&executions).Error; err != nil {
		return nil, err
	}

	asm := json.RawMessage(assemblyRow.ContextAssembly)
	if len(asm) == 0 {
		asm = json.RawMessage(`{}`)
	}

	return &d.AuditRunDetailRecord{
		Run:             *rec,
		ContextAssembly: asm,
		Nodes:           nodes,
		Events:          events,
		Artifacts:       artifacts, Executions: executions, HasMore: more,
	}, nil
}

var _ d.AuditRunDetailRepository = (*RunRepositoryPostgres)(nil)
