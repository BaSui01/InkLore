package infrastructure

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

const (
	protocolOpenAI             = "openai"
	protocolResponses          = "responses"
	protocolAnthropic          = "anthropic"
	protocolGemini             = "gemini"
	protocolGeminiInteractions = "interactions"
	protocolTypeSafe           = "typesafe"
)

func openAIAPIRelativePath(baseURL, action string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, action) {
		return ""
	}
	if u, err := url.Parse(base); err == nil && strings.Trim(u.Path, "/") != "" {
		return action
	}
	return "/v1" + action
}

func openAIAPIEndpoint(baseURL, action string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	return base + openAIAPIRelativePath(base, action)
}

func normalizeProtocol(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case protocolOpenAI, protocolResponses, protocolAnthropic, protocolGemini, protocolGeminiInteractions, protocolTypeSafe:
		return strings.ToLower(strings.TrimSpace(value))
	default:
		return ""
	}
}

func nativeProtocol(protocol string) bool {
	switch normalizeProtocol(protocol) {
	case protocolAnthropic, protocolGemini, protocolGeminiInteractions, protocolResponses:
		return true
	default:
		return false
	}
}

func configuredProvider() (protocol, key, baseURL string) {
	// LLM 供应商、渠道与模型配置只能在管理端数据库维护，禁止从环境变量回退读取。
	return "", "", ""
}

// effectiveContentBlocks returns ContentBlocks when present, or wraps plain Text content as a single text block.
func effectiveContentBlocks(msg domain.ChatMessage) []domain.ContentBlock {
	if len(msg.ContentBlocks) > 0 {
		return msg.ContentBlocks
	}
	if msg.Content != "" {
		return []domain.ContentBlock{{Type: domain.ContentBlockText, Text: msg.Content}}
	}
	return nil
}

// parseImageDataURI parses a data:<mime>;base64,<b64> URI into mimeType and base64 payload.
func parseImageDataURI(uri string) (mimeType, b64Data string, ok bool, err error) {
	trimmed := strings.TrimSpace(uri)
	if !strings.HasPrefix(strings.ToLower(trimmed), "data:") {
		return "", "", false, nil
	}
	comma := strings.IndexByte(trimmed, ',')
	if comma < 0 {
		return "", "", true, fmt.Errorf("%w: malformed image data URI", domain.ErrInvalid)
	}
	header := trimmed[len("data:"):comma]
	lowerHeader := strings.ToLower(header)
	if !strings.Contains(lowerHeader, ";base64") {
		return "", "", true, fmt.Errorf("%w: image data URI must be base64-encoded", domain.ErrInvalid)
	}
	mimeType = strings.TrimSpace(strings.SplitN(header, ";", 2)[0])
	b64Data = strings.TrimSpace(trimmed[comma+1:])
	if mimeType == "" || b64Data == "" {
		return "", "", true, fmt.Errorf("%w: image data URI requires media type and base64 payload", domain.ErrInvalid)
	}
	return mimeType, b64Data, true, nil
}

// resolveContentBlockImage extracts normalized (mimeType, b64Data, fullURL) from an image ContentBlock.
func resolveContentBlockImage(block domain.ContentBlock) (mimeType, b64Data, fullURL string, err error) {
	switch block.Type {
	case domain.ContentBlockImageBase64:
		rawData := strings.TrimSpace(block.Data)
		if rawData == "" {
			return "", "", "", fmt.Errorf("%w: image_base64 block requires non-empty data", domain.ErrInvalid)
		}
		if uriMime, uriB64, isURI, uriErr := parseImageDataURI(rawData); isURI {
			if uriErr != nil {
				return "", "", "", uriErr
			}
			if _, decErr := decodeBase64Flexible(uriB64); decErr != nil {
				return "", "", "", fmt.Errorf("%w: invalid base64 image payload", domain.ErrInvalid)
			}
			return uriMime, uriB64, "data:" + uriMime + ";base64," + uriB64, nil
		}
		if _, decErr := decodeBase64Flexible(rawData); decErr != nil {
			return "", "", "", fmt.Errorf("%w: invalid base64 image payload", domain.ErrInvalid)
		}
		mimeType = strings.TrimSpace(block.MimeType)
		if mimeType == "" {
			return "", "", "", fmt.Errorf("%w: image_base64 block requires mime_type", domain.ErrInvalid)
		}
		return mimeType, rawData, "data:" + mimeType + ";base64," + rawData, nil

	case domain.ContentBlockImageURL:
		rawURL := strings.TrimSpace(block.URL)
		if rawURL == "" {
			return "", "", "", fmt.Errorf("%w: image_url block requires non-empty url", domain.ErrInvalid)
		}
		if uriMime, uriB64, isURI, uriErr := parseImageDataURI(rawURL); isURI {
			if uriErr != nil {
				return "", "", "", uriErr
			}
			if _, decErr := decodeBase64Flexible(uriB64); decErr != nil {
				return "", "", "", fmt.Errorf("%w: invalid base64 image payload", domain.ErrInvalid)
			}
			return uriMime, uriB64, "data:" + uriMime + ";base64," + uriB64, nil
		}
		return strings.TrimSpace(block.MimeType), "", rawURL, nil

	default:
		return "", "", "", fmt.Errorf("%w: block type %q is not an image", domain.ErrInvalid, block.Type)
	}
}

