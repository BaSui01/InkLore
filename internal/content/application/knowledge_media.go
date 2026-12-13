package application

import (
	d "InkLore/internal/content/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

type KnowledgeMediaOptions struct {
	Repo      MediaKnowledgeRepository
	UoW       UnitOfWork
	Identity  IdentityPort
	Embedding KnowledgeEmbeddingPort
	Rerank    KnowledgeRerankPort
	Now       func() time.Time
}

type KnowledgeMediaService struct {
	mu        sync.RWMutex
	repo      MediaKnowledgeRepository
	uow       UnitOfWork
	identity  IdentityPort
	embedding KnowledgeEmbeddingPort
	rerank    KnowledgeRerankPort
	nowFn     func() time.Time
}

func NewKnowledgeMediaService(o KnowledgeMediaOptions) (*KnowledgeMediaService, error) {
	if o.Repo == nil || o.UoW == nil || o.Identity == nil {
		return nil, errors.New("content: repository, uow and identity are required for knowledge media service")
	}
	nowFn := o.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &KnowledgeMediaService{
		repo:      o.Repo,
		uow:       o.UoW,
		identity:  o.Identity,
		embedding: o.Embedding,
		rerank:    o.Rerank,
		nowFn:     nowFn,
	}, nil
}

func (s *KnowledgeMediaService) SetEmbeddingPort(p KnowledgeEmbeddingPort) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.embedding = p
}

func (s *KnowledgeMediaService) SetRerankPort(p KnowledgeRerankPort) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rerank = p
}

func (s *KnowledgeMediaService) embeddingPort() KnowledgeEmbeddingPort {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.embedding
}

func (s *KnowledgeMediaService) rerankPort() KnowledgeRerankPort {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.rerank
}

func (s *KnowledgeMediaService) now() time.Time {
	return s.nowFn().UTC().Truncate(time.Microsecond)
}

func (s *KnowledgeMediaService) Authenticate(ctx context.Context, token string) (identity.Principal, error) {
	return s.identity.Authenticate(ctx, token, "creator")
}

func (s *KnowledgeMediaService) authorize(ctx context.Context, p identity.Principal) (identity.Principal, error) {
	current, err := s.identity.Authorize(ctx, p, "creator")
	if err != nil {
		return identity.Principal{}, err
	}
	if current.Audience != "creator" || !scope.ValidID(current.TenantID) || !scope.ValidID(current.UserID) {
		return identity.Principal{}, pe.Contract(403, "auth.forbidden", nil)
	}
	return current, nil
}

func kmPublic(err error) error {
	if err == nil {
		return nil
	}
	var re *d.RuleError
	if errors.As(err, &re) {
		status := 422
		switch re.Code {
		case "content.not_found":
			status = 404
		case "content.invalid_state", "content.version_conflict":
			status = 409
		}
		details := map[string]any{}
		if re.CurrentRevision > 0 {
			details["current_revision"] = re.CurrentRevision
		}
		return pe.Contract(status, re.Code, details)
	}
	var appErr *pe.AppError
	if errors.As(err, &appErr) && appErr.Code == "platform.resource_not_found" {
		return pe.Contract(404, "content.not_found", nil)
	}
	return err
}

func normalizeOptionalUUID(id *string) (*string, error) {
	if id == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*id)
	if trimmed == "" {
		return nil, nil
	}
	if !scope.ValidID(trimmed) {
		return nil, invalid()
	}
	return &trimmed, nil
}

func normalizeContent(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	return strings.ReplaceAll(s, "\r", "\n")
}

func clampLimit(limit, def, max int) int {
	if limit <= 0 {
		return def
	}
	if limit > max {
		return max
	}
	return limit
}

