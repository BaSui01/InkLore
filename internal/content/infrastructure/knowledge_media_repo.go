package infrastructure

import (
	a "InkLore/internal/content/application"
	d "InkLore/internal/content/domain"
	"InkLore/internal/platform/uow"
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type KnowledgeMediaRepository struct {
	manager *uow.Manager
}

func NewKnowledgeMediaRepository(m *uow.Manager) *KnowledgeMediaRepository {
	return &KnowledgeMediaRepository{manager: m}
}

func (r *KnowledgeMediaRepository) db(ctx context.Context, write bool) (*gorm.DB, error) {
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

func (r *KnowledgeMediaRepository) NovelOwnedBy(ctx context.Context, tenantID, ownerUserID, novelID string) (bool, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return false, err
	}
	var count int64
	err = db.Table("content_novels").
		Where("tenant_id = ? AND owner_id = ? AND id = ? AND status <> 'deleted' AND deleted_at IS NULL", tenantID, ownerUserID, novelID).
		Count(&count).Error
	if err != nil {
		return false, err
	}
	return count == 1, nil
}

func (r *KnowledgeMediaRepository) ListMedia(ctx context.Context, tenantID, ownerUserID, novelID, kind string, limit int) ([]d.MediaAsset, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	q := db.Table("novel_media_assets").
		Where("tenant_id = ? AND owner_user_id = ? AND novel_id = ? AND deleted_at IS NULL", tenantID, ownerUserID, novelID)
	if kind != "" {
		q = q.Where("kind = ?", kind)
	}
	return many[d.MediaAsset](q.Order("created_at DESC, id DESC").Limit(limit))
}

func (r *KnowledgeMediaRepository) CreateMedia(ctx context.Context, asset d.MediaAsset) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	return db.Table("novel_media_assets").Create(&asset).Error
}

func (r *KnowledgeMediaRepository) SoftDeleteMedia(ctx context.Context, tenantID, ownerUserID, novelID, assetID string, now time.Time) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	res := db.Table("novel_media_assets").
		Where("tenant_id = ? AND owner_user_id = ? AND novel_id = ? AND id = ? AND deleted_at IS NULL", tenantID, ownerUserID, novelID, assetID).
		Updates(map[string]any{"deleted_at": now, "updated_at": now})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return d.Missing()
	}
	return nil
}

type knowledgeDocRow struct {
	d.KnowledgeDoc
	TagsJSON string `gorm:"column:tags_json"`
}

func (row knowledgeDocRow) toDomain() (d.KnowledgeDoc, error) {
	tags := []string{}
	if row.TagsJSON != "" {
		if err := json.Unmarshal([]byte(row.TagsJSON), &tags); err != nil {
			return d.KnowledgeDoc{}, err
		}
	}
	row.KnowledgeDoc.Tags = tags
	return row.KnowledgeDoc, nil
}

const knowledgeDocSelect = "id,tenant_id,owner_user_id,novel_id,category,title,content,source_url,file_id,COALESCE(array_to_json(tags),'[]')::text AS tags_json,pinned,revision,created_at,updated_at,deleted_at"

func (r *KnowledgeMediaRepository) ListKnowledgeDocs(
	ctx context.Context,
	tenantID, ownerUserID string,
	novelID *string,
	scopeOnlyNovel bool,
	category string,
	pinnedOnly *bool,
	keyword string,
	limit int,
) ([]d.KnowledgeDoc, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	q := db.Table("novel_knowledge_docs").
		Select(knowledgeDocSelect).
		Where("tenant_id = ? AND owner_user_id = ? AND deleted_at IS NULL", tenantID, ownerUserID)
	cond, args := knowledgeScopeFilter(d.KnowledgeScope{NovelID: novelID, OnlyNovel: scopeOnlyNovel})
	q = q.Where(cond, args...)
	if category != "" {
		q = q.Where("category = ?", category)
	}
	if pinnedOnly != nil {
		q = q.Where("pinned = ?", *pinnedOnly)
	}
	if keyword != "" {
		pat := escapeLikePattern(keyword)
		q = q.Where("(title ILIKE ? ESCAPE '\\' OR content ILIKE ? ESCAPE '\\' OR array_to_string(tags, ',') ILIKE ? ESCAPE '\\')", pat, pat, pat)
	}
	rows, err := many[knowledgeDocRow](q.Order("pinned DESC, updated_at DESC, id DESC").Limit(limit))
	if err != nil {
		return nil, err
	}
	out := make([]d.KnowledgeDoc, 0, len(rows))
	for _, row := range rows {
		doc, convErr := row.toDomain()
		if convErr != nil {
			return nil, convErr
		}
		out = append(out, doc)
	}
	return out, nil
}

