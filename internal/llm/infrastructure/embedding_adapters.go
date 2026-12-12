package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

const (
	minEmbeddingDimension = 64
	maxEmbeddingDimension = 8192
	geminiFullDimension   = 3072
)

type openAIEmbeddingRequest struct {
	Model          string   `json:"model"`
	Input          []string `json:"input"`
	Dimensions     int      `json:"dimensions,omitempty"`
	EncodingFormat string   `json:"encoding_format,omitempty"`
}

type openAIEmbeddingResponse struct {
	Model string `json:"model"`
	Data  []struct {
		Index     int       `json:"index"`
		Embedding []float32 `json:"embedding"`
	} `json:"data"`
	Usage *struct {
		PromptTokens int `json:"prompt_tokens"`
		TotalTokens  int `json:"total_tokens"`
	} `json:"usage,omitempty"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type geminiEmbeddingFileData struct {
	MimeType string `json:"mimeType,omitempty"`
	FileURI  string `json:"fileUri"`
}

type geminiEmbeddingPart struct {
	Text       string                   `json:"text,omitempty"`
	InlineData *geminiInlineData        `json:"inlineData,omitempty"`
	FileData   *geminiEmbeddingFileData `json:"fileData,omitempty"`
}

type geminiEmbeddingContent struct {
	Parts []geminiEmbeddingPart `json:"parts"`
}

type geminiEmbedContentRequest struct {
	Model                string                 `json:"model,omitempty"`
	Content              geminiEmbeddingContent `json:"content"`
	TaskType             string                 `json:"taskType,omitempty"`
	OutputDimensionality int                    `json:"outputDimensionality,omitempty"`
}

type geminiBatchEmbedContentsRequest struct {
	Requests []geminiEmbedContentRequest `json:"requests"`
}

type geminiEmbeddingUsageMetadata struct {
	PromptTokenCount int `json:"promptTokenCount"`
	TotalTokenCount  int `json:"totalTokenCount"`
}

type geminiEmbedContentResponse struct {
	Embedding *struct {
		Values []float32 `json:"values"`
	} `json:"embedding"`
	UsageMetadata *geminiEmbeddingUsageMetadata `json:"usageMetadata,omitempty"`
	Error         *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Status  string `json:"status"`
	} `json:"error,omitempty"`
}

type geminiBatchEmbedContentsResponse struct {
	Embeddings []struct {
		Values []float32 `json:"values"`
	} `json:"embeddings"`
	UsageMetadata *geminiEmbeddingUsageMetadata `json:"usageMetadata,omitempty"`
	Error         *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Status  string `json:"status"`
	} `json:"error,omitempty"`
}

// Embeddings executes tenant-bound vectorization via OpenAI or Gemini native embedding endpoints.
// No global pool fallback, default model fallback, or empty-input vector fallback is permitted.
func (r *ProviderRouter) Embeddings(ctx context.Context, req domain.EmbeddingRequest) (result domain.EmbeddingResult, err error) {
	if r == nil {
		return domain.EmbeddingResult{}, domain.ErrProviderNotConfigured
	}
	r.mu.RLock()
	hasResolver := r.isLiveAPI || r.tenantDispatchResolver != nil || r.tenantResolver != nil
	r.mu.RUnlock()
	if !hasResolver {
		return domain.EmbeddingResult{}, domain.ErrProviderNotConfigured
	}
	if err := validateEmbeddingRequestInputs(req); err != nil {
		return domain.EmbeddingResult{}, err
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
		return domain.EmbeddingResult{}, err
	}
	if mt := strings.TrimSpace(target.ModelType); mt != "" && mt != domain.ModelTypeEmbedding {
		return domain.EmbeddingResult{}, fmt.Errorf("%w: model_type %q is not embedding", domain.ErrCapability, mt)
	}
	if req.HasVisionInput() && !embeddingTargetHasCapability(target, string(domain.CapabilityVision)) {
		return domain.EmbeddingResult{}, fmt.Errorf("%w: embedding model does not support vision inputs", domain.ErrVisionNotSupported)
	}

	expectedDim, err := resolveEmbeddingExpectedDim(req.Dimensions, target.EmbeddingDimensions)
	if err != nil {
		return domain.EmbeddingResult{}, err
	}

	protocol := normalizeProtocol(target.Protocol)
	if protocol != protocolOpenAI && protocol != protocolGemini {
		return domain.EmbeddingResult{}, fmt.Errorf("%w: embedding does not support protocol %q", domain.ErrCapability, target.Protocol)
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
		protocol:    protocol,
		leaseID:     -1,
	}

	startedAt := time.Now()
	var usage *domain.TokenUsage
	defer func() {
		r.recordUpstream(ut, err)
		inTok := 0
		if usage != nil {
			inTok = usage.InputTokens
		}
		r.recordUsage(ctx, "", req.TaskKey, model, ut, startedAt, inTok, 0, err)
	}()

	switch protocol {
	case protocolOpenAI:
		result, usage, err = r.embedOpenAI(ctx, ut, model, req, expectedDim)
	case protocolGemini:
		result, usage, err = r.embedGemini(ctx, ut, target, model, req, expectedDim)
	default:
		err = fmt.Errorf("%w: embedding does not support protocol %q", domain.ErrCapability, target.Protocol)
	}
	if err != nil {
		return domain.EmbeddingResult{}, err
	}
	if result.Usage == nil {
		result.Usage = usage
	}
	return result, nil
}

func validateEmbeddingRequestInputs(req domain.EmbeddingRequest) error {
	if len(req.Inputs) == 0 && len(req.MultimodalInputs) == 0 {
		return fmt.Errorf("%w: embedding inputs must not be empty", domain.ErrInvalid)
	}
	for i, input := range req.Inputs {
		if strings.TrimSpace(input) == "" {
			return fmt.Errorf("%w: embedding input at index %d is empty", domain.ErrInvalid, i)
		}
	}
	for i, block := range req.MultimodalInputs {
		switch block.Type {
		case domain.ContentBlockText:
			if strings.TrimSpace(block.Text) == "" {
				return fmt.Errorf("%w: multimodal text block at index %d is empty", domain.ErrInvalid, i)
			}
		case domain.ContentBlockImageBase64:
			if strings.TrimSpace(block.Data) == "" {
				return fmt.Errorf("%w: image_base64 block at index %d is empty", domain.ErrInvalid, i)
			}
		case domain.ContentBlockImageURL:
			if strings.TrimSpace(block.URL) == "" {
				return fmt.Errorf("%w: image_url block at index %d is empty", domain.ErrInvalid, i)
			}
		default:
			return fmt.Errorf("%w: unsupported multimodal block type %q", domain.ErrInvalid, block.Type)
		}
	}
	if req.Dimensions < 0 {
		return fmt.Errorf("%w: embedding dimensions must be non-negative", domain.ErrInvalid)
	}
	if enc := strings.ToLower(strings.TrimSpace(req.EncodingFormat)); enc != "" && enc != "float" {
		return fmt.Errorf("%w: unsupported encoding_format %q", domain.ErrInvalid, req.EncodingFormat)
	}
	return nil
}

func resolveEmbeddingExpectedDim(requestedDim int, modelDim *int64) (int, error) {
	if modelDim != nil {
		if *modelDim < minEmbeddingDimension || *modelDim > maxEmbeddingDimension {
			return 0, fmt.Errorf("%w: configured embedding dimensions %d out of range [%d, %d]", domain.ErrCapability, *modelDim, minEmbeddingDimension, maxEmbeddingDimension)
		}
		if requestedDim > 0 && int64(requestedDim) != *modelDim {
			return 0, fmt.Errorf("%w: requested dimensions %d does not match model dimensions %d", domain.ErrCapability, requestedDim, *modelDim)
		}
		return int(*modelDim), nil
	}
	if requestedDim > 0 {
		if requestedDim < minEmbeddingDimension || requestedDim > maxEmbeddingDimension {
			return 0, fmt.Errorf("%w: requested dimensions %d out of range [%d, %d]", domain.ErrCapability, requestedDim, minEmbeddingDimension, maxEmbeddingDimension)
		}
		return requestedDim, nil
	}
	return 0, nil
}

func (r *ProviderRouter) embedOpenAI(ctx context.Context, ut upstreamTarget, model string, req domain.EmbeddingRequest, expectedDim int) (domain.EmbeddingResult, *domain.TokenUsage, error) {
	if req.HasVisionInput() {
		return domain.EmbeddingResult{}, nil, fmt.Errorf("%w: openai embeddings does not support vision inputs", domain.ErrCapability)
	}
	textInputs := make([]string, 0, len(req.Inputs)+len(req.MultimodalInputs))
	for _, input := range req.Inputs {
		textInputs = append(textInputs, strings.TrimSpace(input))
	}
	for _, block := range req.MultimodalInputs {
		if block.Type != domain.ContentBlockText {
			return domain.EmbeddingResult{}, nil, fmt.Errorf("%w: openai embeddings supports text inputs only", domain.ErrCapability)
		}
		textInputs = append(textInputs, strings.TrimSpace(block.Text))
	}

	encodingFormat := strings.ToLower(strings.TrimSpace(req.EncodingFormat))
	if encodingFormat == "" {
		encodingFormat = "float"
	}

	payload := openAIEmbeddingRequest{
		Model:          model,
		Input:          textInputs,
		Dimensions:     expectedDim,
		EncodingFormat: encodingFormat,
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.EmbeddingResult{}, nil, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, openAIEmbeddingsEndpoint(ut.baseURL), bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.EmbeddingResult{}, nil, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+ut.apiKey)

	resp, err := r.httpClient().Do(httpReq)
	if err != nil {
		return domain.EmbeddingResult{}, nil, wrapUpstreamTransportError(err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return domain.EmbeddingResult{}, nil, platformerr.Wrap(parseUpstreamHTTPError(resp), http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded openAIEmbeddingResponse
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, err.Error()), http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	if decoded.Error != nil && strings.TrimSpace(decoded.Error.Message) != "" {
		return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message), http.StatusBadGateway, "upstream_error", "llm.generation_failed", http.StatusBadGateway)
	}

	vectors := make([][]float32, len(textInputs))
	seen := make([]bool, len(textInputs))
	for _, item := range decoded.Data {
		if item.Index < 0 || item.Index >= len(vectors) {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("embedding index %d out of range [0, %d)", item.Index, len(vectors))), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		if seen[item.Index] {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("duplicate embedding index %d", item.Index)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		seen[item.Index] = true
		vectors[item.Index] = item.Embedding
	}
	for i, vec := range vectors {
		if !seen[i] || len(vec) == 0 {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("missing embedding vector at index %d", i)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		if expectedDim > 0 && len(vec) != expectedDim {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("embedding dimension mismatch at index %d: expected %d, got %d", i, expectedDim, len(vec))), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
	}

	if decoded.Usage == nil {
		return domain.EmbeddingResult{}, nil, fmt.Errorf("%w: openai embeddings response missing usage", domain.ErrUsageMissing)
	}
	promptTokens := decoded.Usage.PromptTokens
	if promptTokens == 0 && decoded.Usage.TotalTokens > 0 {
		promptTokens = decoded.Usage.TotalTokens
	}
	totalTokens := decoded.Usage.TotalTokens
	if totalTokens == 0 {
		totalTokens = promptTokens
	}
	if promptTokens <= 0 && totalTokens <= 0 {
		return domain.EmbeddingResult{}, nil, fmt.Errorf("%w: openai embeddings response returned zero usage", domain.ErrUsageMissing)
	}

	modelName := strings.TrimSpace(decoded.Model)
	if modelName == "" {
		modelName = model
	}
	usage := &domain.TokenUsage{
		PromptTokens:     promptTokens,
		CompletionTokens: 0,
		TotalTokens:      totalTokens,
		InputTokens:      promptTokens,
		OutputTokens:     0,
	}
	return domain.EmbeddingResult{Model: modelName, Vectors: vectors}, usage, nil
}

func (r *ProviderRouter) embedGemini(ctx context.Context, ut upstreamTarget, target TenantChannelTarget, model string, req domain.EmbeddingRequest, expectedDim int) (domain.EmbeddingResult, *domain.TokenUsage, error) {
	if len(req.Inputs) > 1 && len(req.MultimodalInputs) > 0 {
		return domain.EmbeddingResult{}, nil, fmt.Errorf("%w: multimodal_inputs cannot be combined with multiple text inputs", domain.ErrInvalid)
	}

	supportsTaskType, _ := embeddingTargetMetadataBool(target.Metadata, "supports_task_type")
	taskType := ""
	if supportsTaskType && strings.TrimSpace(req.TaskType) != "" {
		taskType = strings.TrimSpace(req.TaskType)
	}

	isBatch := len(req.Inputs) > 1 && len(req.MultimodalInputs) == 0
	var (
		endpoint  string
		bodyBytes []byte
		err       error
	)
	if !isBatch {
		parts := make([]geminiEmbeddingPart, 0, len(req.Inputs)+len(req.MultimodalInputs))
		if len(req.Inputs) == 1 {
			parts = append(parts, geminiEmbeddingPart{Text: strings.TrimSpace(req.Inputs[0])})
		}
		for _, block := range req.MultimodalInputs {
			part, convErr := toGeminiEmbeddingPart(block)
			if convErr != nil {
				return domain.EmbeddingResult{}, nil, convErr
			}
			parts = append(parts, part)
		}
		payload := geminiEmbedContentRequest{
			Content:              geminiEmbeddingContent{Parts: parts},
			TaskType:             taskType,
			OutputDimensionality: expectedDim,
		}
		bodyBytes, err = json.Marshal(payload)
		endpoint = geminiEmbeddingsEndpoint(ut.baseURL, model, ":embedContent")
	} else {
		modelResource := "models/" + strings.TrimPrefix(model, "models/")
		requests := make([]geminiEmbedContentRequest, 0, len(req.Inputs))
		for _, text := range req.Inputs {
			requests = append(requests, geminiEmbedContentRequest{
				Model:                modelResource,
				Content:              geminiEmbeddingContent{Parts: []geminiEmbeddingPart{{Text: strings.TrimSpace(text)}}},
				TaskType:             taskType,
				OutputDimensionality: expectedDim,
			})
		}
		bodyBytes, err = json.Marshal(geminiBatchEmbedContentsRequest{Requests: requests})
		endpoint = geminiEmbeddingsEndpoint(ut.baseURL, model, ":batchEmbedContents")
	}
	if err != nil {
		return domain.EmbeddingResult{}, nil, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.EmbeddingResult{}, nil, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", ut.apiKey)

	resp, err := r.httpClient().Do(httpReq)
	if err != nil {
		return domain.EmbeddingResult{}, nil, wrapUpstreamTransportError(err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return domain.EmbeddingResult{}, nil, platformerr.Wrap(parseUpstreamHTTPError(resp), http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var (
		vectors   [][]float32
		usageMeta *geminiEmbeddingUsageMetadata
	)
	if !isBatch {
		var decoded geminiEmbedContentResponse
		if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, err.Error()), http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
		}
		if decoded.Error != nil && strings.TrimSpace(decoded.Error.Message) != "" {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message), http.StatusBadGateway, "upstream_error", "llm.generation_failed", http.StatusBadGateway)
		}
		if decoded.Embedding == nil || len(decoded.Embedding.Values) == 0 {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "gemini embedContent returned empty vector"), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		vectors = [][]float32{decoded.Embedding.Values}
		usageMeta = decoded.UsageMetadata
	} else {
		var decoded geminiBatchEmbedContentsResponse
		if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, err.Error()), http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
		}
		if decoded.Error != nil && strings.TrimSpace(decoded.Error.Message) != "" {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message), http.StatusBadGateway, "upstream_error", "llm.generation_failed", http.StatusBadGateway)
		}
		if len(decoded.Embeddings) != len(req.Inputs) {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("gemini batchEmbedContents returned %d vectors for %d inputs", len(decoded.Embeddings), len(req.Inputs))), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		vectors = make([][]float32, len(decoded.Embeddings))
		for i, item := range decoded.Embeddings {
			if len(item.Values) == 0 {
				return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("gemini batchEmbedContents returned empty vector at index %d", i)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
			}
			vectors[i] = item.Values
		}
		usageMeta = decoded.UsageMetadata
	}

	requiresL2Norm, _ := embeddingTargetMetadataBool(target.Metadata, "requires_l2_norm")
	for i, vec := range vectors {
		if expectedDim > 0 && len(vec) != expectedDim {
			return domain.EmbeddingResult{}, nil, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("embedding dimension mismatch at index %d: expected %d, got %d", i, expectedDim, len(vec))), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		dim := expectedDim
		if dim == 0 {
			dim = len(vec)
		}
		if requiresL2Norm && dim < geminiFullDimension {
			normVec, normErr := normalizeL2(vec)
			if normErr != nil {
				return domain.EmbeddingResult{}, nil, normErr
			}
			vectors[i] = normVec
		}
	}

	usage, err := resolveGeminiEmbeddingUsage(target.Metadata, req, usageMeta)
	if err != nil {
		return domain.EmbeddingResult{}, nil, err
	}

	return domain.EmbeddingResult{Model: model, Vectors: vectors}, usage, nil
}

func resolveGeminiEmbeddingUsage(metadata map[string]any, req domain.EmbeddingRequest, meta *geminiEmbeddingUsageMetadata) (*domain.TokenUsage, error) {
	if meta != nil && (meta.PromptTokenCount > 0 || meta.TotalTokenCount > 0) {
		promptTokens := meta.PromptTokenCount
		if promptTokens == 0 {
			promptTokens = meta.TotalTokenCount
		}
		totalTokens := meta.TotalTokenCount
		if totalTokens == 0 {
			totalTokens = promptTokens
		}
		return &domain.TokenUsage{
			PromptTokens:     promptTokens,
			CompletionTokens: 0,
			TotalTokens:      totalTokens,
			InputTokens:      promptTokens,
			OutputTokens:     0,
			Estimated:        false,
		}, nil
	}

	requireUpstream, _ := embeddingTargetMetadataBool(metadata, "require_upstream_usage")
	if requireUpstream {
		return nil, fmt.Errorf("%w: gemini embeddings response missing usageMetadata", domain.ErrUsageMissing)
	}

	est, err := domain.EstimateEmbeddingInputTokens(domain.ProtocolGemini, req)
	if err != nil || est <= 0 {
		return nil, fmt.Errorf("%w: gemini embeddings usage unavailable: %v", domain.ErrUsageMissing, err)
	}
	return &domain.TokenUsage{
		PromptTokens:     int(est),
		CompletionTokens: 0,
		TotalTokens:      int(est),
		InputTokens:      int(est),
		OutputTokens:     0,
		Estimated:        true,
	}, nil
}

func toGeminiEmbeddingPart(block domain.ContentBlock) (geminiEmbeddingPart, error) {
	switch block.Type {
	case domain.ContentBlockText:
		return geminiEmbeddingPart{Text: strings.TrimSpace(block.Text)}, nil
	case domain.ContentBlockImageBase64:
		mimeType, data, err := parseInlineImagePayload(block.MimeType, block.Data)
		if err != nil {
			return geminiEmbeddingPart{}, err
		}
		return geminiEmbeddingPart{
			InlineData: &geminiInlineData{MimeType: mimeType, Data: data},
		}, nil
	case domain.ContentBlockImageURL:
		rawURL := strings.TrimSpace(block.URL)
		if strings.HasPrefix(strings.ToLower(rawURL), "data:") {
			mimeType, data, err := parseInlineImagePayload(block.MimeType, rawURL)
			if err != nil {
				return geminiEmbeddingPart{}, err
			}
			return geminiEmbeddingPart{
				InlineData: &geminiInlineData{MimeType: mimeType, Data: data},
			}, nil
		}
		if rawURL == "" {
			return geminiEmbeddingPart{}, fmt.Errorf("%w: image_url is empty", domain.ErrInvalid)
		}
		return geminiEmbeddingPart{
			FileData: &geminiEmbeddingFileData{
				MimeType: strings.TrimSpace(block.MimeType),
				FileURI:  rawURL,
			},
		}, nil
	default:
		return geminiEmbeddingPart{}, fmt.Errorf("%w: unsupported content block type %q", domain.ErrInvalid, block.Type)
	}
}

func parseInlineImagePayload(mimeType, raw string) (string, string, error) {
	trimmed := strings.TrimSpace(raw)
	resolvedMime := strings.TrimSpace(mimeType)
	if strings.HasPrefix(strings.ToLower(trimmed), "data:") {
		comma := strings.IndexByte(trimmed, ',')
		if comma < 0 {
			return "", "", fmt.Errorf("%w: malformed image data URI", domain.ErrInvalid)
		}
		header := trimmed[len("data:"):comma]
		if semi := strings.IndexByte(header, ';'); semi >= 0 {
			if resolvedMime == "" {
				resolvedMime = strings.TrimSpace(header[:semi])
			}
		}
		trimmed = strings.TrimSpace(trimmed[comma+1:])
	}
	if trimmed == "" {
		return "", "", fmt.Errorf("%w: empty base64 image payload", domain.ErrInvalid)
	}
	if resolvedMime == "" {
		return "", "", fmt.Errorf("%w: image mime_type is required", domain.ErrInvalid)
	}
	return resolvedMime, trimmed, nil
}

func normalizeL2(vec []float32) ([]float32, error) {
	var sumSq float64
	for _, v := range vec {
		f := float64(v)
		sumSq += f * f
	}
	norm := math.Sqrt(sumSq)
	if norm == 0 || math.IsNaN(norm) || math.IsInf(norm, 0) {
		return nil, fmt.Errorf("%w: cannot L2-normalize zero or invalid embedding vector", domain.ErrInvalid)
	}
	out := make([]float32, len(vec))
	for i, v := range vec {
		out[i] = float32(float64(v) / norm)
	}
	return out, nil
}

func openAIEmbeddingsEndpoint(baseURL string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, "/embeddings") {
		return base
	}
	if strings.HasSuffix(base, "/v1") {
		return base + "/embeddings"
	}
	return base + "/v1/embeddings"
}

func geminiEmbeddingsEndpoint(baseURL, model, action string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	base = strings.TrimSuffix(base, "/interactions")
	base = strings.TrimRight(base, "/")
	prefix := ""
	if !strings.HasSuffix(base, "/v1beta") && !strings.HasSuffix(base, "/v1") {
		prefix = "/v1beta"
	}
	modelPath := strings.TrimPrefix(model, "models/")
	return fmt.Sprintf("%s%s/models/%s%s", base, prefix, url.PathEscape(modelPath), action)
}

type nonChatTargetRequest struct {
	TenantID        string
	ModelID         string
	PolicyVersionID string
	ExecutionKey    string
	Model           string
	TaskKey         string
}

func (r *ProviderRouter) resolveTenantTargetForNonChat(ctx context.Context, req nonChatTargetRequest) (TenantChannelTarget, string, error) {
	r.mu.RLock()
	dispatchResolver := r.tenantDispatchResolver
	tenantResolver := r.tenantResolver
	r.mu.RUnlock()

	var (
		resolved TenantChannelTarget
		err      error
	)
	switch {
	case dispatchResolver != nil:
		chatReq := domain.TextGenerationRequest{
			TenantID:        req.TenantID,
			ModelID:         req.ModelID,
			PolicyVersionID: req.PolicyVersionID,
			ExecutionKey:    req.ExecutionKey,
			Model:           req.Model,
			TaskKey:         req.TaskKey,
			Dispatch:        domain.GatewayDispatchFromContext(ctx),
		}
		resolved, err = dispatchResolver(ctx, chatReq)
		if err != nil {
			return TenantChannelTarget{}, "", err
		}
	case tenantResolver != nil:
		if strings.TrimSpace(req.TenantID) == "" || strings.TrimSpace(req.ModelID) == "" {
			return TenantChannelTarget{}, "", fmt.Errorf("%w: tenant_id and model_id are required", domain.ErrInvalid)
		}
		resolved, err = tenantResolver(ctx, req.TenantID, req.ModelID)
		if err != nil {
			return TenantChannelTarget{}, "", err
		}
	default:
		return TenantChannelTarget{}, "", domain.ErrProviderNotConfigured
	}

	if strings.TrimSpace(resolved.BaseURL) == "" || strings.TrimSpace(resolved.APIKey) == "" || strings.TrimSpace(resolved.Protocol) == "" {
		return TenantChannelTarget{}, "", fmt.Errorf("%w: tenant channel route incomplete", domain.ErrChannelUnavailable)
	}
	model := strings.TrimSpace(resolved.UpstreamModel)
	if model == "" {
		model = strings.TrimSpace(req.Model)
	}
	if model == "" {
		return TenantChannelTarget{}, "", fmt.Errorf("%w: model is required", domain.ErrInvalid)
	}
	return resolved, model, nil
}

var defaultEmbeddingHTTPClient = &http.Client{
	Timeout:       60 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
}

func (r *ProviderRouter) httpClient() *http.Client {
	if r != nil && r.client != nil {
		return r.client
	}
	return defaultEmbeddingHTTPClient
}

func embeddingTargetHasCapability(target TenantChannelTarget, cap string) bool {
	want := strings.ToLower(strings.TrimSpace(cap))
	if want == "" {
		return false
	}
	for _, c := range target.Capabilities {
		if strings.EqualFold(strings.TrimSpace(c), want) {
			return true
		}
	}
	return false
}

func embeddingTargetMetadataString(meta map[string]any, key string) string {
	if len(meta) == 0 {
		return ""
	}
	v, ok := meta[key]
	if !ok || v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		return ""
	}
	return strings.TrimSpace(s)
}

func embeddingTargetMetadataBool(meta map[string]any, key string) (bool, bool) {
	if len(meta) == 0 {
		return false, false
	}
	v, ok := meta[key]
	if !ok || v == nil {
		return false, false
	}
	b, ok := v.(bool)
	return b, ok
}