func (s *KnowledgeMediaService) ListMedia(ctx context.Context, p identity.Principal, novelID, kind string, limit int) (d.MediaAssetPage, error) {
	if !scope.ValidID(novelID) {
		return d.MediaAssetPage{}, invalid()
	}
	kind = strings.TrimSpace(kind)
	if kind != "" {
		if err := d.ValidateMediaKind(kind); err != nil {
			return d.MediaAssetPage{}, kmPublic(err)
		}
	}
	limit = clampLimit(limit, 50, 100)

	var items []d.MediaAsset
	err := s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		owned, err := s.repo.NovelOwnedBy(tx, current.TenantID, current.UserID, novelID)
		if err != nil {
			return err
		}
		if !owned {
			return d.Missing()
		}
		items, err = s.repo.ListMedia(tx, current.TenantID, current.UserID, novelID, kind, limit)
		return err
	})
	if err != nil {
		return d.MediaAssetPage{}, kmPublic(err)
	}
	if items == nil {
		items = []d.MediaAsset{}
	}
	return d.MediaAssetPage{Items: items}, nil
}

func (s *KnowledgeMediaService) CreateMedia(ctx context.Context, p identity.Principal, req d.CreateMediaAsset) (d.MediaAsset, error) {
	req.Prompt = strings.TrimSpace(req.Prompt)
	req.Caption = strings.TrimSpace(req.Caption)
	req.ModelUsed = strings.TrimSpace(req.ModelUsed)
	if err := d.ValidateCreateMediaAsset(req); err != nil {
		return d.MediaAsset{}, kmPublic(err)
	}

	var asset d.MediaAsset
	err := s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		owned, err := s.repo.NovelOwnedBy(tx, current.TenantID, current.UserID, req.NovelID)
		if err != nil {
			return err
		}
		if !owned {
			return d.Missing()
		}
		now := s.now()
		asset = d.MediaAsset{
			ID:          uuid.NewString(),
			TenantID:    current.TenantID,
			OwnerUserID: current.UserID,
			NovelID:     req.NovelID,
			ChapterID:   req.ChapterID,
			EntityID:    req.EntityID,
			Kind:        req.Kind,
			FileID:      req.FileID,
			Prompt:      req.Prompt,
			Caption:     req.Caption,
			ModelUsed:   req.ModelUsed,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		return s.repo.CreateMedia(tx, asset)
	})
	if err != nil {
		return d.MediaAsset{}, kmPublic(err)
	}
	return asset, nil
}

func (s *KnowledgeMediaService) DeleteMedia(ctx context.Context, p identity.Principal, novelID, assetID string) error {
	if !scope.ValidID(novelID) || !scope.ValidID(assetID) {
		return invalid()
	}
	err := s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		owned, err := s.repo.NovelOwnedBy(tx, current.TenantID, current.UserID, novelID)
		if err != nil {
			return err
		}
		if !owned {
			return d.Missing()
		}
		return s.repo.SoftDeleteMedia(tx, current.TenantID, current.UserID, novelID, assetID, s.now())
	})
	return kmPublic(err)
}

func (s *KnowledgeMediaService) ListKnowledgeDocs(ctx context.Context, p identity.Principal, novelID *string, scopeOnlyNovel bool, category string, pinnedOnly *bool, keyword string, limit int) (d.KnowledgeDocPage, error) {
	normNovelID, err := normalizeOptionalUUID(novelID)
	if err != nil {
		return d.KnowledgeDocPage{}, err
	}
	if scopeOnlyNovel && normNovelID == nil {
		return d.KnowledgeDocPage{}, invalid()
	}
	category = strings.TrimSpace(category)
	if category != "" {
		if err := d.ValidateKnowledgeCategory(category); err != nil {
			return d.KnowledgeDocPage{}, kmPublic(err)
		}
	}
	keyword = strings.TrimSpace(keyword)
	if !d.Text(keyword, 0, 100) {
		return d.KnowledgeDocPage{}, invalid()
	}
	limit = clampLimit(limit, 50, 100)

	var docs []d.KnowledgeDoc
	err = s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		if normNovelID != nil {
			owned, err := s.repo.NovelOwnedBy(tx, current.TenantID, current.UserID, *normNovelID)
			if err != nil {
				return err
			}
			if !owned {
				return d.Missing()
			}
		}
		docs, err = s.repo.ListKnowledgeDocs(tx, current.TenantID, current.UserID, normNovelID, scopeOnlyNovel, category, pinnedOnly, keyword, limit+1)
		return err
	})
	if err != nil {
		return d.KnowledgeDocPage{}, kmPublic(err)
	}
	hasMore := false
	if len(docs) > limit {
		hasMore = true
		docs = docs[:limit]
	}
	if docs == nil {
		docs = []d.KnowledgeDoc{}
	}
	return d.KnowledgeDocPage{
		Items:   docs,
		HasMore: hasMore,
	}, nil
}

