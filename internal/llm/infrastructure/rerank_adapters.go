package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

const (
	rerankWireCohereV2 = "cohere_v2"
	rerankWireVoyageV1 = "voyage_v1"
	rerankWireOpenAIV1 = "openai_v1"
)

type cohereV2RerankRequest struct {
	Model           string   `json:"model"`
	Query           string   `json:"query"`
	Documents       []string `json:"documents"`
	TopN            int      `json:"top_n,omitempty"`
	ReturnDocuments bool     `json:"return_documents,omitempty"`
}

type cohereV2RerankResponse struct {
	ID      string `json:"id,omitempty"`
	Results []struct {
		Index          int             `json:"index"`
		RelevanceScore float64         `json:"relevance_score"`
		Document       json.RawMessage `json:"document,omitempty"`
	} `json:"results"`
	Meta *struct {
		BilledUnits *struct {
			SearchUnits int `json:"search_units"`
			InputTokens int `json:"input_tokens"`
		} `json:"billed_units,omitempty"`
		Tokens *struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"tokens,omitempty"`
	} `json:"meta,omitempty"`
	Message string `json:"message,omitempty"`
}

type voyageV1RerankRequest struct {
	Model           string   `json:"model"`
	Query           string   `json:"query"`
	Documents       []string `json:"documents"`
	TopK            int      `json:"top_k,omitempty"`
	ReturnDocuments bool     `json:"return_documents,omitempty"`
}

type voyageV1RerankResponse struct {
	Model string `json:"model,omitempty"`
	Data  []struct {
		Index          int             `json:"index"`
		RelevanceScore float64         `json:"relevance_score"`
		Document       json.RawMessage `json:"document,omitempty"`
	} `json:"data"`
	Usage *struct {
		TotalTokens  int `json:"total_tokens"`
		PromptTokens int `json:"prompt_tokens"`
	} `json:"usage,omitempty"`
	Detail string `json:"detail,omitempty"`
}

type openAIV1RerankRequest struct {
	Model           string   `json:"model"`
	Query           string   `json:"query"`
	Documents       []string `json:"documents"`
	TopN            int      `json:"top_n,omitempty"`
	ReturnDocuments bool     `json:"return_documents,omitempty"`
}

type openAIV1RerankItem struct {
	Index          int             `json:"index"`
	RelevanceScore float64         `json:"relevance_score"`
	Document       json.RawMessage `json:"document,omitempty"`
}

type openAIV1RerankResponse struct {
	Model   string               `json:"model,omitempty"`
	Results []openAIV1RerankItem `json:"results"`
	Data    []openAIV1RerankItem `json:"data"`
	Usage   *struct {
		PromptTokens int `json:"prompt_tokens"`
		TotalTokens  int `json:"total_tokens"`
		InputTokens  int `json:"input_tokens"`
	} `json:"usage,omitempty"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// Rerank executes tenant-bound retrieval reranking across Cohere v2, Voyage v1, and OpenAI v1 wire formats.
// Wire format must be explicitly declared via model metadata.rerank_wire_format; no guessing or fallbacks are permitted.
func (r *ProviderRouter) Rerank(ctx context.Context, req domain.RerankRequest) (result domain.RerankResult, err error) {
	if r == nil {
		return domain.RerankResult{}, domain.ErrProviderNotConfigured
	}
	r.mu.RLock()
	hasResolver := r.isLiveAPI || r.tenantDispatchResolver != nil || r.tenantResolver != nil
	r.mu.RUnlock()
	if !hasResolver {
		return domain.RerankResult{}, domain.ErrProviderNotConfigured
	}
	topN, err := validateRerankRequest(req)
	if err != nil {
		return domain.RerankResult{}, err
	}

	target, model, err := r.resolveTenantTargetForNonChat(ctx, nonChatTargetRequest{
		TenantID:        req.TenantID,
		ModelID:         req.ModelID,
		PolicyVersionID: req.PolicyVersionID,
		ExecutionKey:    req.ExecutionKey,
		Model:           req.Model,
		TaskKey:         req.TaskKey,
	})
	if err != nil {
		return domain.RerankResult{}, err
	}
	if mt := strings.TrimSpace(target.ModelType); mt != "" && mt != domain.ModelTypeRerank {
		return domain.RerankResult{}, fmt.Errorf("%w: model_type %q is not rerank", domain.ErrCapability, mt)
	}
	if embeddingTargetHasCapability(target, string(domain.CapabilityVision)) {
		return domain.RerankResult{}, fmt.Errorf("%w: rerank models cannot carry vision capability", domain.ErrCapability)
	}
	if normalizeProtocol(target.Protocol) != protocolOpenAI {
		return domain.RerankResult{}, fmt.Errorf("%w: rerank requires openai protocol, got %q", domain.ErrCapability, target.Protocol)
	}

	wireFormat := strings.ToLower(strings.TrimSpace(embeddingTargetMetadataString(target.Metadata, "rerank_wire_format")))
	switch wireFormat {
	case rerankWireCohereV2, rerankWireVoyageV1, rerankWireOpenAIV1:
	default:
		return domain.RerankResult{}, fmt.Errorf("%w: unsupported or missing rerank_wire_format %q", domain.ErrCapability, wireFormat)
	}

	modelKey := strings.TrimSpace(target.ModelID)
	if modelKey == "" {
		modelKey = model
	}
	ut := upstreamTarget{
		baseURL:     strings.TrimRight(strings.TrimSpace(target.BaseURL), "/"),
		apiKey:      target.APIKey,
		tenantID:    target.TenantID,
		channel:     target.ChannelID,
		channelUUID: target.ChannelID,
		keyUUID:     target.KeyID,
		model:       modelKey,
		modelType:   target.ModelType,
		protocol:    protocolOpenAI,
		leaseID:     -1,
	}

	startedAt := time.Now()
	defer func() {
		r.recordUpstream(ut, err)
		inTok := 0
		if result.Usage != nil {
			inTok = result.Usage.InputTokens
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, ut, startedAt, inTok, 0, err)
	}()

	switch wireFormat {
	case rerankWireCohereV2:
		result, err = r.rerankCohereV2(ctx, ut, model, req, topN)
	case rerankWireVoyageV1:
		result, err = r.rerankVoyageV1(ctx, ut, model, req, topN)
	case rerankWireOpenAIV1:
		result, err = r.rerankOpenAIV1(ctx, ut, model, req, topN)
	default:
		err = fmt.Errorf("%w: unsupported rerank_wire_format %q", domain.ErrCapability, wireFormat)
	}
	if err != nil {
		return domain.RerankResult{}, err
	}
	return result, nil
}

func validateRerankRequest(req domain.RerankRequest) (int, error) {
	if strings.TrimSpace(req.Query) == "" {
		return 0, fmt.Errorf("%w: rerank query must not be empty", domain.ErrInvalid)
	}
	if len(req.Documents) == 0 {
		return 0, fmt.Errorf("%w: rerank documents must not be empty", domain.ErrInvalid)
	}
	if req.TopN < 0 || req.TopK < 0 {
		return 0, fmt.Errorf("%w: rerank top_n/top_k must be non-negative", domain.ErrInvalid)
	}
	if req.TopN > len(req.Documents) {
		return 0, fmt.Errorf("%w: rerank top_n (%d) exceeds document count (%d)", domain.ErrInvalid, req.TopN, len(req.Documents))
	}
	if req.TopK > len(req.Documents) {
		return 0, fmt.Errorf("%w: rerank top_k (%d) exceeds document count (%d)", domain.ErrInvalid, req.TopK, len(req.Documents))
	}
	topN := req.TopN
	if topN == 0 {
		topN = req.TopK
	}
	if topN == 0 {
		topN = len(req.Documents)
	}
	return topN, nil
}

func (r *ProviderRouter) rerankCohereV2(ctx context.Context, ut upstreamTarget, model string, req domain.RerankRequest, topN int) (domain.RerankResult, error) {
	payload := cohereV2RerankRequest{
		Model:           model,
		Query:           req.Query,
		Documents:       req.Documents,
		TopN:            topN,
		ReturnDocuments: req.ReturnDocuments,
	}
	var decoded cohereV2RerankResponse
	if err := r.postRerankJSON(ctx, ut, cohereV2RerankEndpoint(ut.baseURL), payload, &decoded); err != nil {
		return domain.RerankResult{}, err
	}
	if strings.TrimSpace(decoded.Message) != "" && len(decoded.Results) == 0 {
		return domain.RerankResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, decoded.Message), http.StatusBadGateway, "upstream_error", "llm.generation_failed", http.StatusBadGateway)
	}

	rawItems := make([]openAIV1RerankItem, 0, len(decoded.Results))
	for _, item := range decoded.Results {
		rawItems = append(rawItems, openAIV1RerankItem{
			Index:          item.Index,
			RelevanceScore: item.RelevanceScore,
			Document:       item.Document,
		})
	}
	results, err := normalizeRerankResults(rawItems, len(req.Documents), topN)
	if err != nil {
		return domain.RerankResult{}, err
	}

	usage, err := parseCohereRerankUsage(decoded.Meta)
	if err != nil {
		return domain.RerankResult{}, err
	}
	return domain.RerankResult{
		Model:   model,
		Results: results,
		Usage:   usage,
	}, nil
}

