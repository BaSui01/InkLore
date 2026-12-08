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

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

// OpenAI Image Generation Request (supports gpt-image-1.5 / gpt-image-2 / gpt-image-2.5 / gpt-image-2.6)
type openAIImageRequest struct {
	Model             string `json:"model,omitempty"`
	Prompt            string `json:"prompt"`
	Image             string `json:"image,omitempty"`
	N                 int    `json:"n,omitempty"`
	Size              string `json:"size,omitempty"`
	Quality           string `json:"quality,omitempty"`
	Complexity        string `json:"complexity,omitempty"`
	Style             string `json:"style,omitempty"`
	Background        string `json:"background,omitempty"`
	Moderation        string `json:"moderation,omitempty"`
	OutputFormat      string `json:"output_format,omitempty"`
	OutputCompression *int   `json:"output_compression,omitempty"`
	FrameCount        *int   `json:"frame_count,omitempty"`
	FrameDurationMS   *int   `json:"frame_duration_ms,omitempty"`
	ResponseFormat    string `json:"response_format,omitempty"`
}

type openAIImageResponse struct {
	Created int64 `json:"created"`
	Data    []struct {
		B64JSON       string `json:"b64_json,omitempty"`
		URL           string `json:"url,omitempty"`
		RevisedPrompt string `json:"revised_prompt,omitempty"`
	} `json:"data"`
}

// Gemini 原生 generateContent 生图请求 (多模态 text-to-image / image-to-image)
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
	case "svg":
		return "image/svg+xml"
	default:
		return "image/png"
	}
}

// GenerateImage 执行生图（文生图与图生图），严格要求显式传入模型名称，禁止默认回退。
func (r *ProviderRouter) GenerateImage(ctx context.Context, req domain.ImageGenerationRequest) (domain.ImageGenerationResponse, error) {
	if r == nil || !r.isLiveAPI {
		return domain.ImageGenerationResponse{}, domain.ErrProviderNotConfigured
	}

	model := strings.TrimSpace(req.Model)
	if model == "" && strings.TrimSpace(req.ModelID) == "" {
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadRequest, "llm_model_required", "llm.invalid_request")
	}

	format := normalizeImageFormat(req.OutputFormat)
	if strings.EqualFold(strings.TrimSpace(req.Background), "transparent") {
		if format == "jpeg" {
			return domain.ImageGenerationResponse{}, unsupportedImageProtocol("transparent background requires png or webp output_format")
		}
		if format == "" {
			format = "png"
			req.OutputFormat = "png"
		}
	}

	var target upstreamTarget
	if req.TenantID != "" || req.ModelID != "" || req.PolicyVersionID != "" {
		resolvedTarget, resolvedModel, err := r.resolveChatTarget(ctx, domain.TextGenerationRequest{
			TenantID:        req.TenantID,
			ModelID:         req.ModelID,
			PolicyVersionID: req.PolicyVersionID,
			Model:           req.Model,
			RequestID:       req.RequestID,
			TaskKey:         req.TaskKey,
		})
		if err != nil {
			return domain.ImageGenerationResponse{}, err
		}
		target = resolvedTarget
		model = resolvedModel
	} else {
		resolvedTarget, targetErr := r.resolveUpstream(ctx, model)
		if targetErr != nil {
			return domain.ImageGenerationResponse{}, targetErr
		}
		target = resolvedTarget
	}

	protocol := normalizeProtocol(target.protocol)
	if protocol == "" {
		return domain.ImageGenerationResponse{}, unsupportedImageProtocol("channel protocol is required")
	}
	if strings.Contains(strings.ToLower(model), "imagen") {
		return domain.ImageGenerationResponse{}, unsupportedImageProtocol("Imagen 模型已关闭，不能调用 Gemini :predict")
	}
	if req.Mode == "image_to_image" && len(req.ReferenceImages) == 0 {
		return domain.ImageGenerationResponse{}, unsupportedImageProtocol("图生图至少需要一张参考图")
	}

	switch protocol {
	case protocolOpenAI, protocolOpenAIImage, protocolResponses:
		return r.generateImageOpenAI(ctx, target, req, model)
	case protocolGemini:
		if format == "gif" {
			return domain.ImageGenerationResponse{}, unsupportedImageProtocol("Gemini does not support native gif image output")
		}
		if format == "svg" {
			return r.generateImageSVG(ctx, req)
		}
		return r.generateImageGeminiNative(ctx, target, req, model)
	case protocolGeminiInteractions:
		if format == "gif" {
			return domain.ImageGenerationResponse{}, unsupportedImageProtocol("Gemini Interactions does not support native gif image output")
		}
		if format == "svg" {
			return r.generateImageSVG(ctx, req)
		}
		return r.generateImageGeminiInteractions(ctx, target, req, model)
	default:
		if format == "svg" {
			return r.generateImageSVG(ctx, req)
		}
		return domain.ImageGenerationResponse{}, unsupportedImageProtocol("当前渠道 transport 未验收图片能力")
	}
}