func (s *KnowledgeMediaService) GetKnowledgeDoc(ctx context.Context, p identity.Principal, docID string, access *d.KnowledgeScope) (d.KnowledgeDoc, error) {
	if !scope.ValidID(docID) {
		return d.KnowledgeDoc{}, invalid()
	}
	var doc d.KnowledgeDoc
	err := s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		doc, err = s.repo.GetKnowledgeDoc(tx, current.TenantID, current.UserID, docID, access)
		return err
	})
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}
	if doc.Tags == nil {
		doc.Tags = []string{}
	}
	return doc, nil
}

func (s *KnowledgeMediaService) buildChunks(ctx context.Context, tenantID, actorUserID, docID string, novelID *string, content string) ([]d.KnowledgeChunk, error) {
	parts := d.SplitKnowledgeChunks(content, 0, 0)
	if len(parts) == 0 {
		return nil, nil
	}
	var vectors [][]float32
	if emb := s.embeddingPort(); emb != nil {
		vecs, err := emb.EmbedTexts(ctx, tenantID, actorUserID, parts)
		if err != nil {
			return nil, err
		}
		if vecs != nil && len(vecs) != len(parts) {
			return nil, fmt.Errorf("knowledge embedding vector count mismatch: got %d for %d chunks", len(vecs), len(parts))
		}
		vectors = vecs
	}
	chunks := make([]d.KnowledgeChunk, len(parts))
	for i, part := range parts {
		var vec []float32
		if len(vectors) == len(parts) {
			vec = vectors[i]
		}
		chunks[i] = d.KnowledgeChunk{
			ID:         uuid.NewString(),
			TenantID:   tenantID,
			DocID:      docID,
			NovelID:    novelID,
			ChunkIndex: i,
			Content:    part,
			Embedding:  vec,
		}
	}
	return chunks, nil
}

func (s *KnowledgeMediaService) CreateKnowledgeDoc(ctx context.Context, p identity.Principal, req d.CreateKnowledgeDoc) (d.KnowledgeDoc, error) {
	normNovelID, err := normalizeOptionalUUID(req.NovelID)
	if err != nil {
		return d.KnowledgeDoc{}, err
	}
	normFileID, err := normalizeOptionalUUID(req.FileID)
	if err != nil {
		return d.KnowledgeDoc{}, err
	}
	title := strings.TrimSpace(req.Title)
	sourceURL := strings.TrimSpace(req.SourceURL)
	content := normalizeContent(req.Content)
	tags := d.NormalizeKnowledgeTags(req.Tags)
	if err := d.ValidateKnowledgeDoc(req.Category, title, content, sourceURL, tags); err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}

	var current identity.Principal
	err = s.uow.Within(ctx, func(tx context.Context) error {
		var authErr error
		current, authErr = s.authorize(tx, p)
		return authErr
	})
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}

	docID := uuid.NewString()
	chunks, err := s.buildChunks(ctx, current.TenantID, current.UserID, docID, normNovelID, content)
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}

	var doc d.KnowledgeDoc
	err = s.uow.Within(ctx, func(tx context.Context) error {
		authed, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		if normNovelID != nil {
			owned, err := s.repo.NovelOwnedBy(tx, authed.TenantID, authed.UserID, *normNovelID)
			if err != nil {
				return err
			}
			if !owned {
				return d.Missing()
			}
		}
		now := s.now()
		doc = d.KnowledgeDoc{
			ID:          docID,
			TenantID:    authed.TenantID,
			OwnerUserID: authed.UserID,
			NovelID:     normNovelID,
			Category:    req.Category,
			Title:       title,
			Content:     content,
			SourceURL:   sourceURL,
			FileID:      normFileID,
			Tags:        tags,
			Pinned:      req.Pinned,
			Revision:    1,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		return s.repo.CreateKnowledgeDoc(tx, doc, chunks)
	})
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}
	return doc, nil
}

