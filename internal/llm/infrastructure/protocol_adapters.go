package infrastructure

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
)

const (
	protocolOpenAI             = "openai"
	protocolDeepSeek           = "deepseek"
	protocolAnthropic          = "anthropic"
	protocolGemini             = "gemini"
	protocolGeminiInteractions = "gemini_interactions"
	protocolGeminiOpenAI       = "gemini_openai"
	protocolOllama             = "ollama"
	protocolResponses          = "openai_responses"
	openAIResponsesEnv         = "responses"

	defaultOpenAIBaseURL       = "https://api.openai.com/v1"
	defaultAnthropicBaseURL    = "https://api.anthropic.com/v1"
	defaultGeminiBaseURL       = "https://generativelanguage.googleapis.com/v1beta"
	defaultGeminiOpenAIBaseURL = "https://generativelanguage.googleapis.com/v1beta/openai"
	defaultDeepSeekBaseURL     = "https://api.deepseek.com"
	defaultOllamaBaseURL       = "http://localhost:11434"
)

func defaultBaseURLForProtocol(protocol string) string {
	switch normalizeProtocol(protocol) {
	case protocolAnthropic:
		return defaultAnthropicBaseURL
	case protocolGemini, protocolGeminiInteractions:
		return defaultGeminiBaseURL
	case protocolGeminiOpenAI:
		return defaultGeminiOpenAIBaseURL
	case protocolDeepSeek:
		return defaultDeepSeekBaseURL
	case protocolOllama:
		return defaultOllamaBaseURL
	default:
		return defaultOpenAIBaseURL
	}
}

func normalizeProtocol(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case protocolOpenAI, protocolDeepSeek, protocolAnthropic, protocolGemini, protocolGeminiInteractions, protocolGeminiOpenAI, protocolOllama, protocolResponses:
		return strings.ToLower(strings.TrimSpace(value))
	default:
		return protocolOpenAI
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
	protocol = normalizeProtocol(osValue("LLM_PROTOCOL"))
	key = strings.TrimSpace(osValue("LLM_API_KEY"))
	baseURL = strings.TrimRight(strings.TrimSpace(osValue("LLM_BASE_URL")), "/")

	if osValue("LLM_PROTOCOL") == "" {
		switch {
		case osValue("ANTHROPIC_API_KEY") != "":
			protocol, key = protocolAnthropic, strings.TrimSpace(osValue("ANTHROPIC_API_KEY"))
		case osValue("GEMINI_API_KEY") != "":
			protocol, key = protocolGemini, strings.TrimSpace(osValue("GEMINI_API_KEY"))
		case osValue("DEEPSEEK_API_KEY") != "":
			protocol, key = protocolDeepSeek, strings.TrimSpace(osValue("DEEPSEEK_API_KEY"))
		case osValue("OPENAI_API_KEY") != "":
			protocol, key = protocolOpenAI, strings.TrimSpace(osValue("OPENAI_API_KEY"))
		case osValue("OLLAMA_BASE_URL") != "":
			protocol, key = protocolOllama, "ollama"
		}
	}

	if osValue("LLM_PROTOCOL") != "" && key == "" {
		switch protocol {
		case protocolAnthropic:
			key = strings.TrimSpace(osValue("ANTHROPIC_API_KEY"))
		case protocolGemini, protocolGeminiInteractions, protocolGeminiOpenAI:
			key = strings.TrimSpace(osValue("GEMINI_API_KEY"))
		case protocolDeepSeek:
			key = strings.TrimSpace(osValue("DEEPSEEK_API_KEY"))
		case protocolOpenAI, protocolResponses:
			key = strings.TrimSpace(osValue("OPENAI_API_KEY"))
		case protocolOllama:
			key = "ollama"
		}
	}

	if baseURL == "" {
		switch protocol {
		case protocolOllama:
			baseURL = strings.TrimRight(strings.TrimSpace(osValue("OLLAMA_BASE_URL")), "/")
			if baseURL != "" && !strings.HasSuffix(baseURL, "/v1") {
				baseURL += "/v1"
			}
		case protocolOpenAI, protocolResponses:
			baseURL = strings.TrimRight(strings.TrimSpace(osValue("OPENAI_BASE_URL")), "/")
			if baseURL == "" {
				baseURL = defaultBaseURLForProtocol(protocol)
			}
		default:
			baseURL = defaultBaseURLForProtocol(protocol)
		}
	}
	if protocol == protocolOpenAI && strings.EqualFold(strings.TrimSpace(osValue("LLM_OPENAI_API")), openAIResponsesEnv) {
		protocol = protocolResponses
	}
	return protocol, key, baseURL
}

func osValue(key string) string { return os.Getenv(key) }

func defaultModelForProtocol(protocol string, live bool) string {
	if !live {
		return ""
	}
	switch normalizeProtocol(protocol) {
	case protocolDeepSeek:
		return "deepseek-chat"
	case protocolAnthropic:
		return "claude-3-7-sonnet-latest"
	case protocolGemini, protocolGeminiOpenAI:
		return "gemini-2.0-flash"
	case protocolGeminiInteractions:
		return "gemini-2.5-flash"
	case protocolOllama:
		return strings.TrimSpace(osValue("LLM_MODEL"))
	default:
		return "gpt-4o"
	}
}

func nativeRequest(req domain.GenerateRequest, model string) nativeTextRequest {
	messages := make([]domain.ChatMessage, 0, len(req.Messages))
	for _, message := range req.Messages {
		messages = append(messages, domain.ChatMessage{Role: message.Role, Content: message.Content})
	}
	return nativeTextRequest{
		Model:        model,
		SystemPrompt: req.SystemPrompt,
		Messages:     messages,
		Temperature:  req.Temperature,
		MaxTokens:    req.MaxTokens,
	}
}