func (r *KnowledgeMediaRepository) GetKnowledgeDoc(ctx context.Context, tenantID, ownerUserID, docID string, access *d.KnowledgeScope) (d.KnowledgeDoc, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return d.KnowledgeDoc{}, err
	}
	query := db.Table("novel_knowledge_docs").Select(knowledgeDocSelect).
		Where("tenant_id = ? AND owner_user_id = ? AND id = ? AND deleted_at IS NULL", tenantID, ownerUserID, docID)
	if access != nil {
		cond, args := knowledgeScopeFilter(*access)
		query = query.Where(cond, args...)
	}
	row, err := one[knowledgeDocRow](query)
	if err != nil {
		return d.KnowledgeDoc{}, err
	}
	return row.toDomain()
}

func (r *KnowledgeMediaRepository) CreateKnowledgeDoc(ctx context.Context, doc d.KnowledgeDoc, chunks []d.KnowledgeChunk) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	tags := StringArray(doc.Tags)
	if tags == nil {
		tags = StringArray{}
	}
	if err := db.Table("novel_knowledge_docs").Create(map[string]any{
		"id":            doc.ID,
		"tenant_id":     doc.TenantID,
		"owner_user_id": doc.OwnerUserID,
		"novel_id":      doc.NovelID,
		"category":      doc.Category,
		"title":         doc.Title,
		"content":       doc.Content,
		"source_url":    doc.SourceURL,
		"file_id":       doc.FileID,
		"tags":          tags,
		"pinned":        doc.Pinned,
		"revision":      doc.Revision,
		"created_at":    doc.CreatedAt,
		"updated_at":    doc.UpdatedAt,
		"deleted_at":    doc.DeletedAt,
	}).Error; err != nil {
		return err
	}
	return insertKnowledgeChunks(db, chunks, doc.CreatedAt)
}

func (r *KnowledgeMediaRepository) UpdateKnowledgeDoc(ctx context.Context, doc d.KnowledgeDoc, expectedRevision int64, chunks []d.KnowledgeChunk) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	tags := StringArray(doc.Tags)
	if tags == nil {
		tags = StringArray{}
	}
	res := db.Table("novel_knowledge_docs").
		Where("tenant_id = ? AND owner_user_id = ? AND id = ? AND deleted_at IS NULL AND revision = ? AND novel_id IS NOT DISTINCT FROM ?::uuid", doc.TenantID, doc.OwnerUserID, doc.ID, expectedRevision, doc.NovelID).
		Updates(map[string]any{
			"category":   doc.Category,
			"title":      doc.Title,
			"content":    doc.Content,
			"source_url": doc.SourceURL,
			"tags":       tags,
			"pinned":     doc.Pinned,
			"revision":   doc.Revision,
			"updated_at": doc.UpdatedAt,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return &d.RuleError{Code: "content.version_conflict", CurrentRevision: expectedRevision}
	}
	if err := db.Exec("DELETE FROM novel_knowledge_chunks WHERE tenant_id = ? AND doc_id = ?", doc.TenantID, doc.ID).Error; err != nil {
		return err
	}
	return insertKnowledgeChunks(db, chunks, doc.UpdatedAt)
}