func (r *ProviderRouter) rerankVoyageV1(ctx context.Context, ut upstreamTarget, model string, req domain.RerankRequest, topN int) (domain.RerankResult, error) {
	payload := voyageV1RerankRequest{
		Model:           model,
		Query:           req.Query,
		Documents:       req.Documents,
		TopK:            topN,
		ReturnDocuments: req.ReturnDocuments,
	}
	var decoded voyageV1RerankResponse
	if err := r.postRerankJSON(ctx, ut, openAIRerankEndpoint(ut.baseURL), payload, &decoded); err != nil {
		return domain.RerankResult{}, err
	}
	if strings.TrimSpace(decoded.Detail) != "" && len(decoded.Data) == 0 {
		return domain.RerankResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, decoded.Detail), http.StatusBadGateway, "upstream_error", "llm.generation_failed", http.StatusBadGateway)
	}

	rawItems := make([]openAIV1RerankItem, 0, len(decoded.Data))
	for _, item := range decoded.Data {
		rawItems = append(rawItems, openAIV1RerankItem{
			Index:          item.Index,
			RelevanceScore: item.RelevanceScore,
			Document:       item.Document,
		})
	}
	results, err := normalizeRerankResults(rawItems, len(req.Documents), topN)
	if err != nil {
		return domain.RerankResult{}, err
	}

	if decoded.Usage == nil {
		return domain.RerankResult{}, fmt.Errorf("%w: voyage rerank response missing usage", domain.ErrUsageMissing)
	}
	inTok := decoded.Usage.PromptTokens
	if inTok == 0 {
		inTok = decoded.Usage.TotalTokens
	}
	totalTok := decoded.Usage.TotalTokens
	if totalTok == 0 {
		totalTok = inTok
	}
	if inTok <= 0 && totalTok <= 0 {
		return domain.RerankResult{}, fmt.Errorf("%w: voyage rerank response returned zero usage", domain.ErrUsageMissing)
	}

	modelName := strings.TrimSpace(decoded.Model)
	if modelName == "" {
		modelName = model
	}
	return domain.RerankResult{
		Model:   modelName,
		Results: results,
		Usage: &domain.TokenUsage{
			PromptTokens:     inTok,
			CompletionTokens: 0,
			TotalTokens:      totalTok,
			InputTokens:      inTok,
			OutputTokens:     0,
		},
	}, nil
}