func normalizeOpenAIImageParams(model string, req domain.ImageGenerationRequest) (domain.ImageGenerationRequest, error) {
	m := strings.ToLower(strings.TrimSpace(model))
	format := normalizeImageFormat(req.OutputFormat)
	supportsAdvanced := strings.Contains(m, "gpt-image-2.5") || strings.Contains(m, "gpt-image-2.6") || strings.Contains(m, "chatgpt-image-latest")
	if (format == "gif" || format == "svg") && (strings.HasPrefix(m, "dall-e") || strings.HasPrefix(m, "gpt-image-1")) {
		return req, unsupportedImageProtocol("selected OpenAI image model does not support gif/svg output_format")
	}
	if strings.EqualFold(strings.TrimSpace(req.Quality), "xhigh") || strings.EqualFold(strings.TrimSpace(req.Quality), "max") {
		if !supportsAdvanced {
			req.Quality = "high"
		}
	}
	if strings.HasPrefix(m, "gpt-image-2") && !strings.HasPrefix(m, "gpt-image-2.") {
		req.InputFidelity = ""
	} else if strings.Contains(m, "gpt-image-1-mini") && strings.EqualFold(strings.TrimSpace(req.InputFidelity), "high") {
		req.InputFidelity = "low"
	}
	return req, nil
}

func (r *ProviderRouter) generateImageOpenAI(ctx context.Context, target upstreamTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	var err error
	req, err = normalizeOpenAIImageParams(model, req)
	if err != nil {
		return domain.ImageGenerationResponse{}, err
	}
	n := req.N
	if n <= 0 {
		n = 1
	}

	format := normalizeImageFormat(req.OutputFormat)
	if req.Mode == "image_to_image" && len(req.ReferenceImages) > 0 {
		if req.ReferenceStrength != nil {
			return domain.ImageGenerationResponse{}, unsupportedImageProtocol("OpenAI 图片编辑不支持 reference_strength 参数")
		}
		return r.generateImageOpenAIEdit(ctx, target, req, model, n)
	}

	payload := openAIImageRequest{
		Model:             model,
		Prompt:            req.Prompt,
		N:                 n,
		Size:              strings.TrimSpace(req.Size),
		Quality:           strings.TrimSpace(req.Quality),
		Complexity:        strings.TrimSpace(req.Complexity),
		Style:             strings.TrimSpace(req.Style),
		Background:        strings.TrimSpace(req.Background),
		Moderation:        strings.TrimSpace(req.Moderation),
		OutputCompression: req.OutputCompression,
		FrameCount:        req.FrameCount,
		FrameDurationMS:   req.FrameDurationMS,
	}
	switch format {
	case "png", "jpeg", "webp", "gif", "svg":
		payload.OutputFormat = format
	case "b64_json", "url":
		payload.ResponseFormat = format
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	reqURL := openAIImageEndpoint(target.baseURL, "/images/generations")
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, reqURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+target.apiKey)

	resp, err := r.client.Do(httpReq)
	if err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_call_failed", "llm.generation_failed", err.Error())
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(target, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded openAIImageResponse
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_decode_failed", "llm.generation_failed", err.Error())
	}
	r.recordUpstream(target, nil)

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

	return domain.ImageGenerationResponse{
		Images: images,
	}, nil
}