func decodeBase64Flexible(encoded string) ([]byte, error) {
	if raw, err := base64.StdEncoding.DecodeString(encoded); err == nil && len(raw) > 0 {
		return raw, nil
	}
	if raw, err := base64.RawStdEncoding.DecodeString(encoded); err == nil && len(raw) > 0 {
		return raw, nil
	}
	return nil, fmt.Errorf("invalid base64")
}

func normalizeImageDetail(detail string) (string, error) {
	d := strings.ToLower(strings.TrimSpace(detail))
	switch d {
	case "":
		return "", nil
	case "auto", "low", "high", "original":
		return d, nil
	default:
		return "", fmt.Errorf("%w: unsupported image detail %q", domain.ErrInvalid, detail)
	}
}

func validateTargetReasoningEffort(supported []string, effort string) (string, error) {
	e := strings.ToLower(strings.TrimSpace(effort))
	if e == "" {
		return "", nil
	}
	if len(supported) > 0 {
		matched := false
		for _, s := range supported {
			if strings.EqualFold(strings.TrimSpace(s), e) {
				matched = true
				break
			}
		}
		if !matched {
			return "", fmt.Errorf("%w: reasoning_effort %q is not supported by model", domain.ErrCapability, e)
		}
	}
	return e, nil
}

func targetHasCapability(capabilities []string, cap string) bool {
	want := strings.ToLower(strings.TrimSpace(cap))
	if want == "" {
		return false
	}
	for _, c := range capabilities {
		if strings.EqualFold(strings.TrimSpace(c), want) {
			return true
		}
	}
	return false
}

func validateChatTargetCapabilities(target upstreamTarget, req domain.TextGenerationRequest) error {
	if mt := strings.ToLower(strings.TrimSpace(target.modelType)); mt != "" && mt != string(domain.ModelTypeLLM) {
		return domain.ErrCapability
	}
	if proto := strings.ToLower(strings.TrimSpace(target.protocol)); proto != "" && proto != protocolOpenAI && !nativeProtocol(proto) {
		return domain.ErrCapability
	}
	if req.HasVisionInput() && len(target.capabilities) > 0 && !targetHasCapability(target.capabilities, string(domain.CapabilityVision)) {
		return domain.ErrVisionNotSupported
	}
	if _, err := validateTargetReasoningEffort(target.supportedThinkingEfforts, req.ReasoningEffort); err != nil {
		return err
	}
	return nil
}