func (s *KnowledgeMediaService) UpdateKnowledgeDoc(ctx context.Context, p identity.Principal, docID string, req d.UpdateKnowledgeDoc, access *d.KnowledgeScope) (d.KnowledgeDoc, error) {
	if !scope.ValidID(docID) {
		return d.KnowledgeDoc{}, invalid()
	}
	if req.ExpectedRevision < 1 || req.ExpectedRevision > d.MaxRevision {
		return d.KnowledgeDoc{}, invalid()
	}
	title := strings.TrimSpace(req.Title)
	sourceURL := strings.TrimSpace(req.SourceURL)
	content := normalizeContent(req.Content)
	tags := d.NormalizeKnowledgeTags(req.Tags)
	if err := d.ValidateKnowledgeDoc(req.Category, title, content, sourceURL, tags); err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}

	var existing d.KnowledgeDoc
	var actorUserID string
	err := s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		actorUserID = current.UserID
		existing, err = s.repo.GetKnowledgeDoc(tx, current.TenantID, current.UserID, docID, access)
		if err != nil {
			return err
		}
		return d.CAS(existing.Revision, req.ExpectedRevision)
	})
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}

	chunks, err := s.buildChunks(ctx, existing.TenantID, actorUserID, docID, existing.NovelID, content)
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}

	var updated d.KnowledgeDoc
	err = s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		curDoc, err := s.repo.GetKnowledgeDoc(tx, current.TenantID, current.UserID, docID, access)
		if err != nil {
			return err
		}
		if err := d.CAS(curDoc.Revision, req.ExpectedRevision); err != nil {
			return err
		}
		curDoc.Category = req.Category
		curDoc.Title = title
		curDoc.Content = content
		curDoc.SourceURL = sourceURL
		curDoc.Tags = tags
		curDoc.Pinned = req.Pinned
		curDoc.Revision = req.ExpectedRevision + 1
		curDoc.UpdatedAt = s.now()
		if err := s.repo.UpdateKnowledgeDoc(tx, curDoc, req.ExpectedRevision, chunks); err != nil {
			return err
		}
		updated = curDoc
		return nil
	})
	if err != nil {
		return d.KnowledgeDoc{}, kmPublic(err)
	}
	return updated, nil
}

func (s *KnowledgeMediaService) DeleteKnowledgeDoc(ctx context.Context, p identity.Principal, docID string, expectedRevision int64) error {
	if !scope.ValidID(docID) {
		return invalid()
	}
	if expectedRevision < 1 || expectedRevision > d.MaxRevision {
		return invalid()
	}
	err := s.uow.Within(ctx, func(tx context.Context) error {
		current, err := s.authorize(tx, p)
		if err != nil {
			return err
		}
		existing, err := s.repo.GetKnowledgeDoc(tx, current.TenantID, current.UserID, docID, nil)
		if err != nil {
			return err
		}
		if err := d.CAS(existing.Revision, expectedRevision); err != nil {
			return err
		}
		return s.repo.SoftDeleteKnowledgeDoc(tx, current.TenantID, current.UserID, docID, expectedRevision, s.now())
	})
	return kmPublic(err)
}

