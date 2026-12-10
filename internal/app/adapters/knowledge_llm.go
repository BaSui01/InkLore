package adapters

import (
	"context"
	"errors"
	"strings"

	contentapp "InkLore/internal/content/application"
	llmapp "InkLore/internal/llm/application"
	llmdomain "InkLore/internal/llm/domain"

	"github.com/google/uuid"
)

var (
	_ contentapp.KnowledgeEmbeddingPort = (*KnowledgeLLM)(nil)
	_ contentapp.KnowledgeRerankPort    = (*KnowledgeLLM)(nil)
)

// KnowledgeLLM bridges content knowledge retrieval to the configured tenant embedding and rerank models,
// degrading cleanly to lexical pg_trgm search when no corresponding model is configured or available.
type KnowledgeLLM struct {
	llm     *llmapp.GatewayService
	catalog *llmapp.Catalog
}

func NewKnowledgeLLM(llm *llmapp.GatewayService, catalog *llmapp.Catalog) *KnowledgeLLM {
	return &KnowledgeLLM{llm: llm, catalog: catalog}
}

func (k *KnowledgeLLM) EmbedTexts(ctx context.Context, tenantID, actorUserID string, texts []string) ([][]float32, error) {
	if k == nil || k.llm == nil || k.catalog == nil || strings.TrimSpace(tenantID) == "" || len(texts) == 0 {
		return nil, nil
	}
	model, err := k.catalog.ResolveFirstEnabledModelByType(ctx, tenantID, string(llmdomain.ModelTypeEmbedding))
	if err != nil {
		if errors.Is(err, llmdomain.ErrNotFound) {
			return nil, nil
		}
		return nil, err
	}
	if uid := strings.TrimSpace(actorUserID); uid != "" {
		ctx = llmdomain.WithGatewayActorUserID(ctx, uid)
	}
	res, err := k.llm.Embeddings(ctx, llmdomain.EmbeddingRequest{
		TenantID:     tenantID,
		ModelID:      model.ID,
		ExecutionKey: "kb-emb/" + uuid.NewString(),
		TaskKey:      "knowledge_embedding",
		Model:        model.Name,
		Inputs:       texts,
	})
	if err != nil {
		if errors.Is(err, llmdomain.ErrNotFound) || errors.Is(err, llmdomain.ErrCapability) || errors.Is(err, llmdomain.ErrCapacityUnavailable) {
			return nil, nil
		}
		return nil, err
	}
	return res.Vectors, nil
}

func (k *KnowledgeLLM) Rerank(ctx context.Context, tenantID, actorUserID, query string, docs []string, topN int) ([]int, error) {
	if k == nil || k.llm == nil || k.catalog == nil || strings.TrimSpace(tenantID) == "" || strings.TrimSpace(query) == "" || len(docs) == 0 {
		return nil, nil
	}
	model, err := k.catalog.ResolveFirstEnabledModelByType(ctx, tenantID, string(llmdomain.ModelTypeRerank))
	if err != nil {
		if errors.Is(err, llmdomain.ErrNotFound) {
			return nil, nil
		}
		return nil, err
	}
	if uid := strings.TrimSpace(actorUserID); uid != "" {
		ctx = llmdomain.WithGatewayActorUserID(ctx, uid)
	}
	res, err := k.llm.Rerank(ctx, llmdomain.RerankRequest{
		TenantID:     tenantID,
		ModelID:      model.ID,
		ExecutionKey: "kb-rerank/" + uuid.NewString(),
		TaskKey:      "knowledge_rerank",
		Model:        model.Name,
		Query:        query,
		Documents:    docs,
		TopN:         topN,
	})
	if err != nil {
		if errors.Is(err, llmdomain.ErrNotFound) || errors.Is(err, llmdomain.ErrCapability) || errors.Is(err, llmdomain.ErrCapacityUnavailable) {
			return nil, nil
		}
		return nil, err
	}
	indices := make([]int, 0, len(res.Results))
	for _, item := range res.Results {
		if item.Index >= 0 && item.Index < len(docs) {
			indices = append(indices, item.Index)
		}
	}
	return indices, nil
}