func metadataString(meta map[string]any, key string) string {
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

func metadataBool(meta map[string]any, key string) (bool, bool) {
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

func metadataInt(meta map[string]any, key string) (int, bool) {
	if len(meta) == 0 {
		return 0, false
	}
	v, ok := meta[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case float64:
		return int(n), true
	default:
		return 0, false
	}
}

func nativeToolRequest(target upstreamTarget, req domain.TextGenerationRequest, model string) nativeTextRequest {
	return nativeTextRequest{
		RequestID:                req.RequestID,
		Model:                    model,
		SystemPrompt:             req.SystemPrompt,
		Messages:                 req.Messages,
		Tools:                    req.Tools,
		ToolChoice:               req.ToolChoice,
		ResponseFormat:           req.ResponseFormat,
		ReasoningEffort:          req.ReasoningEffort,
		ThinkingEnabled:          req.ThinkingEnabled,
		ServiceTier:              resolveServiceTier(req.ServiceTier, req.FastMode),
		Stop:                     req.Stop,
		Temperature:              req.Temperature,
		TopP:                     req.TopP,
		PresencePenalty:          req.PresencePenalty,
		FrequencyPenalty:         req.FrequencyPenalty,
		Seed:                     req.Seed,
		ParallelToolCalls:        req.ParallelToolCalls,
		MaxTokens:                req.MaxTokens,
		Metadata:                 target.metadata,
		Capabilities:             target.capabilities,
		SupportedThinkingEfforts: target.supportedThinkingEfforts,
	}
}

func (r *ProviderRouter) generateNativeToolChat(ctx context.Context, target upstreamTarget, req domain.TextGenerationRequest, model string) (response domain.TextGenerationResponse, err error) {
	startedAt := time.Now()
	defer func() {
		r.recordUpstream(target, err)
		input, output := 0, 0
		if err == nil && response.Usage != nil {
			input, output = response.Usage.PromptTokens, response.Usage.CompletionTokens
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, target, startedAt, input, output, err)
	}()
	return r.nativeChat(ctx, target, nativeToolRequest(target, req, model))
}

type nativeTextRequest struct {
	RequestID                string
	Model                    string
	SystemPrompt             string
	Messages                 []domain.ChatMessage
	Tools                    []domain.Tool
	ToolChoice               any
	ResponseFormat           *domain.ResponseFormat
	ReasoningEffort          string
	ThinkingEnabled          *bool
	ServiceTier              string
	Stop                     []string
	Temperature              float64
	TopP                     float64
	PresencePenalty          float64
	FrequencyPenalty         float64
	Seed                     *int
	ParallelToolCalls        *bool
	MaxTokens                int
	Metadata                 map[string]any
	Capabilities             []string
	SupportedThinkingEfforts []string
	OnTokenUsage             func(*domain.TokenUsage)
}

func (r *ProviderRouter) nativeChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	switch normalizeProtocol(target.protocol) {
	case protocolAnthropic:
		return r.anthropicChat(ctx, target, req)
	case protocolGemini:
		return r.geminiChat(ctx, target, req)
	case protocolGeminiInteractions:
		return r.geminiInteractionsChat(ctx, target, req)
	case protocolResponses:
		return r.responsesChat(ctx, target, req)
	default:
		return domain.TextGenerationResponse{}, fmt.Errorf("unsupported native protocol %q", target.protocol)
	}
}

func (r *ProviderRouter) nativeStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	switch normalizeProtocol(target.protocol) {
	case protocolAnthropic:
		return r.anthropicStream(ctx, target, req, onEvent)
	case protocolGemini:
		return r.geminiStream(ctx, target, req, onEvent)
	case protocolGeminiInteractions:
		return r.geminiInteractionsStream(ctx, target, req, onEvent)
	case protocolResponses:
		return r.responsesStream(ctx, target, req, onEvent)
	default:
		return fmt.Errorf("unsupported native protocol %q", target.protocol)
	}
}

func (r *ProviderRouter) doJSON(ctx context.Context, target upstreamTarget, path string, body []byte, decorate func(*http.Request), out any) (string, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(target.baseURL), "/")
	if baseURL == "" {
		return "", domain.ErrChannelUnavailable
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+path, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	request.Header.Set("Content-Type", "application/json")
	proto := normalizeProtocol(target.protocol)
	if proto == protocolAnthropic {
		request.Header.Set("x-api-key", target.apiKey)
	} else if proto != protocolGemini && proto != protocolGeminiInteractions {
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}
	if decorate != nil {
		decorate(request)
	}
	response, err := r.client.Do(request)
	if err != nil {
		return "", wrapUpstreamTransportError(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", parseUpstreamHTTPError(response)
	}
	if err := json.NewDecoder(response.Body).Decode(out); err != nil {
		return "", platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, err.Error()), http.StatusBadGateway, "llm_decode_failed", "llm.generation_failed")
	}
	return response.Header.Get("x-request-id"), nil
}