func (s *KnowledgeMediaService) SearchKnowledge(ctx context.Context, p identity.Principal, req d.KnowledgeSearchRequest) (d.KnowledgeSearchResult, error) {
	normNovelID, err := normalizeOptionalUUID(req.NovelID)
	if err != nil {
		return d.KnowledgeSearchResult{}, err
	}
	category := strings.TrimSpace(req.Category)
	if category != "" {
		if err := d.ValidateKnowledgeCategory(category); err != nil {
			return d.KnowledgeSearchResult{}, kmPublic(err)
		}
	}
	query := strings.TrimSpace(req.Query)
	if !d.Text(query, 1, 500) {
		return d.KnowledgeSearchResult{}, invalid()
	}
	limit := clampLimit(req.Limit, 8, 50)
	candidateLimit := clampLimit(limit, 20, 50)
	if candidateLimit < 20 {
		candidateLimit = 20
	}

	var current identity.Principal
	if req.OnlyNovel && normNovelID == nil {
		return d.KnowledgeSearchResult{}, invalid()
	}
	access := d.KnowledgeScope{NovelID: normNovelID, OnlyNovel: req.OnlyNovel}
	var lexicalHits []d.KnowledgeSearchHit
	err = s.uow.Within(ctx, func(tx context.Context) error {
		var authErr error
		current, authErr = s.authorize(tx, p)
		if authErr != nil {
			return authErr
		}
		if normNovelID != nil {
			owned, err := s.repo.NovelOwnedBy(tx, current.TenantID, current.UserID, *normNovelID)
			if err != nil {
				return err
			}
			if !owned {
				return d.Missing()
			}
		}
		var lexErr error
		lexicalHits, lexErr = s.repo.SearchKnowledgeLexical(tx, current.TenantID, current.UserID, access, category, req.PinnedOnly, query, candidateLimit)
		return lexErr
	})
	if err != nil {
		return d.KnowledgeSearchResult{}, kmPublic(err)
	}

	var vectorHits []d.KnowledgeSearchHit
	if emb := s.embeddingPort(); emb != nil {
		vecs, embErr := emb.EmbedTexts(ctx, current.TenantID, current.UserID, []string{query})
		if embErr != nil {
			return d.KnowledgeSearchResult{}, kmPublic(embErr)
		}
		if vecs != nil {
			if len(vecs) != 1 || len(vecs[0]) == 0 {
				return d.KnowledgeSearchResult{}, fmt.Errorf("knowledge query embedding returned invalid vector slice")
			}
			var vecResults []d.KnowledgeSearchHit
			vecErr := s.uow.Within(ctx, func(tx context.Context) error {
				var qErr error
				vecResults, qErr = s.repo.SearchKnowledgeVector(tx, current.TenantID, current.UserID, access, category, req.PinnedOnly, vecs[0], candidateLimit)
				return qErr
			})
			if vecErr != nil {
				return d.KnowledgeSearchResult{}, kmPublic(vecErr)
			}
			vectorHits = vecResults
		}
	}

	hits := d.FuseKnowledgeHits(vectorHits, lexicalHits, candidateLimit)
	mode := "lexical"
	if len(vectorHits) > 0 && len(lexicalHits) > 0 {
		mode = "hybrid"
	} else if len(vectorHits) > 0 {
		mode = "vector"
	}

	if reranker := s.rerankPort(); reranker != nil && len(hits) > 1 {
		docs := make([]string, len(hits))
		for i, h := range hits {
			docs[i] = h.Title + "\n" + h.Snippet
		}
		order, rrErr := reranker.Rerank(ctx, current.TenantID, current.UserID, query, docs, limit)
		if rrErr != nil {
			return d.KnowledgeSearchResult{}, kmPublic(rrErr)
		}
		if len(order) > 0 {
			reranked := make([]d.KnowledgeSearchHit, 0, len(hits))
			used := make([]bool, len(hits))
			for _, idx := range order {
				if idx >= 0 && idx < len(hits) && !used[idx] {
					used[idx] = true
					reranked = append(reranked, hits[idx])
				}
			}
			for idx, h := range hits {
				if !used[idx] {
					reranked = append(reranked, h)
				}
			}
			hits = reranked
			mode += "+rerank"
		}
	}

	if len(hits) > limit {
		hits = hits[:limit]
	}
	if hits == nil {
		hits = []d.KnowledgeSearchHit{}
	}
	return d.KnowledgeSearchResult{
		Query: query,
		Mode:  mode,
		Hits:  hits,
	}, nil
}