func (r *ProviderRouter) rerankOpenAIV1(ctx context.Context, ut upstreamTarget, model string, req domain.RerankRequest, topN int) (domain.RerankResult, error) {
	payload := openAIV1RerankRequest{
		Model:           model,
		Query:           req.Query,
		Documents:       req.Documents,
		TopN:            topN,
		ReturnDocuments: req.ReturnDocuments,
	}
	var decoded openAIV1RerankResponse
	if err := r.postRerankJSON(ctx, ut, openAIRerankEndpoint(ut.baseURL), payload, &decoded); err != nil {
		return domain.RerankResult{}, err
	}
	if decoded.Error != nil && strings.TrimSpace(decoded.Error.Message) != "" {
		return domain.RerankResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message), http.StatusBadGateway, "upstream_error", "llm.generation_failed", http.StatusBadGateway)
	}

	rawItems := decoded.Results
	if len(rawItems) == 0 {
		rawItems = decoded.Data
	}
	results, err := normalizeRerankResults(rawItems, len(req.Documents), topN)
	if err != nil {
		return domain.RerankResult{}, err
	}

	if decoded.Usage == nil {
		return domain.RerankResult{}, fmt.Errorf("%w: openai_v1 rerank response missing usage", domain.ErrUsageMissing)
	}
	inTok := decoded.Usage.PromptTokens
	if inTok == 0 {
		inTok = decoded.Usage.InputTokens
	}
	if inTok == 0 {
		inTok = decoded.Usage.TotalTokens
	}
	totalTok := decoded.Usage.TotalTokens
	if totalTok == 0 {
		totalTok = inTok
	}
	if inTok <= 0 && totalTok <= 0 {
		return domain.RerankResult{}, fmt.Errorf("%w: openai_v1 rerank response returned zero usage", domain.ErrUsageMissing)
	}

	modelName := strings.TrimSpace(decoded.Model)
	if modelName == "" {
		modelName = model
	}
	return domain.RerankResult{
		Model:   modelName,
		Results: results,
		Usage: &domain.TokenUsage{
			PromptTokens:     inTok,
			CompletionTokens: 0,
			TotalTokens:      totalTok,
			InputTokens:      inTok,
			OutputTokens:     0,
		},
	}, nil
}