// generateImageOpenAIEdit sends real image data to the official multipart
// Images edits endpoint. A persisted file reference is deliberately rejected:
// this adapter has no authorized file resolver and must not fabricate an edit.
func (r *ProviderRouter) generateImageOpenAIEdit(ctx context.Context, target upstreamTarget, req domain.ImageGenerationRequest, model string, n int) (domain.ImageGenerationResponse, error) {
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
	switch format := normalizeImageFormat(req.OutputFormat); format {
	case "png", "jpeg", "webp", "gif", "svg":
		fields["output_format"] = format
	case "b64_json", "url":
		fields["response_format"] = format
	}
	for key, value := range fields {
		if err := writer.WriteField(key, value); err != nil {
			return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
		}
	}

	for index, rawReference := range req.ReferenceImages {
		contents, mimeType, err := decodeImageReference(rawReference)
		if err != nil {
			return domain.ImageGenerationResponse{}, err
		}
		header := make(textproto.MIMEHeader)
		header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="image[]"; filename="reference-%d%s"`, index+1, imageFilenameExtension(mimeType)))
		header.Set("Content-Type", mimeType)
		part, err := writer.CreatePart(header)
		if err != nil {
			return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
		}
		if _, err = part.Write(contents); err != nil {
			return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
		}
	}
	if err := writer.Close(); err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_multipart_failed", "llm.generation_failed", err.Error())
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, openAIImageEndpoint(target.baseURL, "/images/edits"), &body)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", writer.FormDataContentType())
	httpReq.Header.Set("Authorization", "Bearer "+target.apiKey)
	resp, err := r.client.Do(httpReq)
	if err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_call_failed", "llm.generation_failed", err.Error())
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(target, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	var decoded openAIImageResponse
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_decode_failed", "llm.generation_failed", err.Error())
	}
	r.recordUpstream(target, nil)
	images := make([]domain.GeneratedImage, 0, len(decoded.Data))
	mimeType := mimeTypeForImageFormat(req.OutputFormat)
	for _, item := range decoded.Data {
		images = append(images, domain.GeneratedImage{B64JSON: item.B64JSON, URL: item.URL, RevisedPrompt: item.RevisedPrompt, MimeType: mimeType})
	}
	return domain.ImageGenerationResponse{Images: images}, nil
}

// generateImageGeminiNative 复用 Google 原生 generateContent 进行多模态生图与图生图 (Gemini 2.5 / 3.0 / Flash Image)
func (r *ProviderRouter) generateImageGeminiNative(ctx context.Context, target upstreamTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	parts := make([]geminiPart, 0)

	// 图生图：注入参考图作为用户多模态输入 Part
	if req.Mode == "image_to_image" && len(req.ReferenceImages) > 0 {
		for _, ref := range req.ReferenceImages {
			refData, refMime := extractBase64DataAndMime(ref)
			if refData != "" {
				parts = append(parts, geminiPart{
					InlineData: &geminiInlineData{
						MimeType: refMime,
						Data:     refData,
					},
				})
			}
		}
	}

	// 注入文字提示词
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

	outMime := mimeTypeForImageFormat(req.OutputFormat)
	payload.GenerationConfig.ResponseModalities = []string{"IMAGE"}
	payload.GenerationConfig.ResponseMimeType = outMime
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

	endpoint := geminiImageEndpoint(target.baseURL, model, ":generateContent")
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", target.apiKey)

	resp, err := r.client.Do(httpReq)
	if err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_call_failed", "llm.generation_failed", err.Error())
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		parsedErr := parseUpstreamHTTPError(resp)
		r.recordUpstream(target, parsedErr)
		return domain.ImageGenerationResponse{}, platformerr.Wrap(parsedErr, http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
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
	}

	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_decode_failed", "llm.generation_failed", err.Error())
	}
	r.recordUpstream(target, nil)

	images := make([]domain.GeneratedImage, 0)
	revisedPrompt := ""
	for _, cand := range decoded.Candidates {
		for _, part := range cand.Content.Parts {
			if part.Text != "" && revisedPrompt == "" {
				revisedPrompt = part.Text
			}
			if part.InlineData != nil && part.InlineData.Data != "" {
				images = append(images, domain.GeneratedImage{
					B64JSON:       part.InlineData.Data,
					MimeType:      part.InlineData.MimeType,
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
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusInternalServerError, "upstream_no_image", "Gemini did not return any image"+finishReason)
	}

	return domain.ImageGenerationResponse{
		Images: images,
	}, nil
}

// generateImageGeminiInteractions 使用 Google Gemini Interactions API (POST /v1beta/interactions) 生成/编辑图片。
func (r *ProviderRouter) generateImageGeminiInteractions(ctx context.Context, target upstreamTarget, req domain.ImageGenerationRequest, model string) (domain.ImageGenerationResponse, error) {
	type interactionInputItem struct {
		Type     string `json:"type"`
		Role     string `json:"role,omitempty"`
		Text     string `json:"text,omitempty"`
		Data     string `json:"data,omitempty"`
		MimeType string `json:"mime_type,omitempty"`
	}
	inputs := make([]interactionInputItem, 0, len(req.ReferenceImages)+1)
	if req.Mode == "image_to_image" && len(req.ReferenceImages) > 0 {
		for _, ref := range req.ReferenceImages {
			refData, refMime := extractBase64DataAndMime(ref)
			if refData != "" {
				inputs = append(inputs, interactionInputItem{
					Type:     "image",
					Data:     refData,
					MimeType: refMime,
				})
			}
		}
	}
	inputs = append(inputs, interactionInputItem{
		Type: "text",
		Role: "user",
		Text: req.Prompt,
	})

	payload := map[string]any{
		"model":               model,
		"input":               inputs,
		"response_modalities": []string{"IMAGE"},
		"response_format": map[string]any{
			"type":         "image",
			"aspect_ratio": strings.TrimSpace(req.AspectRatio),
			"image_size":   strings.TrimSpace(req.ImageSize),
			"mime_type":    mimeTypeForImageFormat(req.OutputFormat),
		},
		"stream": false,
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.ImageGenerationResponse{}, platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	base := strings.TrimRight(strings.TrimSpace(target.baseURL), "/")
	prefix := ""
	if !strings.HasSuffix(base, "/v1beta") && !strings.HasSuffix(base, "/v1") {
		prefix = "/v1beta"
	}
	var decoded struct {
		Outputs []struct {
			Type     string `json:"type"`
			Text     string `json:"text,omitempty"`
			Data     string `json:"data,omitempty"`
			MimeType string `json:"mime_type,omitempty"`
		} `json:"outputs"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if _, err := r.doJSON(ctx, target, prefix+"/interactions", bodyBytes, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
	}, &decoded); err != nil {
		r.recordUpstream(target, err)
		return domain.ImageGenerationResponse{}, err
	}
	r.recordUpstream(target, nil)
	if decoded.Error != nil && decoded.Error.Message != "" {
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_error", decoded.Error.Message)
	}

	images := make([]domain.GeneratedImage, 0)
	revisedPrompt := ""
	for _, out := range decoded.Outputs {
		if out.Type == "text" && out.Text != "" && revisedPrompt == "" {
			revisedPrompt = out.Text
		}
		if out.Type == "image" && out.Data != "" {
			mime := out.MimeType
			if mime == "" {
				mime = mimeTypeForImageFormat(req.OutputFormat)
			}
			images = append(images, domain.GeneratedImage{
				B64JSON:       out.Data,
				MimeType:      mime,
				RevisedPrompt: revisedPrompt,
			})
		}
	}
	if len(images) == 0 {
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusInternalServerError, "upstream_no_image", "Gemini Interactions did not return any image")
	}
	return domain.ImageGenerationResponse{Images: images}, nil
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

