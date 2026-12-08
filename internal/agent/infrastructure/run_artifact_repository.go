package infrastructure

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	d "InkLore/internal/agent/domain"
)

// --- Artifacts ---

type artifactRow struct {
	ID               string         `gorm:"column:id"`
	TenantID         string         `gorm:"column:tenant_id"`
	CreatedAt        time.Time      `gorm:"column:created_at"`
	UpdatedAt        time.Time      `gorm:"column:updated_at"`
	RunID            string         `gorm:"column:run_id"`
	NodeID           string         `gorm:"column:node_id"`
	Kind             string         `gorm:"column:kind"`
	TargetResourceID sql.NullString `gorm:"column:target_resource_id"`
	SourceRevision   int64          `gorm:"column:source_revision"`
	ContentHash      string         `gorm:"column:content_hash"`
	TextContent      sql.NullString `gorm:"column:text_content"`
	FileID           sql.NullString `gorm:"column:file_id"`
	IsPartial        bool           `gorm:"column:is_partial"`
}

func (row *artifactRow) toDomain() *d.AgentArtifact {
	var targetResID *string
	if row.TargetResourceID.Valid {
		targetResID = &row.TargetResourceID.String
	}
	var textContent *string
	if row.TextContent.Valid {
		textContent = &row.TextContent.String
	}
	var fileID *string
	if row.FileID.Valid {
		fileID = &row.FileID.String
	}

	return &d.AgentArtifact{
		ID:               row.ID,
		TenantID:         row.TenantID,
		CreatedAt:        row.CreatedAt,
		UpdatedAt:        row.UpdatedAt,
		RunID:            row.RunID,
		NodeID:           row.NodeID,
		Kind:             d.ArtifactKind(row.Kind),
		TargetResourceID: targetResID,
		SourceRevision:   row.SourceRevision,
		ContentHash:      row.ContentHash,
		TextContent:      textContent,
		FileID:           fileID,
		IsPartial:        row.IsPartial,
	}
}

func (r *RunRepositoryPostgres) CreateArtifact(ctx context.Context, tenantID string, art *d.AgentArtifact) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	return db.Exec(`
		INSERT INTO agent_artifacts (
			id, tenant_id, created_at, updated_at, run_id, node_id, kind,
			target_resource_id, source_revision, content_hash, text_content, file_id, is_partial
		) VALUES (
			?, ?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?, ?
		)
	`,
		art.ID, tenantID, art.CreatedAt, art.UpdatedAt, art.RunID, art.NodeID, string(art.Kind),
		art.TargetResourceID, art.SourceRevision, art.ContentHash, art.TextContent, art.FileID, art.IsPartial,
	).Error
}

func (r *RunRepositoryPostgres) GetArtifact(ctx context.Context, tenantID, artifactID string) (*d.AgentArtifact, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row artifactRow
	q := db.Raw(`SELECT * FROM agent_artifacts WHERE tenant_id = ? AND id = ?`, tenantID, artifactID).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, d.ErrNotFound()
	}
	return row.toDomain(), nil
}

func (r *RunRepositoryPostgres) ListArtifacts(ctx context.Context, tenantID, runID string, query d.ListQuery) ([]d.ArtifactView, *string, bool, error) {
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

	qb := db.Table("agent_artifacts").
		Where("tenant_id = ? AND run_id = ?", tenantID, runID)

	if query.BeforeTime != "" && query.BeforeID != "" {
		qb = qb.Where("(created_at, id) < (?, ?)", query.BeforeTime, query.BeforeID)
	}

	var rows []artifactRow
	if err := qb.Order("created_at DESC, id DESC").Limit(limit + 1).Find(&rows).Error; err != nil {
		return nil, nil, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}

	views := make([]d.ArtifactView, 0, len(rows))
	for _, row := range rows {
		dom := row.toDomain()
		views = append(views, d.ArtifactView{
			ID:               dom.ID,
			CreatedAt:        dom.CreatedAt,
			RunID:            dom.RunID,
			NodeID:           dom.NodeID,
			Kind:             dom.Kind,
			TargetResourceID: dom.TargetResourceID,
			SourceRevision:   dom.SourceRevision,
			ContentHash:      dom.ContentHash,
			TextContent:      dom.TextContent,
			FileID:           dom.FileID,
			IsPartial:        dom.IsPartial,
		})
	}

	var nextCursor *string
	if hasMore && len(rows) > 0 {
		last := rows[len(rows)-1]
		c := fmt.Sprintf("%s_%s", last.CreatedAt.UTC().Format(time.RFC3339Nano), last.ID)
		nextCursor = &c
	}

	return views, nextCursor, hasMore, nil
}

// --- Context Sources ---

func (r *RunRepositoryPostgres) SaveContextSources(ctx context.Context, tenantID string, sources []d.AgentContextSource) error {
	if len(sources) == 0 {
		return nil
	}
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	for _, s := range sources {
		parents := TextArray(s.MemoryParentIDs)
		if parents == nil {
			parents = TextArray{}
		}
		err := db.Exec(`
			INSERT INTO agent_context_sources (
				id, tenant_id, created_at, updated_at, run_id, source_domain,
				source_type, source_id, source_revision, content_hash, memory_kind,
				token_count, estimated, disposition, memory_parent_ids
			) VALUES (
				?, ?, ?, ?, ?, ?,
				?, ?, ?, ?, ?,
				?, ?, ?, ?
			)
		`,
			s.ID, tenantID, s.CreatedAt, s.UpdatedAt, s.RunID, s.SourceDomain,
			s.SourceType, s.SourceID, s.SourceRevision, s.ContentHash, string(s.MemoryKind),
			s.TokenCount, s.Estimated, string(s.Disposition), parents,
		).Error
		if err != nil {
			return err
		}
	}
	return nil
}