func (r *ProviderRouter) postRerankJSON(ctx context.Context, ut upstreamTarget, endpoint string, payload any, out any) error {
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+ut.apiKey)

	resp, err := r.httpClient().Do(httpReq)
	if err != nil {
		return wrapUpstreamTransportError(err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return platformerr.Wrap(parseUpstreamHTTPError(resp), http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, err.Error()), http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	return nil
}

func normalizeRerankResults(items []openAIV1RerankItem, docCount, topN int) ([]domain.RerankDocumentResult, error) {
	if len(items) == 0 {
		return nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "rerank response returned no results"), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
	}
	seen := make(map[int]struct{}, len(items))
	results := make([]domain.RerankDocumentResult, 0, len(items))
	for _, item := range items {
		if item.Index < 0 || item.Index >= docCount {
			return nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("rerank result index %d out of range [0, %d)", item.Index, docCount)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		if _, dup := seen[item.Index]; dup {
			return nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("duplicate rerank result index %d", item.Index)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		if math.IsNaN(item.RelevanceScore) || math.IsInf(item.RelevanceScore, 0) {
			return nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("invalid relevance_score for index %d", item.Index)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		seen[item.Index] = struct{}{}
		docText, err := parseRerankDocumentText(item.Document)
		if err != nil {
			return nil, err
		}
		results = append(results, domain.RerankDocumentResult{
			Index:          item.Index,
			RelevanceScore: item.RelevanceScore,
			Document:       docText,
		})
	}
	sort.SliceStable(results, func(i, j int) bool {
		if results[i].RelevanceScore == results[j].RelevanceScore {
			return results[i].Index < results[j].Index
		}
		return results[i].RelevanceScore > results[j].RelevanceScore
	})
	if topN > 0 && len(results) > topN {
		results = results[:topN]
	}
	return results, nil
}

func parseRerankDocumentText(raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "", nil
	}
	if strings.HasPrefix(trimmed, "\"") {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return "", fmt.Errorf("%w: invalid rerank document string: %v", domain.ErrInvalid, err)
		}
		return text, nil
	}
	var obj struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &obj); err != nil {
		return "", fmt.Errorf("%w: invalid rerank document object: %v", domain.ErrInvalid, err)
	}
	return obj.Text, nil
}

func parseCohereRerankUsage(meta *struct {
	BilledUnits *struct {
		SearchUnits int `json:"search_units"`
		InputTokens int `json:"input_tokens"`
	} `json:"billed_units,omitempty"`
	Tokens *struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"tokens,omitempty"`
}) (*domain.TokenUsage, error) {
	if meta == nil {
		return nil, fmt.Errorf("%w: cohere_v2 rerank response missing meta", domain.ErrUsageMissing)
	}
	inTok := 0
	if meta.Tokens != nil && meta.Tokens.InputTokens > 0 {
		inTok = meta.Tokens.InputTokens
	} else if meta.BilledUnits != nil && meta.BilledUnits.InputTokens > 0 {
		inTok = meta.BilledUnits.InputTokens
	} else if meta.BilledUnits != nil && meta.BilledUnits.SearchUnits > 0 {
		inTok = meta.BilledUnits.SearchUnits
	}
	if inTok <= 0 {
		return nil, fmt.Errorf("%w: cohere_v2 rerank response missing usage tokens/billed_units", domain.ErrUsageMissing)
	}
	return &domain.TokenUsage{
		PromptTokens:     inTok,
		CompletionTokens: 0,
		TotalTokens:      inTok,
		InputTokens:      inTok,
		OutputTokens:     0,
	}, nil
}

func cohereV2RerankEndpoint(baseURL string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, "/v2/rerank") || strings.HasSuffix(base, "/rerank") {
		return base
	}
	if strings.HasSuffix(base, "/v2") {
		return base + "/rerank"
	}
	if strings.HasSuffix(base, "/v1") {
		return strings.TrimSuffix(base, "/v1") + "/v2/rerank"
	}
	return base + "/v2/rerank"
}

func openAIRerankEndpoint(baseURL string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, "/rerank") {
		return base
	}
	if strings.HasSuffix(base, "/v1") {
		return base + "/rerank"
	}
	return base + "/v1/rerank"
}
