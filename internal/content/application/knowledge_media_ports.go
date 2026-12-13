package application

import (
	d "InkLore/internal/content/domain"
	"context"
	"time"
)

type MediaKnowledgeRepository interface {
	NovelOwnedBy(ctx context.Context, tenantID, ownerUserID, novelID string) (bool, error)
	ListMedia(ctx context.Context, tenantID, ownerUserID, novelID, kind string, limit int) ([]d.MediaAsset, error)
	CreateMedia(ctx context.Context, asset d.MediaAsset) error
	SoftDeleteMedia(ctx context.Context, tenantID, ownerUserID, novelID, assetID string, now time.Time) error
	ListKnowledgeDocs(ctx context.Context, tenantID, ownerUserID string, novelID *string, scopeOnlyNovel bool, category string, pinnedOnly *bool, keyword string, limit int) ([]d.KnowledgeDoc, error)
	GetKnowledgeDoc(ctx context.Context, tenantID, ownerUserID, docID string, access *d.KnowledgeScope) (d.KnowledgeDoc, error)
	CreateKnowledgeDoc(ctx context.Context, doc d.KnowledgeDoc, chunks []d.KnowledgeChunk) error
	UpdateKnowledgeDoc(ctx context.Context, doc d.KnowledgeDoc, expectedRevision int64, chunks []d.KnowledgeChunk) error
	SoftDeleteKnowledgeDoc(ctx context.Context, tenantID, ownerUserID, docID string, expectedRevision int64, now time.Time) error
	SearchKnowledgeLexical(ctx context.Context, tenantID, ownerUserID string, access d.KnowledgeScope, category string, pinnedOnly bool, query string, limit int) ([]d.KnowledgeSearchHit, error)
	SearchKnowledgeVector(ctx context.Context, tenantID, ownerUserID string, access d.KnowledgeScope, category string, pinnedOnly bool, queryVec []float32, limit int) ([]d.KnowledgeSearchHit, error)
}

type KnowledgeEmbeddingPort interface {
	EmbedTexts(ctx context.Context, tenantID, actorUserID string, texts []string) ([][]float32, error)
}

type KnowledgeRerankPort interface {
	Rerank(ctx context.Context, tenantID, actorUserID, query string, docs []string, topN int) ([]int, error)
}