func (r *KnowledgeMediaRepository) SoftDeleteKnowledgeDoc(ctx context.Context, tenantID, ownerUserID, docID string, expectedRevision int64, now time.Time) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	res := db.Table("novel_knowledge_docs").
		Where("tenant_id = ? AND owner_user_id = ? AND id = ? AND deleted_at IS NULL AND revision = ?", tenantID, ownerUserID, docID, expectedRevision).
		Updates(map[string]any{
			"deleted_at": now,
			"updated_at": now,
			"revision":   expectedRevision + 1,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		existing, getErr := r.GetKnowledgeDoc(ctx, tenantID, ownerUserID, docID, nil)
		if getErr != nil {
			return d.Missing()
		}
		return &d.RuleError{Code: "content.version_conflict", CurrentRevision: existing.Revision}
	}
	return db.Exec("DELETE FROM novel_knowledge_chunks WHERE tenant_id = ? AND doc_id = ?", tenantID, docID).Error
}

func formatPGVector(vec []float32) string {
	var b strings.Builder
	b.Grow(len(vec)*10 + 2)
	b.WriteByte('[')
	for i, v := range vec {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.FormatFloat(float64(v), 'f', -1, 32))
	}
	b.WriteByte(']')
	return b.String()
}

func insertKnowledgeChunks(db *gorm.DB, chunks []d.KnowledgeChunk, now time.Time) error {
	for _, ch := range chunks {
		if len(ch.Embedding) > 0 {
			if err := db.Exec(
				"INSERT INTO novel_knowledge_chunks(id,tenant_id,doc_id,novel_id,chunk_index,content,embedding,created_at) VALUES(?,?,?,?,?,?,?::vector,?)",
				ch.ID, ch.TenantID, ch.DocID, ch.NovelID, ch.ChunkIndex, ch.Content, formatPGVector(ch.Embedding), now,
			).Error; err != nil {
				return err
			}
			continue
		}
		if err := db.Exec(
			"INSERT INTO novel_knowledge_chunks(id,tenant_id,doc_id,novel_id,chunk_index,content,embedding,created_at) VALUES(?,?,?,?,?,?,NULL,?)",
			ch.ID, ch.TenantID, ch.DocID, ch.NovelID, ch.ChunkIndex, ch.Content, now,
		).Error; err != nil {
			return err
		}
	}
	return nil
}

func knowledgeScopeFilter(access d.KnowledgeScope) (string, []any) {
	switch {
	case access.OnlyNovel && access.NovelID == nil:
		return "FALSE", nil
	case access.OnlyNovel:
		return "novel_id = ?", []any{*access.NovelID}
	case access.NovelID != nil:
		return "(novel_id IS NULL OR novel_id = ?)", []any{*access.NovelID}
	default:
		return "novel_id IS NULL", nil
	}
}

type knowledgeSearchRow struct {
	Revision   int64   `gorm:"column:revision"`
	DocID      string  `gorm:"column:doc_id"`
	NovelID    *string `gorm:"column:novel_id"`
	Category   string  `gorm:"column:category"`
	Title      string  `gorm:"column:title"`
	Pinned     bool    `gorm:"column:pinned"`
	ChunkIndex int     `gorm:"column:chunk_index"`
	Snippet    string  `gorm:"column:snippet"`
	Score      float64 `gorm:"column:score"`
}

func buildKnowledgeSearchFilters(tenantID, ownerUserID string, access d.KnowledgeScope, category string, pinnedOnly bool) (string, []any) {
	var conds []string
	var args []any
	conds = append(conds, "d.tenant_id = ?", "d.owner_user_id = ?", "d.deleted_at IS NULL")
	args = append(args, tenantID, ownerUserID)
	cond, scopeArgs := knowledgeScopeFilter(access)
	conds = append(conds, strings.ReplaceAll(cond, "novel_id", "d.novel_id"))
	args = append(args, scopeArgs...)
	if category != "" {
		conds = append(conds, "d.category = ?")
		args = append(args, category)
	}
	if pinnedOnly {
		conds = append(conds, "d.pinned = true")
	}
	return strings.Join(conds, " AND "), args
}