func (r *ProviderRouter) nativeSSE(ctx context.Context, target upstreamTarget, path string, body []byte, decorate func(*http.Request), consume func(string, []byte) error) error {
	baseURL := strings.TrimRight(strings.TrimSpace(target.baseURL), "/")
	if baseURL == "" {
		return domain.ErrChannelUnavailable
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "text/event-stream")
	proto := normalizeProtocol(target.protocol)
	if proto == protocolAnthropic {
		request.Header.Set("x-api-key", target.apiKey)
	} else if proto != protocolGemini && proto != protocolGeminiInteractions {
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}
	if decorate != nil {
		decorate(request)
	}
	response, err := r.client.Do(request)
	if err != nil {
		return wrapUpstreamTransportError(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return parseUpstreamHTTPError(response)
	}
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	eventName := "message"
	data := bytes.Buffer{}
	flush := func() error {
		if data.Len() == 0 {
			return nil
		}
		err := consume(eventName, append([]byte(nil), data.Bytes()...))
		data.Reset()
		eventName = "message"
		return err
	}
	for scanner.Scan() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}

		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "event:"):
			eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			if data.Len() > 0 {
				data.WriteByte(byte('\n'))
			}
			data.WriteString(strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		case strings.TrimSpace(line) == "":
			if err := flush(); err != nil {
				return err
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return wrapUpstreamTransportError(err)
	}
	return flush()
}

func (r *ProviderRouter) generateNativeChatStream(ctx context.Context, target upstreamTarget, req domain.TextGenerationRequest, model string) (err error) {
	startedAt := time.Now()
	var finalUsage domain.GenerationUsage
	var hasFinalUsage bool
	var detailedUsage *domain.TokenUsage
	collectedToolCalls := make([]domain.ToolCall, 0)

	defer func() {
		r.recordUpstream(target, err)
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, target, startedAt, finalUsage.InputTokens, finalUsage.OutputTokens, err)
	}()

	nReq := nativeToolRequest(target, req, model)
	nReq.OnTokenUsage = func(u *domain.TokenUsage) {
		if u != nil {
			detailedUsage = u
		}
	}

	err = r.nativeStream(ctx, target, nReq, func(event domain.StreamEvent) error {
		switch event.Type {
		case domain.StreamEventThink:
			if req.OnReasoningChunk != nil {
				return req.OnReasoningChunk(event.Delta)
			}
		case domain.StreamEventMessage:
			if req.OnTextChunk != nil {
				return req.OnTextChunk(event.Delta)
			}
		case domain.StreamEventToolCall:
			collectedToolCalls = append(collectedToolCalls, domain.ToolCall{
				ID:   event.ToolCallID,
				Type: "function",
				Function: domain.ToolCallFunction{
					Name:      event.ToolName,
					Arguments: event.ToolArgs,
				},
			})
		case domain.StreamEventUsage:
			if event.Usage != nil {
				finalUsage = *event.Usage
				hasFinalUsage = true
			}
		case domain.StreamEventDone:
			if event.Usage != nil {
				finalUsage = *event.Usage
				hasFinalUsage = true
			}
		}
		return nil
	})

	if err == nil && len(collectedToolCalls) > 0 && req.OnToolCalls != nil {
		req.OnToolCalls(collectedToolCalls)
	}
	if req.OnUsage != nil && (detailedUsage != nil || hasFinalUsage) {
		if detailedUsage != nil {
			req.OnUsage(detailedUsage)
		} else {
			req.OnUsage(&domain.TokenUsage{
				PromptTokens:          finalUsage.InputTokens,
				CompletionTokens:      finalUsage.OutputTokens,
				TotalTokens:           finalUsage.TotalTokens,
				InputTokens:           finalUsage.InputTokens,
				OutputTokens:          finalUsage.OutputTokens,
				CachedTokens:          finalUsage.CachedTokens,
				PromptCacheHitTokens:  finalUsage.CachedTokens,
				PromptCacheMissTokens: finalUsage.InputTokens - finalUsage.CachedTokens,
			})
		}
	}
	return err
}