func nativeToolRequest(req domain.TextGenerationRequest, model string) nativeTextRequest {
	return nativeTextRequest{
		Model:             model,
		SystemPrompt:      req.SystemPrompt,
		Messages:          req.Messages,
		Tools:             req.Tools,
		ToolChoice:        req.ToolChoice,
		ResponseFormat:    req.ResponseFormat,
		ReasoningEffort:   req.ReasoningEffort,
		ThinkingEnabled:   req.ThinkingEnabled,
		Stop:              req.Stop,
		Temperature:       req.Temperature,
		TopP:              req.TopP,
		PresencePenalty:   req.PresencePenalty,
		FrequencyPenalty:  req.FrequencyPenalty,
		Seed:              req.Seed,
		ParallelToolCalls: req.ParallelToolCalls,
		MaxTokens:         req.MaxTokens,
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
	return r.nativeChat(ctx, target, nativeToolRequest(req, model))
}

func (r *ProviderRouter) generateNative(ctx context.Context, req domain.GenerateRequest) (result domain.GenerateResult, err error) {
	target, err := r.resolveUpstream(ctx)
	if err != nil {
		return domain.GenerateResult{}, err
	}
	model := req.Model
	if model == "" || strings.HasPrefix(model, "novel-") {
		model = r.config.ActiveModel
	}
	if model == "" {
		model = defaultModelForProtocol(r.protocol, true)
	}
	startedAt := time.Now()
	defer func() {
		r.recordUpstream(target, err)
		input, output := 0, 0
		if err == nil {
			input, output = result.Usage.InputTokens, result.Usage.OutputTokens
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, target, startedAt, input, output, err)
	}()
	response, err := r.nativeChat(ctx, target, nativeRequest(req, model))
	if err != nil {
		return domain.GenerateResult{}, err
	}
	usage := domain.GenerationUsage{}
	if response.Usage != nil {
		usage = domain.GenerationUsage{InputTokens: response.Usage.PromptTokens, OutputTokens: response.Usage.CompletionTokens, TotalTokens: response.Usage.TotalTokens}
	}
	return domain.GenerateResult{Content: response.Content, Model: response.Model, Usage: usage}, nil
}

type nativeTextRequest struct {
	Model             string
	SystemPrompt      string
	Messages          []domain.ChatMessage
	Tools             []domain.Tool
	ToolChoice        any
	ResponseFormat    *domain.ResponseFormat
	ReasoningEffort   string
	ThinkingEnabled   *bool
	Stop              []string
	Temperature       float64
	TopP              float64
	PresencePenalty   float64
	FrequencyPenalty  float64
	Seed              *int
	ParallelToolCalls *bool
	MaxTokens         int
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
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(target.baseURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	request.Header.Set("Content-Type", "application/json")
	if normalizeProtocol(target.protocol) == protocolAnthropic {
		request.Header.Set("x-api-key", target.apiKey)
	} else if normalizeProtocol(target.protocol) != protocolGemini {
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}
	if decorate != nil {
		decorate(request)
	}
	response, err := r.client.Do(request)
	if err != nil {
		return "", err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", parseUpstreamHTTPError(response)
	}
	if err := json.NewDecoder(response.Body).Decode(out); err != nil {
		return "", err
	}
	return response.Header.Get("x-request-id"), nil
}

func (r *ProviderRouter) nativeSSE(ctx context.Context, target upstreamTarget, path string, body []byte, decorate func(*http.Request), consume func(string, []byte) error) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(target.baseURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "text/event-stream")
	if normalizeProtocol(target.protocol) == protocolAnthropic {
		request.Header.Set("x-api-key", target.apiKey)
	} else if normalizeProtocol(target.protocol) != protocolGemini {
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}
	if decorate != nil {
		decorate(request)
	}
	response, err := r.client.Do(request)
	if err != nil {
		return err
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
		return err
	}
	return flush()
}

func maxInt(value, fallback int) int {
	if value > 0 {
		return value
	}
	return fallback
}

func (r *ProviderRouter) generateNativeChatStream(ctx context.Context, target upstreamTarget, req domain.TextGenerationRequest, model string) (err error) {
	startedAt := time.Now()
	var finalUsage domain.GenerationUsage
	collectedToolCalls := make([]domain.ToolCall, 0)

	defer func() {
		r.recordUpstream(target, err)
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, target, startedAt, finalUsage.InputTokens, finalUsage.OutputTokens, err)
	}()

	err = r.nativeStream(ctx, target, nativeToolRequest(req, model), func(event domain.StreamEvent) error {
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
		case domain.StreamEventUsage, domain.StreamEventDone:
			if event.Usage != nil {
				finalUsage = *event.Usage
				if req.OnUsage != nil {
					req.OnUsage(&domain.TokenUsage{
						PromptTokens:          event.Usage.InputTokens,
						CompletionTokens:      event.Usage.OutputTokens,
						TotalTokens:           event.Usage.TotalTokens,
						InputTokens:           event.Usage.InputTokens,
						OutputTokens:          event.Usage.OutputTokens,
						CachedTokens:          event.Usage.CachedTokens,
						PromptCacheHitTokens:  event.Usage.CachedTokens,
						PromptCacheMissTokens: event.Usage.InputTokens - event.Usage.CachedTokens,
					})
				}
			}
		}
		return nil
	})

	if err == nil && len(collectedToolCalls) > 0 && req.OnToolCalls != nil {
		req.OnToolCalls(collectedToolCalls)
	}
	return err
}