func (r *KnowledgeMediaRepository) SearchKnowledgeLexical(
	ctx context.Context,
	tenantID, ownerUserID string,
	access d.KnowledgeScope,
	category string,
	pinnedOnly bool,
	query string,
	limit int,
) ([]d.KnowledgeSearchHit, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	whereClause, whereArgs := buildKnowledgeSearchFilters(tenantID, ownerUserID, access, category, pinnedOnly)
	pat := escapeLikePattern(query)
	sql := `
SELECT
  c.doc_id,
  d.revision,
  d.novel_id,
  d.category,
  d.title,
  d.pinned,
  c.chunk_index,
  c.content AS snippet,
  (
    CASE WHEN d.pinned THEN 2.0 ELSE 0.0 END
    + GREATEST(similarity(c.content, ?), similarity(d.title, ?))
    + CASE WHEN c.content ILIKE ? ESCAPE '\' OR d.title ILIKE ? ESCAPE '\' OR array_to_string(d.tags, ',') ILIKE ? ESCAPE '\' THEN 1.0 ELSE 0.0 END
  )::float8 AS score
FROM novel_knowledge_chunks c
JOIN novel_knowledge_docs d ON d.id = c.doc_id AND d.tenant_id = c.tenant_id AND d.novel_id IS NOT DISTINCT FROM c.novel_id
WHERE ` + whereClause + `
ORDER BY score DESC, d.pinned DESC, d.updated_at DESC, c.chunk_index ASC
LIMIT ?`

	args := make([]any, 0, 6+len(whereArgs))
	args = append(args, query, query, pat, pat, pat)
	args = append(args, whereArgs...)
	args = append(args, limit)

	var rows []knowledgeSearchRow
	if err := db.Raw(sql, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	hits := make([]d.KnowledgeSearchHit, 0, len(rows))
	for _, row := range rows {
		hits = append(hits, d.KnowledgeSearchHit{
			DocID:      row.DocID,
			Revision:   row.Revision,
			NovelID:    row.NovelID,
			Category:   row.Category,
			Title:      row.Title,
			Pinned:     row.Pinned,
			ChunkIndex: row.ChunkIndex,
			Snippet:    row.Snippet,
			Score:      row.Score,
			Source:     "lexical",
		})
	}
	return hits, nil
}

func (r *KnowledgeMediaRepository) SearchKnowledgeVector(
	ctx context.Context,
	tenantID, ownerUserID string,
	access d.KnowledgeScope,
	category string,
	pinnedOnly bool,
	queryVec []float32,
	limit int,
) ([]d.KnowledgeSearchHit, error) {
	if len(queryVec) == 0 {
		return nil, nil
	}
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	vecStr := formatPGVector(queryVec)
	dims := len(queryVec)
	whereClause, whereArgs := buildKnowledgeSearchFilters(tenantID, ownerUserID, access, category, pinnedOnly)
	sql := `
SELECT
  c.doc_id,
  d.revision,
  d.novel_id,
  d.category,
  d.title,
  d.pinned,
  c.chunk_index,
  c.content AS snippet,
  (1.0 / (1.0 + (c.embedding <=> ?::vector)))::float8 AS score
FROM novel_knowledge_chunks c
JOIN novel_knowledge_docs d ON d.id = c.doc_id AND d.tenant_id = c.tenant_id AND d.novel_id IS NOT DISTINCT FROM c.novel_id
WHERE ` + whereClause + ` AND c.embedding IS NOT NULL AND vector_dims(c.embedding) = ?
ORDER BY c.embedding <=> ?::vector ASC, d.pinned DESC, c.chunk_index ASC
LIMIT ?`

	args := make([]any, 0, 4+len(whereArgs))
	args = append(args, vecStr)
	args = append(args, whereArgs...)
	args = append(args, dims, vecStr, limit)

	var rows []knowledgeSearchRow
	if err := db.Raw(sql, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	hits := make([]d.KnowledgeSearchHit, 0, len(rows))
	for _, row := range rows {
		hits = append(hits, d.KnowledgeSearchHit{
			DocID:      row.DocID,
			Revision:   row.Revision,
			NovelID:    row.NovelID,
			Category:   row.Category,
			Title:      row.Title,
			Pinned:     row.Pinned,
			ChunkIndex: row.ChunkIndex,
			Snippet:    row.Snippet,
			Score:      row.Score,
			Source:     "vector",
		})
	}
	return hits, nil
}

var _ a.MediaKnowledgeRepository = (*KnowledgeMediaRepository)(nil)
