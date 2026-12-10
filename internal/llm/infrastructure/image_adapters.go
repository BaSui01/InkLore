package infrastructure

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

type openAIImageGenerateRequest struct {
	Model             string `json:"model"`
	Prompt            string `json:"prompt"`
	N                 int    `json:"n,omitempty"`
	Size              string `json:"size,omitempty"`
	Quality           string `json:"quality,omitempty"`
	Background        string `json:"background,omitempty"`
	Moderation        string `json:"moderation,omitempty"`
	OutputFormat      string `json:"output_format,omitempty"`
	OutputCompression *int   `json:"output_compression,omitempty"`
}

type openAIImageUsagePayload struct {
	InputTokens        int `json:"input_tokens"`
	OutputTokens       int `json:"output_tokens"`
	TotalTokens        int `json:"total_tokens"`
	InputTokensDetails *struct {
		TextTokens  int `json:"text_tokens"`
		ImageTokens int `json:"image_tokens"`
	} `json:"input_tokens_details,omitempty"`
	OutputTokensDetails *struct {
		TextTokens  int `json:"text_tokens"`
		ImageTokens int `json:"image_tokens"`
	} `json:"output_tokens_details,omitempty"`
}

type openAIImageResponse struct {
	Created int64 `json:"created"`
	Data    []struct {
		B64JSON       string `json:"b64_json,omitempty"`
		URL           string `json:"url,omitempty"`
		RevisedPrompt string `json:"revised_prompt,omitempty"`
	} `json:"data"`
	Usage *openAIImageUsagePayload `json:"usage,omitempty"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type geminiImageConfig struct {
	AspectRatio string `json:"aspectRatio,omitempty"`
	ImageSize   string `json:"imageSize,omitempty"`
}

type geminiImageGenerateRequest struct {
	Contents []struct {
		Role  string       `json:"role,omitempty"`
		Parts []geminiPart `json:"parts"`
	} `json:"contents"`
	GenerationConfig struct {
		ResponseModalities []string           `json:"responseModalities,omitempty"`
		ResponseMimeType   string             `json:"responseMimeType,omitempty"`
		NumberOfCandidates int                `json:"numberOfCandidates,omitempty"`
		Temperature        *float64           `json:"temperature,omitempty"`
		ImageConfig        *geminiImageConfig `json:"imageConfig,omitempty"`
	} `json:"generationConfig,omitempty"`
	SafetySettings []geminiSafetySetting `json:"safetySettings,omitempty"`
}

type geminiModalityTokenCount struct {
	Modality   string `json:"modality"`
	TokenCount int    `json:"tokenCount"`
}

type geminiImageUsageMetadata struct {
	PromptTokenCount        int                        `json:"promptTokenCount"`
	CandidatesTokenCount    int                        `json:"candidatesTokenCount"`
	TotalTokenCount         int                        `json:"totalTokenCount"`
	ThoughtsTokenCount      int                        `json:"thoughtsTokenCount,omitempty"`
	PromptTokensDetails     []geminiModalityTokenCount `json:"promptTokensDetails,omitempty"`
	CandidatesTokensDetails []geminiModalityTokenCount `json:"candidatesTokensDetails,omitempty"`
}

func normalizeImageFormat(raw string) string {
	v := strings.ToLower(strings.TrimSpace(raw))
	v = strings.TrimPrefix(v, "image/")
	if v == "jpg" {
		return "jpeg"
	}
	if v == "svg+xml" {
		return "svg"
	}
	return v
}

func mimeTypeForImageFormat(format string) string {
	switch normalizeImageFormat(format) {
	case "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	default:
		return "image/png"
	}
}

// resolveTenantTarget resolves an upstream channel strictly via tenantDispatchResolver
// or tenantResolver with zero environment fallback.
func (r *ProviderRouter) resolveTenantTarget(ctx context.Context, tenantID, modelID, policyVersionID, modelName, taskKey, requestID string) (TenantChannelTarget, string, error) {
	if r == nil || (!r.isLiveAPI && r.tenantDispatchResolver == nil && r.tenantResolver == nil) {
		return TenantChannelTarget{}, "", domain.ErrProviderNotConfigured
	}

	var resolved TenantChannelTarget
	var err error
	if r.tenantDispatchResolver != nil {
		dispatch := domain.GatewayDispatchFromContext(ctx)
		resolved, err = r.tenantDispatchResolver(ctx, domain.TextGenerationRequest{
			TenantID:        strings.TrimSpace(tenantID),
			ModelID:         strings.TrimSpace(modelID),
			PolicyVersionID: strings.TrimSpace(policyVersionID),
			Model:           strings.TrimSpace(modelName),
			TaskKey:         strings.TrimSpace(taskKey),
			RequestID:       strings.TrimSpace(requestID),
			Dispatch:        dispatch,
		})
		if err != nil {
			return TenantChannelTarget{}, "", err
		}
	} else if r.tenantResolver != nil {
		if strings.TrimSpace(tenantID) == "" || strings.TrimSpace(modelID) == "" {
			return TenantChannelTarget{}, "", domain.ErrChannelUnavailable
		}
		resolved, err = r.tenantResolver(ctx, strings.TrimSpace(tenantID), strings.TrimSpace(modelID))
		if err != nil {
			return TenantChannelTarget{}, "", err
		}
	} else {
		return TenantChannelTarget{}, "", domain.ErrChannelUnavailable
	}

	resolved.BaseURL = strings.TrimRight(strings.TrimSpace(resolved.BaseURL), "/")
	resolved.Protocol = strings.ToLower(strings.TrimSpace(resolved.Protocol))
	if resolved.BaseURL == "" || strings.TrimSpace(resolved.APIKey) == "" || resolved.Protocol == "" {
		return TenantChannelTarget{}, "", domain.ErrChannelUnavailable
	}
	model := strings.TrimSpace(resolved.UpstreamModel)
	if model == "" {
		model = strings.TrimSpace(modelName)
	}
	if model == "" {
		return TenantChannelTarget{}, "", domain.ErrChannelUnavailable
	}
	return resolved, model, nil
}

// toUpstreamTarget adapts a TenantChannelTarget for ProviderRouter helpers.
func toUpstreamTarget(target TenantChannelTarget) upstreamTarget {
	modelKey := strings.TrimSpace(target.ModelID)
	if modelKey == "" {
		modelKey = strings.TrimSpace(target.UpstreamModel)
	}
	return upstreamTarget{
		baseURL:     target.BaseURL,
		apiKey:      target.APIKey,
		tenantID:    target.TenantID,
		protocol:    target.Protocol,
		channel:     target.ChannelID,
		channelUUID: target.ChannelID,
		keyUUID:     target.KeyID,
		model:       modelKey,
		modelType:   target.ModelType,
		leaseID:     -1,
	}
}

// GenerateImage executes text-to-image and image-to-image generation strictly by
// (target.Protocol, target.Metadata["image_api_mode"]) with zero model-name guessing.
func (r *ProviderRouter) GenerateImage(ctx context.Context, req domain.ImageGenerationRequest) (resp domain.ImageGenerationResponse, err error) {
	if r == nil || (!r.isLiveAPI && r.tenantDispatchResolver == nil && r.tenantResolver == nil) {
		return domain.ImageGenerationResponse{}, domain.ErrProviderNotConfigured
	}
	if strings.TrimSpace(req.Model) == "" && strings.TrimSpace(req.ModelID) == "" {
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadRequest, "llm_model_required", "llm.invalid_request")
	}
	if strings.TrimSpace(req.Prompt) == "" {
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadRequest, "llm_prompt_required", "llm.invalid_request")
	}

	target, model, err := r.resolveTenantTarget(ctx, req.TenantID, req.ModelID, req.PolicyVersionID, req.Model, req.TaskKey, req.RequestID)
	if err != nil {
		return domain.ImageGenerationResponse{}, err
	}
	if target.ModelType != "" && !strings.EqualFold(strings.TrimSpace(target.ModelType), domain.ModelTypeImage) {
		return domain.ImageGenerationResponse{}, domain.ErrCapability
	}
	if req.HasVisionInput() && !targetHasCapability(target.Capabilities, string(domain.CapabilityVision)) {
		return domain.ImageGenerationResponse{}, domain.ErrVisionNotSupported
	}
	if strings.EqualFold(strings.TrimSpace(req.Mode), "image_to_image") && !req.HasVisionInput() {
		return domain.ImageGenerationResponse{}, domain.ErrInvalid
	}

	format := normalizeImageFormat(req.OutputFormat)
	if format == "svg" {
		return domain.ImageGenerationResponse{}, domain.ErrCapability
	}
	if strings.EqualFold(strings.TrimSpace(req.Background), "transparent") && format == "jpeg" {
		return domain.ImageGenerationResponse{}, domain.ErrCapability
	}

	startedAt := time.Now()
	upstream := toUpstreamTarget(target)
	defer func() {
		inTok, outTok := 0, 0
		if err == nil && resp.Usage != nil {
			inTok = resp.Usage.InputTokens
			if inTok == 0 {
				inTok = resp.Usage.PromptTokens
			}
			outTok = resp.Usage.OutputTokens
			if outTok == 0 {
				outTok = resp.Usage.CompletionTokens
			}
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, upstream, startedAt, inTok, outTok, err)
	}()

	mode := strings.ToLower(strings.TrimSpace(metadataString(target.Metadata, "image_api_mode")))
	switch target.Protocol {
	case domain.ProtocolOpenAI:
		switch mode {
		case "", "openai_images":
			return r.generateImageOpenAI(ctx, target, req, model)
		case "responses_tool":
			return r.generateImageResponsesTool(ctx, target, req, model)
		default:
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
	case domain.ProtocolResponses:
		switch mode {
		case "", "responses_tool":
			return r.generateImageResponsesTool(ctx, target, req, model)
		default:
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
	case domain.ProtocolGemini, domain.ProtocolInteractions:
		switch mode {
		case "", "gemini_content":
			if format == "gif" {
				return domain.ImageGenerationResponse{}, domain.ErrCapability
			}
			return r.generateImageGeminiContent(ctx, target, req, model)
		case "gemini_predict":
			if format == "gif" {
				return domain.ImageGenerationResponse{}, domain.ErrCapability
			}
			return r.generateImageGeminiPredict(ctx, target, req, model)
		default:
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
	default:
		return domain.ImageGenerationResponse{}, domain.ErrCapability
	}
}

func (r *ProviderRouter) generateImageOpenAI(ctx context.Context, target TenantChannelTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	n := req.N
	if n <= 0 {
		n = 1
	}
	if req.HasVisionInput() {
		if req.ReferenceStrength != nil {
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
		return r.generateImageOpenAIEdit(ctx, target, req, model, n)
	}

	payload := openAIImageGenerateRequest{
		Model:             model,
		Prompt:            req.Prompt,
		N:                 n,
		Size:              strings.TrimSpace(req.Size),
		Quality:           strings.TrimSpace(req.Quality),
		Background:        strings.TrimSpace(req.Background),
		Moderation:        strings.TrimSpace(req.Moderation),
		OutputCompression: req.OutputCompression,
	}
	if format := normalizeImageFormat(req.OutputFormat); format != "" {
		switch format {
		case "png", "jpeg", "webp", "gif":
			payload.OutputFormat = format
		default:
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	reqURL := openAIImageEndpoint(target.BaseURL, "/images/generations")
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, reqURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+target.APIKey)

	upstream := toUpstreamTarget(target)
	resp, err := r.client.Do(httpReq)
	if err != nil {
		wrapped := wrapUpstreamTransportError(err)
		r.recordUpstream(upstream, wrapped)
		return domain.ImageGenerationResponse{}, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(upstream, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusBadGateway, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded openAIImageResponse
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		decodeErr := newUpstreamStatusError(http.StatusBadGateway, err.Error())
		r.recordUpstream(upstream, decodeErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(decodeErr, http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		err := newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message)
		r.recordUpstream(upstream, err)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(err, http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	if len(decoded.Data) == 0 {
		noImgErr := newUpstreamStatusError(http.StatusBadGateway, "OpenAI images endpoint did not return any image")
		r.recordUpstream(upstream, noImgErr)
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_no_image", "OpenAI images endpoint did not return any image")
	}

	images := make([]domain.GeneratedImage, 0, len(decoded.Data))
	mimeType := mimeTypeForImageFormat(req.OutputFormat)
	for _, item := range decoded.Data {
		images = append(images, domain.GeneratedImage{
			B64JSON:       item.B64JSON,
			URL:           item.URL,
			RevisedPrompt: item.RevisedPrompt,
			MimeType:      mimeType,
		})
	}

	r.recordUpstream(upstream, nil)
	return domain.ImageGenerationResponse{
		Images: images,
		Usage:  mapOpenAIImageUsage(decoded.Usage, true),
	}, nil
}

// generateImageOpenAIEdit sends real image data to the official multipart /images/edits endpoint.
func (r *ProviderRouter) generateImageOpenAIEdit(ctx context.Context, target TenantChannelTarget, req domain.ImageGenerationRequest, model string, n int) (domain.ImageGenerationResponse, error) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)

	fields := map[string]string{"model": model, "prompt": req.Prompt}
	if n > 0 {
		fields["n"] = fmt.Sprintf("%d", n)
	}
	if value := strings.TrimSpace(req.Size); value != "" {
		fields["size"] = value
	}
	if value := strings.TrimSpace(req.Quality); value != "" {
		fields["quality"] = value
	}
	if value := strings.TrimSpace(req.Background); value != "" {
		fields["background"] = value
	}
	if value := strings.TrimSpace(req.InputFidelity); value != "" {
		fields["input_fidelity"] = value
	}
	if req.OutputCompression != nil {
		fields["output_compression"] = fmt.Sprintf("%d", *req.OutputCompression)
	}
	if format := normalizeImageFormat(req.OutputFormat); format != "" {
		switch format {
		case "png", "jpeg", "webp", "gif":
			fields["output_format"] = format
		default:
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
	}

	for key, value := range fields {
		if err := writer.WriteField(key, value); err != nil {
			return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
		}
	}

	refs, err := collectImageEditReferences(req)
	if err != nil {
		return domain.ImageGenerationResponse{}, err
	}
	for index, ref := range refs {
		header := make(textproto.MIMEHeader)
		header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="image[]"; filename="reference-%d%s"`, index+1, imageFilenameExtension(ref.mimeType)))
		header.Set("Content-Type", ref.mimeType)
		part, err := writer.CreatePart(header)
		if err != nil {
			return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
		}
		if _, err = part.Write(ref.data); err != nil {
			return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
		}
	}
	if err := writer.Close(); err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, openAIImageEndpoint(target.BaseURL, "/images/edits"), &body)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", writer.FormDataContentType())
	httpReq.Header.Set("Authorization", "Bearer "+target.APIKey)

	upstream := toUpstreamTarget(target)
	resp, err := r.client.Do(httpReq)
	if err != nil {
		wrapped := wrapUpstreamTransportError(err)
		r.recordUpstream(upstream, wrapped)
		return domain.ImageGenerationResponse{}, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(upstream, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusBadGateway, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded openAIImageResponse
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		decodeErr := newUpstreamStatusError(http.StatusBadGateway, err.Error())
		r.recordUpstream(upstream, decodeErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(decodeErr, http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		err := newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message)
		r.recordUpstream(upstream, err)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(err, http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	if len(decoded.Data) == 0 {
		noImgErr := newUpstreamStatusError(http.StatusBadGateway, "OpenAI images edit endpoint did not return any image")
		r.recordUpstream(upstream, noImgErr)
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_no_image", "OpenAI images edit endpoint did not return any image")
	}

	images := make([]domain.GeneratedImage, 0, len(decoded.Data))
	mimeType := mimeTypeForImageFormat(req.OutputFormat)
	for _, item := range decoded.Data {
		images = append(images, domain.GeneratedImage{
			B64JSON:       item.B64JSON,
			URL:           item.URL,
			RevisedPrompt: item.RevisedPrompt,
			MimeType:      mimeType,
		})
	}
	r.recordUpstream(upstream, nil)
	return domain.ImageGenerationResponse{
		Images: images,
		Usage:  mapOpenAIImageUsage(decoded.Usage, true),
	}, nil
}

func (r *ProviderRouter) generateImageResponsesTool(ctx context.Context, target TenantChannelTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	toolDef := map[string]any{
		"type": "image_generation",
	}
	if value := strings.TrimSpace(req.Size); value != "" {
		toolDef["size"] = value
	}
	if value := strings.TrimSpace(req.Quality); value != "" {
		toolDef["quality"] = value
	}
	if format := normalizeImageFormat(req.OutputFormat); format != "" {
		switch format {
		case "png", "jpeg", "webp":
			toolDef["output_format"] = format
		default:
			return domain.ImageGenerationResponse{}, domain.ErrCapability
		}
	}
	if value := strings.TrimSpace(req.Background); value != "" {
		toolDef["background"] = value
	}
	if value := strings.TrimSpace(req.Moderation); value != "" {
		toolDef["moderation"] = value
	}
	if value := strings.TrimSpace(req.InputFidelity); value != "" {
		toolDef["input_fidelity"] = value
	}
	if req.OutputCompression != nil {
		toolDef["output_compression"] = *req.OutputCompression
	}

	var input any = req.Prompt
	if req.HasVisionInput() {
		parts := []map[string]any{
			{"type": "input_text", "text": req.Prompt},
		}
		for _, media := range req.ReferenceMedia {
			imgURL := binaryMediaImageURL(media)
			if imgURL == "" {
				return domain.ImageGenerationResponse{}, domain.ErrInvalid
			}
			item := map[string]any{
				"type":      "input_image",
				"image_url": imgURL,
			}
			if detail := strings.TrimSpace(media.Detail); detail != "" {
				item["detail"] = detail
			}
			parts = append(parts, item)
		}
		for _, raw := range req.ReferenceImages {
			imgURL := referenceStringImageURL(raw)
			if imgURL == "" {
				return domain.ImageGenerationResponse{}, domain.ErrInvalid
			}
			parts = append(parts, map[string]any{
				"type":      "input_image",
				"image_url": imgURL,
			})
		}
		input = []map[string]any{
			{"role": "user", "content": parts},
		}
	}

	payload := map[string]any{
		"model":       model,
		"input":       input,
		"tools":       []map[string]any{toolDef},
		"tool_choice": map[string]any{"type": "image_generation"},
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	endpoint := openAIImageEndpoint(target.BaseURL, "/responses")
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+target.APIKey)

	upstream := toUpstreamTarget(target)
	resp, err := r.client.Do(httpReq)
	if err != nil {
		wrapped := wrapUpstreamTransportError(err)
		r.recordUpstream(upstream, wrapped)
		return domain.ImageGenerationResponse{}, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(upstream, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusBadGateway, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded struct {
		ID     string `json:"id"`
		Model  string `json:"model"`
		Output []struct {
			Type          string `json:"type"`
			Status        string `json:"status,omitempty"`
			Result        string `json:"result,omitempty"`
			RevisedPrompt string `json:"revised_prompt,omitempty"`
			OutputFormat  string `json:"output_format,omitempty"`
		} `json:"output"`
		Usage *struct {
			InputTokens        int `json:"input_tokens"`
			OutputTokens       int `json:"output_tokens"`
			TotalTokens        int `json:"total_tokens"`
			InputTokensDetails *struct {
				CachedTokens int `json:"cached_tokens"`
				TextTokens   int `json:"text_tokens"`
				ImageTokens  int `json:"image_tokens"`
			} `json:"input_tokens_details,omitempty"`
			InputTokenDetails *struct {
				CachedTokens int `json:"cached_tokens"`
				TextTokens   int `json:"text_tokens"`
				ImageTokens  int `json:"image_tokens"`
			} `json:"input_token_details,omitempty"`
			OutputTokensDetails *struct {
				ReasoningTokens int `json:"reasoning_tokens"`
				TextTokens      int `json:"text_tokens"`
				ImageTokens     int `json:"image_tokens"`
			} `json:"output_tokens_details,omitempty"`
			OutputTokenDetails *struct {
				ReasoningTokens int `json:"reasoning_tokens"`
				TextTokens      int `json:"text_tokens"`
				ImageTokens     int `json:"image_tokens"`
			} `json:"output_token_details,omitempty"`
		} `json:"usage,omitempty"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		decodeErr := newUpstreamStatusError(http.StatusBadGateway, err.Error())
		r.recordUpstream(upstream, decodeErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(decodeErr, http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		err := newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message)
		r.recordUpstream(upstream, err)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(err, http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	defaultMime := mimeTypeForImageFormat(req.OutputFormat)
	images := make([]domain.GeneratedImage, 0)
	for _, item := range decoded.Output {
		if item.Type != "image_generation_call" || strings.TrimSpace(item.Result) == "" {
			continue
		}
		mime := defaultMime
		if item.OutputFormat != "" {
			mime = mimeTypeForImageFormat(item.OutputFormat)
		}
		images = append(images, domain.GeneratedImage{
			B64JSON:       item.Result,
			RevisedPrompt: item.RevisedPrompt,
			MimeType:      mime,
		})
	}
	if len(images) == 0 {
		noImgErr := newUpstreamStatusError(http.StatusBadGateway, "Responses API did not return any image_generation_call output")
		r.recordUpstream(upstream, noImgErr)
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_no_image", "Responses API did not return any image_generation_call output")
	}

	var usage *domain.TokenUsage
	if decoded.Usage != nil {
		total := decoded.Usage.TotalTokens
		if total == 0 {
			total = decoded.Usage.InputTokens + decoded.Usage.OutputTokens
		}
		var cached, imgIn, reasoning, imgOut int
		if decoded.Usage.InputTokensDetails != nil {
			cached = decoded.Usage.InputTokensDetails.CachedTokens
			imgIn = decoded.Usage.InputTokensDetails.ImageTokens
		} else if decoded.Usage.InputTokenDetails != nil {
			cached = decoded.Usage.InputTokenDetails.CachedTokens
			imgIn = decoded.Usage.InputTokenDetails.ImageTokens
		}
		if decoded.Usage.OutputTokensDetails != nil {
			reasoning = decoded.Usage.OutputTokensDetails.ReasoningTokens
			imgOut = decoded.Usage.OutputTokensDetails.ImageTokens
		} else if decoded.Usage.OutputTokenDetails != nil {
			reasoning = decoded.Usage.OutputTokenDetails.ReasoningTokens
			imgOut = decoded.Usage.OutputTokenDetails.ImageTokens
		}
		usage = &domain.TokenUsage{
			PromptTokens:          decoded.Usage.InputTokens,
			CompletionTokens:      decoded.Usage.OutputTokens,
			TotalTokens:           total,
			ReasoningTokens:       reasoning,
			CachedTokens:          cached,
			PromptCacheHitTokens:  cached,
			PromptCacheMissTokens: max(0, decoded.Usage.InputTokens-cached),
			InputTokens:           decoded.Usage.InputTokens,
			OutputTokens:          decoded.Usage.OutputTokens,
			ImageInputTokens:      imgIn,
			ImageOutputTokens:     imgOut,
		}
	}

	r.recordUpstream(upstream, nil)
	return domain.ImageGenerationResponse{
		Images: images,
		Usage:  usage,
	}, nil
}

// generateImageGeminiContent invokes Google Gemini native :generateContent with IMAGE responseModality.
func (r *ProviderRouter) generateImageGeminiContent(ctx context.Context, target TenantChannelTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	parts := make([]geminiPart, 0, len(req.ReferenceMedia)+len(req.ReferenceImages)+1)
	if req.HasVisionInput() {
		for _, media := range req.ReferenceMedia {
			data, mime, err := decodeBinaryMediaInline(media)
			if err != nil {
				return domain.ImageGenerationResponse{}, err
			}
			parts = append(parts, geminiPart{
				InlineData: &geminiInlineData{MimeType: mime, Data: data},
			})
		}
		for _, ref := range req.ReferenceImages {
			refData, refMime := extractBase64DataAndMime(ref)
			if strings.TrimSpace(refData) != "" {
				parts = append(parts, geminiPart{
					InlineData: &geminiInlineData{MimeType: refMime, Data: refData},
				})
			}
		}
	}
	parts = append(parts, geminiPart{Text: req.Prompt})

	var payload geminiImageGenerateRequest
	payload.Contents = []struct {
		Role  string       `json:"role,omitempty"`
		Parts []geminiPart `json:"parts"`
	}{
		{
			Role:  "user",
			Parts: parts,
		},
	}

	payload.GenerationConfig.ResponseModalities = []string{"IMAGE"}
	if strings.TrimSpace(req.OutputFormat) != "" {
		payload.GenerationConfig.ResponseMimeType = mimeTypeForImageFormat(req.OutputFormat)
	}
	if req.AspectRatio != "" || req.ImageSize != "" {
		payload.GenerationConfig.ImageConfig = &geminiImageConfig{
			AspectRatio: strings.TrimSpace(req.AspectRatio),
			ImageSize:   strings.TrimSpace(req.ImageSize),
		}
	}
	if req.N > 0 {
		payload.GenerationConfig.NumberOfCandidates = req.N
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	endpoint := geminiImageEndpoint(target.BaseURL, model, ":generateContent")
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", target.APIKey)

	upstream := toUpstreamTarget(target)
	resp, err := r.client.Do(httpReq)
	if err != nil {
		wrapped := wrapUpstreamTransportError(err)
		r.recordUpstream(upstream, wrapped)
		return domain.ImageGenerationResponse{}, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(upstream, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusBadGateway, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text       string `json:"text,omitempty"`
					InlineData *struct {
						MimeType string `json:"mimeType"`
						Data     string `json:"data"`
					} `json:"inlineData,omitempty"`
				} `json:"parts"`
			} `json:"content"`
			FinishReason string `json:"finishReason,omitempty"`
		} `json:"candidates"`
		UsageMetadata *geminiImageUsageMetadata `json:"usageMetadata,omitempty"`
		Error         *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		decodeErr := newUpstreamStatusError(http.StatusBadGateway, err.Error())
		r.recordUpstream(upstream, decodeErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(decodeErr, http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		err := newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message)
		r.recordUpstream(upstream, err)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(err, http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	images := make([]domain.GeneratedImage, 0)
	revisedPrompt := ""
	for _, cand := range decoded.Candidates {
		for _, part := range cand.Content.Parts {
			if part.Text != "" && revisedPrompt == "" {
				revisedPrompt = part.Text
			}
			if part.InlineData != nil && part.InlineData.Data != "" {
				mime := part.InlineData.MimeType
				if mime == "" {
					mime = mimeTypeForImageFormat(req.OutputFormat)
				}
				images = append(images, domain.GeneratedImage{
					B64JSON:       part.InlineData.Data,
					MimeType:      mime,
					RevisedPrompt: revisedPrompt,
				})
			}
		}
	}

	if len(images) == 0 {
		finishReason := ""
		if len(decoded.Candidates) > 0 && decoded.Candidates[0].FinishReason != "" {
			finishReason = " (finish reason: " + decoded.Candidates[0].FinishReason + ")"
		}
		noImgErr := newUpstreamStatusError(http.StatusBadGateway, "Gemini did not return any image"+finishReason)
		r.recordUpstream(upstream, noImgErr)
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_no_image", "Gemini did not return any image"+finishReason)
	}

	r.recordUpstream(upstream, nil)
	return domain.ImageGenerationResponse{
		Images: images,
		Usage:  mapGeminiImageUsage(decoded.UsageMetadata),
	}, nil
}

// generateImageGeminiPredict invokes Google Imagen :predict.
func (r *ProviderRouter) generateImageGeminiPredict(ctx context.Context, target TenantChannelTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	if req.HasVisionInput() {
		return domain.ImageGenerationResponse{}, domain.ErrCapability
	}

	n := req.N
	if n <= 0 {
		n = 1
	}
	params := map[string]any{
		"sampleCount": n,
	}
	if aspect := strings.TrimSpace(req.AspectRatio); aspect != "" {
		params["aspectRatio"] = aspect
	}
	if strings.TrimSpace(req.OutputFormat) != "" {
		params["outputOptions"] = map[string]any{
			"mimeType": mimeTypeForImageFormat(req.OutputFormat),
		}
	}
	payload := map[string]any{
		"instances": []map[string]any{
			{"prompt": req.Prompt},
		},
		"parameters": params,
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	endpoint := geminiImageEndpoint(target.BaseURL, model, ":predict")
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", target.APIKey)

	upstream := toUpstreamTarget(target)
	resp, err := r.client.Do(httpReq)
	if err != nil {
		wrapped := wrapUpstreamTransportError(err)
		r.recordUpstream(upstream, wrapped)
		return domain.ImageGenerationResponse{}, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(upstream, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusBadGateway, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded struct {
		Predictions []struct {
			BytesBase64Encoded string `json:"bytesBase64Encoded"`
			MimeType           string `json:"mimeType,omitempty"`
			Prompt             string `json:"prompt,omitempty"`
		} `json:"predictions"`
		UsageMetadata *geminiImageUsageMetadata `json:"usageMetadata,omitempty"`
		Error         *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		decodeErr := newUpstreamStatusError(http.StatusBadGateway, err.Error())
		r.recordUpstream(upstream, decodeErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(decodeErr, http.StatusInternalServerError, "llm_decode_failed", "llm.generation_failed")
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		err := newUpstreamStatusError(http.StatusBadGateway, decoded.Error.Message)
		r.recordUpstream(upstream, err)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(err, http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	defaultMime := mimeTypeForImageFormat(req.OutputFormat)
	images := make([]domain.GeneratedImage, 0, len(decoded.Predictions))
	for _, pred := range decoded.Predictions {
		if strings.TrimSpace(pred.BytesBase64Encoded) == "" {
			continue
		}
		mime := strings.TrimSpace(pred.MimeType)
		if mime == "" {
			mime = defaultMime
		}
		images = append(images, domain.GeneratedImage{
			B64JSON:       pred.BytesBase64Encoded,
			MimeType:      mime,
			RevisedPrompt: pred.Prompt,
		})
	}
	if len(images) == 0 {
		noImgErr := newUpstreamStatusError(http.StatusBadGateway, "Gemini :predict did not return any image")
		r.recordUpstream(upstream, noImgErr)
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_no_image", "Gemini :predict did not return any image")
	}

	usage := mapGeminiImageUsage(decoded.UsageMetadata)
	if usage == nil {
		if strings.EqualFold(metadataString(target.Metadata, "pricing_mode"), "token") {
			r.recordUpstream(upstream, domain.ErrUsageMissing)
			return domain.ImageGenerationResponse{}, domain.ErrUsageMissing
		}
		usage = &domain.TokenUsage{}
	}

	r.recordUpstream(upstream, nil)
	return domain.ImageGenerationResponse{
		Images: images,
		Usage:  usage,
	}, nil
}

func mapOpenAIImageUsage(u *openAIImageUsagePayload, pureImageEndpoint bool) *domain.TokenUsage {
	if u == nil {
		return nil
	}
	total := u.TotalTokens
	if total == 0 {
		total = u.InputTokens + u.OutputTokens
	}
	var imgIn int
	if u.InputTokensDetails != nil {
		imgIn = u.InputTokensDetails.ImageTokens
	}
	imgOut := 0
	if u.OutputTokensDetails != nil && (u.OutputTokensDetails.ImageTokens > 0 || u.OutputTokensDetails.TextTokens > 0) {
		imgOut = u.OutputTokensDetails.ImageTokens
	} else if pureImageEndpoint {
		imgOut = u.OutputTokens
	}
	return &domain.TokenUsage{
		PromptTokens:      u.InputTokens,
		CompletionTokens:  u.OutputTokens,
		TotalTokens:       total,
		InputTokens:       u.InputTokens,
		OutputTokens:      u.OutputTokens,
		ImageInputTokens:  imgIn,
		ImageOutputTokens: imgOut,
	}
}

func mapGeminiImageUsage(u *geminiImageUsageMetadata) *domain.TokenUsage {
	if u == nil {
		return nil
	}
	total := u.TotalTokenCount
	if total == 0 {
		total = u.PromptTokenCount + u.CandidatesTokenCount
	}
	var imgIn, imgOut int
	for _, d := range u.PromptTokensDetails {
		if strings.EqualFold(strings.TrimSpace(d.Modality), "IMAGE") {
			imgIn += d.TokenCount
		}
	}
	for _, d := range u.CandidatesTokensDetails {
		if strings.EqualFold(strings.TrimSpace(d.Modality), "IMAGE") {
			imgOut += d.TokenCount
		}
	}
	return &domain.TokenUsage{
		PromptTokens:      u.PromptTokenCount,
		CompletionTokens:  u.CandidatesTokenCount,
		TotalTokens:       total,
		ReasoningTokens:   u.ThoughtsTokenCount,
		InputTokens:       u.PromptTokenCount,
		OutputTokens:      u.CandidatesTokenCount,
		ImageInputTokens:  imgIn,
		ImageOutputTokens: imgOut,
	}
}

type decodedImageRef struct {
	data     []byte
	mimeType string
}

func collectImageEditReferences(req domain.ImageGenerationRequest) ([]decodedImageRef, error) {
	refs := make([]decodedImageRef, 0, len(req.ReferenceMedia)+len(req.ReferenceImages))
	for _, media := range req.ReferenceMedia {
		rawData := strings.TrimSpace(media.Data)
		mimeHint := strings.TrimSpace(media.MimeType)
		if rawData == "" {
			if strings.HasPrefix(strings.TrimSpace(media.URL), "data:") {
				rawData = strings.TrimSpace(media.URL)
			} else {
				return nil, domain.ErrInvalid
			}
		}
		contents, mimeType, err := decodeBase64ImageWithMime(rawData, mimeHint)
		if err != nil {
			return nil, err
		}
		refs = append(refs, decodedImageRef{data: contents, mimeType: mimeType})
	}
	for _, rawReference := range req.ReferenceImages {
		contents, mimeType, err := decodeImageReference(rawReference)
		if err != nil {
			return nil, err
		}
		refs = append(refs, decodedImageRef{data: contents, mimeType: mimeType})
	}
	if len(refs) == 0 {
		return nil, domain.ErrInvalid
	}
	return refs, nil
}

func decodeBinaryMediaInline(media domain.BinaryMedia) (string, string, error) {
	raw := strings.TrimSpace(media.Data)
	if raw == "" {
		urlStr := strings.TrimSpace(media.URL)
		if strings.HasPrefix(urlStr, "data:") {
			raw = urlStr
		} else {
			return "", "", domain.ErrInvalid
		}
	}
	encoded, mime := extractBase64DataAndMime(raw)
	if strings.TrimSpace(media.MimeType) != "" {
		mime = strings.TrimSpace(media.MimeType)
	}
	if strings.TrimSpace(encoded) == "" {
		return "", "", domain.ErrInvalid
	}
	return encoded, mime, nil
}

func binaryMediaImageURL(media domain.BinaryMedia) string {
	if u := strings.TrimSpace(media.URL); u != "" {
		return u
	}
	data := strings.TrimSpace(media.Data)
	if data == "" {
		return ""
	}
	if strings.HasPrefix(data, "data:") {
		return data
	}
	mime := strings.TrimSpace(media.MimeType)
	if mime == "" {
		mime = "image/png"
	}
	return fmt.Sprintf("data:%s;base64,%s", mime, data)
}

func referenceStringImageURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") || strings.HasPrefix(trimmed, "data:") {
		return trimmed
	}
	return "data:image/png;base64," + trimmed
}

func extractBase64DataAndMime(raw string) (string, string) {
	if strings.HasPrefix(raw, "data:") {
		parts := strings.SplitN(raw, ",", 2)
		if len(parts) == 2 {
			mime := "image/jpeg"
			meta := strings.TrimPrefix(parts[0], "data:")
			if strings.Contains(meta, ";") {
				mime = strings.SplitN(meta, ";", 2)[0]
			}
			return parts[1], mime
		}
	}
	return raw, "image/jpeg"
}

func decodeBase64ImageWithMime(raw, mimeHint string) ([]byte, string, error) {
	encoded, extractedMime := extractBase64DataAndMime(strings.TrimSpace(raw))
	mimeType := strings.ToLower(strings.TrimSpace(mimeHint))
	if mimeType == "" {
		mimeType = strings.ToLower(extractedMime)
	}
	switch mimeType {
	case "image/png", "image/jpeg", "image/webp":
	default:
		return nil, "", domain.ErrCapability
	}
	contents, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
	if err != nil {
		contents, err = base64.RawStdEncoding.DecodeString(strings.TrimSpace(encoded))
	}
	if err != nil || len(contents) == 0 {
		return nil, "", domain.ErrInvalid
	}
	return contents, mimeType, nil
}

func decodeImageReference(raw string) ([]byte, string, error) {
	return decodeBase64ImageWithMime(raw, "")
}

func imageFilenameExtension(mimeType string) string {
	switch mimeType {
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	default:
		return ".jpg"
	}
}

func openAIImageEndpoint(baseURL, action string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, action) {
		return base
	}
	if strings.HasSuffix(base, "/images/generations") || strings.HasSuffix(base, "/images/edits") || strings.HasSuffix(base, "/responses") {
		base = strings.TrimSuffix(base, "/images/generations")
		base = strings.TrimSuffix(base, "/images/edits")
		base = strings.TrimSuffix(base, "/responses")
		base = strings.TrimRight(base, "/")
	}
	if strings.HasSuffix(base, "/v1") {
		return base + action
	}
	return base + "/v1" + action
}

func geminiImageEndpoint(baseURL, model, action string) string {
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
