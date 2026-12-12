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
func (r *RunRepositoryPostgres) GetAuditRunDetail(ctx context.Context, tenantID, id string) (*d.AuditRunDetailRecord, error) {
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
	_ = db.Table("agent_runs").Select("context_assembly").Where("tenant_id = ? AND id = ? AND deleted_at IS NULL", tenantID, id).Take(&assemblyRow).Error

	var nodeRows []auditNodeRow
	if err := db.Table("agent_run_nodes").
		Select("id, node_key, role, NULLIF(checkpoint->>'parent_node_id', '') AS parent_node_id, status, phase, NULLIF(COALESCE(checkpoint->>'user_model', model_used, ''), '') AS model_id, COALESCE(model_used, '') AS model_used, input_tokens, output_tokens, cost_micros, rsi_rounds, rsi_scores, iteration, attempt, error_code, started_at, finished_at").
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
		Where("tenant_id = ? AND run_id = ?", tenantID, id).
		Order("seq ASC").
		Limit(200).
		Scan(&eventRows).Error; err != nil {
		return nil, err
	}
	events := make([]d.AuditRunEventSummary, 0, len(eventRows))
	for _, er := range eventRows {
		ev := d.AuditRunEventSummary{
			Seq:        er.Seq,
			EventName:  er.EventName,
			OccurredAt: er.CreatedAt,
		}
		var raw map[string]any
		if len(er.Payload) > 0 && json.Unmarshal(er.Payload, &raw) == nil && raw != nil {
			if tk, ok := raw["tool_key"].(string); ok {
				ev.ToolKey = tk
			}
			if b, ok := raw["success"].(bool); ok {
				ev.Success = &b
			}
			if dm, ok := raw["duration_ms"].(float64); ok {
				v := int64(dm)
				ev.DurationMS = &v
			}
			if rt, ok := raw["resource_type"].(string); ok {
				ev.ResourceType = rt
			}
			if act, ok := raw["action"].(string); ok {
				ev.Action = act
			}
			if mu, ok := raw["model_used"].(string); ok {
				ev.ModelUsed = mu
			}
			if it, ok := raw["input_tokens"].(float64); ok {
				v := int64(it)
				ev.InputTokens = &v
			}
			if ot, ok := raw["output_tokens"].(float64); ok {
				v := int64(ot)
				ev.OutputTokens = &v
			}
			if cm, ok := raw["cost_micros"].(float64); ok {
				v := int64(cm)
				ev.CostMicros = &v
			}
			if rr, ok := raw["round"].(float64); ok {
				v := int(rr)
				ev.RSIRound = &v
			}
			if rs, ok := raw["score"].(float64); ok {
				v := int(rs)
				ev.RSIScore = &v
			}
			if ec, ok := raw["error_code"].(string); ok {
				ev.ErrorCode = ec
			}
		}
		events = append(events, ev)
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
	}, nil
}

var _ d.AuditRunDetailRepository = (*RunRepositoryPostgres)(nil)
