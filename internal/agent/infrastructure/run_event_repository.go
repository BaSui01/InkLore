package infrastructure

import (
	"context"
	"encoding/json"
	"time"

	d "InkLore/internal/agent/domain"
)

// --- Events ---

type eventRow struct {
	ID        string    `gorm:"column:id"`
	TenantID  string    `gorm:"column:tenant_id"`
	CreatedAt time.Time `gorm:"column:created_at"`
	UpdatedAt time.Time `gorm:"column:updated_at"`
	RunID     string    `gorm:"column:run_id"`
	Seq       int64     `gorm:"column:seq"`
	EventName string    `gorm:"column:event_name"`
	Payload   string    `gorm:"column:payload"`
	ExpiresAt time.Time `gorm:"column:expires_at"`
}

func (r *RunRepositoryPostgres) AppendEvent(ctx context.Context, tenantID string, event *d.AgentRunEvent) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	return db.Exec(`
		INSERT INTO agent_run_events (
			id, tenant_id, created_at, updated_at, run_id, seq, event_name, payload, expires_at
		) VALUES (
			?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?
		)
	`,
		event.ID, tenantID, event.CreatedAt, event.UpdatedAt, event.RunID, event.Seq, event.EventName, string(event.Payload), event.ExpiresAt,
	).Error
}

func (r *RunRepositoryPostgres) AppendEvents(ctx context.Context, tenantID string, events []*d.AgentRunEvent) error {
	for _, ev := range events {
		if err := r.AppendEvent(ctx, tenantID, ev); err != nil {
			return err
		}
	}
	return nil
}

func (r *RunRepositoryPostgres) GetEventsAfter(ctx context.Context, tenantID, runID string, afterSeq int64, limit int) ([]d.AgentRunEvent, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 100
	}

	var rows []eventRow
	q := db.Raw(`
		SELECT * FROM agent_run_events
		WHERE tenant_id = ? AND run_id = ? AND seq > ?
		ORDER BY seq ASC
		LIMIT ?
	`, tenantID, runID, afterSeq, limit).Scan(&rows)
	if q.Error != nil {
		return nil, q.Error
	}

	events := make([]d.AgentRunEvent, 0, len(rows))
	for _, row := range rows {
		events = append(events, d.AgentRunEvent{
			ID:        row.ID,
			TenantID:  row.TenantID,
			CreatedAt: row.CreatedAt,
			UpdatedAt: row.UpdatedAt,
			RunID:     row.RunID,
			Seq:       row.Seq,
			EventName: row.EventName,
			Payload:   json.RawMessage(row.Payload),
			ExpiresAt: row.ExpiresAt,
		})
	}
	return events, nil
}

func (r *RunRepositoryPostgres) CheckEventCursorExpired(ctx context.Context, tenantID, runID string, cursorSeq int64) (bool, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return false, err
	}

	var runRow runRow
	q := db.Raw(`SELECT retained_from_seq FROM agent_runs WHERE tenant_id = ? AND id = ?`, tenantID, runID).Scan(&runRow)
	if q.Error != nil {
		return false, q.Error
	}
	if q.RowsAffected == 0 {
		return false, d.ErrNotFound()
	}

	if cursorSeq < runRow.RetainedFromSeq {
		return true, nil
	}

	// Check if the event itself has expired (now() > expires_at)
	var expired bool
	err = db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM agent_run_events
			WHERE tenant_id = ? AND run_id = ? AND seq = ? AND expires_at <= now()
		)
	`, tenantID, runID, cursorSeq).Scan(&expired).Error
	if err != nil {
		return false, err
	}
	return expired, nil
}