func unsupportedImageProtocol(_ string) error {
	return platformerr.New(http.StatusUnprocessableEntity, "llm.capability_mismatch", "llm.capability_mismatch")
}

func decodeImageReference(raw string) ([]byte, string, error) {
	encoded, mimeType := extractBase64DataAndMime(strings.TrimSpace(raw))
	mimeType = strings.ToLower(mimeType)
	switch mimeType {
	case "image/png", "image/jpeg", "image/webp":
	default:
		return nil, "", unsupportedImageProtocol("OpenAI 图片编辑参考图格式不受支持")
	}
	contents, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
	if err != nil {
		contents, err = base64.RawStdEncoding.DecodeString(strings.TrimSpace(encoded))
	}
	if err != nil || len(contents) == 0 {
		return nil, "", unsupportedImageProtocol("OpenAI 图片编辑参考图不是有效 base64 数据")
	}
	return contents, mimeType, nil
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
	if strings.HasSuffix(base, "/images/generations") || strings.HasSuffix(base, "/images/edits") {
		base = strings.TrimSuffix(base, "/images/generations")
		base = strings.TrimSuffix(base, "/images/edits")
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

func (r *ProviderRouter) generateImageSVG(ctx context.Context, req domain.ImageGenerationRequest) (domain.ImageGenerationResponse, error) {
	systemPrompt := "You are a vector graphics generator. Output ONLY valid, self-contained <svg xmlns=\"http://www.w3.org/2000/svg\" ...>...</svg> markup with no markdown fences or explanation."
	if strings.EqualFold(strings.TrimSpace(req.Background), "transparent") {
		systemPrompt += " Keep the SVG background transparent (do not add an opaque full-canvas background rect)."
	}
	chatResp, err := r.GenerateChat(ctx, domain.TextGenerationRequest{
		TenantID:        req.TenantID,
		ModelID:         req.ModelID,
		PolicyVersionID: req.PolicyVersionID,
		Model:           req.Model,
		SystemPrompt:    systemPrompt,
		Messages:        []domain.ChatMessage{{Role: "user", Content: req.Prompt}},
		RequestID:       req.RequestID,
		TaskKey:         req.TaskKey,
	})
	if err != nil {
		return domain.ImageGenerationResponse{}, err
	}
	svg := extractSVGBlock(chatResp.Content)
	if svg == "" {
		return domain.ImageGenerationResponse{}, platformerr.New(http.StatusBadGateway, "upstream_invalid_svg", "upstream model did not return valid SVG markup")
	}
	return domain.ImageGenerationResponse{
		Images: []domain.GeneratedImage{{
			B64JSON:  base64.StdEncoding.EncodeToString([]byte(svg)),
			MimeType: "image/svg+xml",
		}},
		Usage: chatResp.Usage,
	}, nil
}

func extractSVGBlock(raw string) string {
	start := strings.Index(raw, "<svg")
	end := strings.LastIndex(raw, "</svg>")
	if start == -1 || end == -1 || end < start {
		return ""
	}
	return strings.TrimSpace(raw[start : end+len("</svg>")])
}
