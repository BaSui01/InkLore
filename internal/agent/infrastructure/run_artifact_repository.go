package infrastructure

import (
	"context"
	"database/sql"
	"encoding/json"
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
	QualityStatus    string         `gorm:"column:quality_status"`
	QualityHash      string         `gorm:"column:quality_hash"`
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
		QualityStatus:    row.QualityStatus,
		QualityHash:      row.QualityHash,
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
			target_resource_id, source_revision, content_hash, text_content, file_id, is_partial,
			quality_status,quality_hash
		) VALUES (
			?, ?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?, ?, ?, ?
		)
	`,
		art.ID, tenantID, art.CreatedAt, art.UpdatedAt, art.RunID, art.NodeID, string(art.Kind),
		art.TargetResourceID, art.SourceRevision, art.ContentHash, art.TextContent, art.FileID, art.IsPartial,
		art.QualityStatus, art.QualityHash,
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
	art := row.toDomain()
	sources, err := r.artifactSources(ctx, tenantID, art.RunID, []string{art.NodeID})
	if err != nil {
		return nil, err
	}
	art.Sources = sources[art.NodeID]
	return art, nil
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

	nodes := make([]string, len(rows))
	for i := range rows {
		nodes[i] = rows[i].NodeID
	}
	sources, err := r.artifactSources(ctx, tenantID, runID, nodes)
	if err != nil {
		return nil, nil, false, err
	}
	views := make([]d.ArtifactView, 0, len(rows))
	for _, row := range rows {
		dom := row.toDomain()
		views = append(views, d.ArtifactView{
			ID:               dom.ID,
			Sources:          sources[dom.NodeID],
			CreatedAt:        dom.CreatedAt,
			RunID:            dom.RunID,
			NodeID:           dom.NodeID,
			Kind:             dom.Kind,
			TargetResourceID: dom.TargetResourceID,
			SourceRevision:   dom.SourceRevision,
			ContentHash:      dom.ContentHash,
			QualityStatus:    dom.QualityStatus,
			QualityHash:      dom.QualityHash,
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

	for _, source := range sources {
		if source.TenantID != tenantID || source.InvocationKey == "" || source.NodeID == "" {
			return d.ErrInvalidConfiguration(map[string]any{"reason": "unbound context source"})
		}
	}
	raw, err := json.Marshal(sources)
	if err != nil {
		return err
	}
	// Insert the complete evidence set in one statement. A recovered invocation
	// has the same operation key and must not duplicate its source rows.
	return db.Exec(`
		INSERT INTO agent_context_sources (
			tenant_id, run_id, node_id, invocation_key, source_domain, source_type,
			source_id, source_revision, chunk_index, content_hash, memory_kind,
			token_count, estimated, disposition, memory_parent_ids
		)
		SELECT ?, run_id, node_id, invocation_key, source_domain, source_type,
			source_id, source_revision, chunk_index, content_hash, memory_kind,
			token_count, estimated, disposition, COALESCE(memory_parent_ids, '{}'::uuid[])
		FROM jsonb_to_recordset(?::jsonb) AS s(
			run_id uuid, node_id uuid, invocation_key text, source_domain text, source_type text,
			source_id uuid, source_revision bigint, chunk_index integer, content_hash text, memory_kind text,
			token_count integer, estimated boolean, disposition text, memory_parent_ids uuid[]
		)
		ON CONFLICT (tenant_id,run_id,node_id,invocation_key,source_domain,source_type,
			source_id,source_revision,chunk_index,content_hash,disposition) DO NOTHING
	`, tenantID, string(raw)).Error
}

func (r *RunRepositoryPostgres) artifactSources(ctx context.Context, tenantID, runID string, nodeIDs []string) (map[string][]d.AgentContextSource, error) {
	if len(nodeIDs) == 0 {
		return nil, nil
	}
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		NodeID  string
		Sources string
	}
	if err := db.Raw(`
		SELECT node_id, jsonb_agg(to_jsonb(s) ORDER BY created_at, invocation_key,source_domain,source_type,source_id,chunk_index)::text AS sources
		FROM agent_context_sources s
		WHERE tenant_id=? AND run_id=? AND node_id IN ?
		GROUP BY node_id
	`, tenantID, runID, nodeIDs).Scan(&rows).Error; err != nil {
		return nil, err
	}
	byNode := make(map[string][]d.AgentContextSource, len(rows))
	for _, row := range rows {
		var sources []d.AgentContextSource
		if err := json.Unmarshal([]byte(row.Sources), &sources); err != nil {
			return nil, err
		}
		byNode[row.NodeID] = sources
	}
	return byNode, nil
}
