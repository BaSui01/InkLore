package infrastructure

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

// --- Anthropic Native Protocol ---

type anthropicMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type anthropicTool struct {
	Name         string `json:"name"`
	Description  string `json:"description,omitempty"`
	InputSchema  any    `json:"input_schema"`
	CacheControl any    `json:"cache_control,omitempty"`
}

type anthropicThinking struct {
	Type         string `json:"type"`
	BudgetTokens int    `json:"budget_tokens,omitempty"`
}

type anthropicOutputConfig struct {
	Effort string `json:"effort,omitempty"`
}

type anthropicRequest struct {
	Model         string                 `json:"model"`
	System        any                    `json:"system,omitempty"`
	Messages      []anthropicMessage     `json:"messages"`
	Tools         []anthropicTool        `json:"tools,omitempty"`
	ToolChoice    any                    `json:"tool_choice,omitempty"`
	Thinking      *anthropicThinking     `json:"thinking,omitempty"`
	OutputConfig  *anthropicOutputConfig `json:"output_config,omitempty"`
	CacheControl  any                    `json:"cache_control,omitempty"`
	MaxTokens     int                    `json:"max_tokens"`
	Temperature   *float64               `json:"temperature,omitempty"`
	TopP          *float64               `json:"top_p,omitempty"`
	StopSequences []string               `json:"stop_sequences,omitempty"`
	Stream        bool                   `json:"stream,omitempty"`
}

type anthropicCacheCreation struct {
	Ephemeral5mInputTokens int `json:"ephemeral_5m_input_tokens,omitempty"`
	Ephemeral1hInputTokens int `json:"ephemeral_1h_input_tokens,omitempty"`
}

type anthropicUsagePayload struct {
	InputTokens              int                     `json:"input_tokens"`
	OutputTokens             int                     `json:"output_tokens"`
	CacheCreationInputTokens int                     `json:"cache_creation_input_tokens,omitempty"`
	CacheReadInputTokens     int                     `json:"cache_read_input_tokens,omitempty"`
	CacheCreation            *anthropicCacheCreation `json:"cache_creation,omitempty"`
}

type anthropicResponse struct {
	ID      string `json:"id"`
	Model   string `json:"model"`
	Stop    string `json:"stop_reason"`
	Content []struct {
		Type     string          `json:"type"`
		Text     string          `json:"text"`
		Thinking string          `json:"thinking,omitempty"`
		ID       string          `json:"id"`
		Name     string          `json:"name"`
		Input    json.RawMessage `json:"input"`
	} `json:"content"`
	Usage anthropicUsagePayload `json:"usage"`
	Error *struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func resolveAnthropicThinkingEnabled(req nativeTextRequest) (enabled bool, effort string, err error) {
	effort, err = validateTargetReasoningEffort(req.SupportedThinkingEfforts, req.ReasoningEffort)
	if err != nil {
		return false, "", err
	}
	if req.ThinkingEnabled != nil {
		if !*req.ThinkingEnabled {
			return false, effort, nil
		}
		return true, effort, nil
	}
	if effort != "" && effort != "off" && effort != "none" {
		return true, effort, nil
	}
	return false, effort, nil
}

func calculateAnthropicBudget(effort string, maxTokens int, metadata map[string]any) int {
	if override, ok := metadataInt(metadata, "anthropic_thinking_budget"); ok && override >= 1024 {
		budget := override
		if budget >= maxTokens {
			budget = maxTokens - 1024
		}
		if budget < 1024 {
			budget = 1024
		}
		return budget
	}
	budget := 4096
	switch strings.ToLower(strings.TrimSpace(effort)) {
	case "minimal":
		budget = 1024
	case "low":
		budget = 2048
	case "medium":
		budget = 5000
	case "high":
		budget = 10000
	case "xhigh":
		budget = 24000
	case "max", "ultra":
		budget = 48000
	}
	if budget >= maxTokens {
		budget = maxTokens - 1024
	}
	if budget < 1024 {
		budget = 1024
	}
	return budget
}

func resolveAnthropicCacheControl(metadata map[string]any) (enabled bool, cacheControl map[string]string, autoTopLevel bool) {
	if v, ok := metadataBool(metadata, "prompt_cache_enabled"); ok && !v {
		return false, nil, false
	}
	ttl := strings.ToLower(metadataString(metadata, "anthropic_cache_ttl"))
	if ttl == "" {
		ttl = strings.ToLower(metadataString(metadata, "prompt_cache_ttl"))
	}
	if ttl == "" {
		ttl = strings.ToLower(metadataString(metadata, "cache_ttl"))
	}
	if ttl == "1h" {
		cacheControl = map[string]string{"type": "ephemeral", "ttl": "1h"}
	} else {
		cacheControl = map[string]string{"type": "ephemeral"}
	}
	if auto, ok := metadataBool(metadata, "anthropic_auto_cache"); ok && auto {
		autoTopLevel = true
	} else if auto, ok := metadataBool(metadata, "prompt_cache_auto"); ok && auto {
		autoTopLevel = true
	}
	return true, cacheControl, autoTopLevel
}

func toAnthropicMessages(messages []domain.ChatMessage) ([]anthropicMessage, error) {
	result := make([]anthropicMessage, 0, len(messages))
	for _, message := range messages {
		if message.Role == domain.ChatMessageRoleSystem {
			continue
		}
		if message.Role == domain.ChatMessageRoleTool {
			toolResultBlock := map[string]any{
				"type":        "tool_result",
				"tool_use_id": message.ToolCallID,
				"content":     message.Content,
			}
			if len(result) > 0 && result[len(result)-1].Role == "user" {
				if existingBlocks, ok := result[len(result)-1].Content.([]map[string]any); ok {
					result[len(result)-1].Content = append(existingBlocks, toolResultBlock)
					continue
				}
			}
			result = append(result, anthropicMessage{
				Role:    "user",
				Content: []map[string]any{toolResultBlock},
			})
			continue
		}

		if len(message.ContentBlocks) == 0 && len(message.ToolCalls) == 0 {
			result = append(result, anthropicMessage{Role: message.Role, Content: message.Content})
			continue
		}

		blocksIn := effectiveContentBlocks(message)
		blocks := make([]map[string]any, 0, len(blocksIn)+len(message.ToolCalls))
		for _, block := range blocksIn {
			switch block.Type {
			case domain.ContentBlockText:
				if strings.TrimSpace(block.Text) != "" {
					blocks = append(blocks, map[string]any{
						"type": "text",
						"text": block.Text,
					})
				}
			case domain.ContentBlockImageBase64, domain.ContentBlockImageURL:
				mimeType, b64Data, imgURL, err := resolveContentBlockImage(block)
				if err != nil {
					return nil, err
				}
				if b64Data != "" {
					blocks = append(blocks, map[string]any{
						"type": "image",
						"source": map[string]any{
							"type":       "base64",
							"media_type": mimeType,
							"data":       b64Data,
						},
						"transformations": map[string]any{
							"oversized_image": "error",
						},
					})
				} else {
					blocks = append(blocks, map[string]any{
						"type": "image",
						"source": map[string]any{
							"type": "url",
							"url":  imgURL,
						},
						"transformations": map[string]any{
							"oversized_image": "error",
						},
					})
				}
			default:
				return nil, fmt.Errorf("%w: unsupported content block type %q", domain.ErrInvalid, block.Type)
			}
		}

		for _, call := range message.ToolCalls {
			var input any
			if json.Unmarshal([]byte(call.Function.Arguments), &input) != nil {
				input = map[string]any{}
			}
			blocks = append(blocks, map[string]any{
				"type":  "tool_use",
				"id":    call.ID,
				"name":  call.Function.Name,
				"input": input,
			})
		}
		role := message.Role
		if len(message.ToolCalls) > 0 {
			role = "assistant"
		}
		result = append(result, anthropicMessage{Role: role, Content: blocks})
	}
	return result, nil
}

func markAnthropicMessageCache(msg *anthropicMessage, cacheControl map[string]string) {
	if msg == nil || cacheControl == nil {
		return
	}
	switch v := msg.Content.(type) {
	case string:
		if strings.TrimSpace(v) != "" {
			msg.Content = []map[string]any{{
				"type":          "text",
				"text":          v,
				"cache_control": cacheControl,
			}}
		}
	case []map[string]any:
		if len(v) > 0 {
			last := v[len(v)-1]
			cloned := make(map[string]any, len(last)+1)
			for k, val := range last {
				cloned[k] = val
			}
			cloned["cache_control"] = cacheControl
			v[len(v)-1] = cloned
		}
	}
}

func toAnthropicTools(tools []domain.Tool, cacheEnabled bool, cacheControl map[string]string) []anthropicTool {
	if len(tools) == 0 {
		return nil
	}
	result := make([]anthropicTool, 0, len(tools))
	for i, tool := range tools {
		t := anthropicTool{Name: tool.Function.Name, Description: tool.Function.Description, InputSchema: tool.Function.Parameters}
		if cacheEnabled && i == len(tools)-1 && cacheControl != nil {
			t.CacheControl = cacheControl
		}
		result = append(result, t)
	}
	return result
}

func toAnthropicToolChoice(choice any) any {
	if choice == nil {
		return nil
	}
	if s, ok := choice.(string); ok {
		switch strings.ToLower(strings.TrimSpace(s)) {
		case "auto":
			return map[string]string{"type": "auto"}
		case "required", "any":
			return map[string]string{"type": "any"}
		case "none":
			return map[string]string{"type": "none"}
		default:
			return nil
		}
	}
	return choice
}

// Anthropic reports uncached input separately from cache creation and reads.
// The ledger's Input convention is inclusive, with cached reads as a subset.
func anthropicTokenUsage(uncached, createdTotal, read, output int, breakdown *anthropicCacheCreation) *domain.TokenUsage {
	cc5m := 0
	cc1h := 0
	if breakdown != nil && (breakdown.Ephemeral5mInputTokens > 0 || breakdown.Ephemeral1hInputTokens > 0) {
		cc5m = breakdown.Ephemeral5mInputTokens
		cc1h = breakdown.Ephemeral1hInputTokens
		if createdTotal == 0 {
			createdTotal = cc5m + cc1h
		}
	} else if createdTotal > 0 {
		cc5m = createdTotal
	}
	input := uncached + createdTotal + read
	return &domain.TokenUsage{
		PromptTokens:          input,
		InputTokens:           input,
		CompletionTokens:      output,
		OutputTokens:          output,
		TotalTokens:           input + output,
		CachedTokens:          read,
		PromptCacheHitTokens:  read,
		PromptCacheMissTokens: uncached + createdTotal,
		CacheCreation5mTokens: cc5m,
		CacheCreation1hTokens: cc1h,
	}
}

func buildAnthropicRequest(req nativeTextRequest, stream bool) (anthropicRequest, error) {
	if req.MaxTokens < 1 {
		return anthropicRequest{}, fmt.Errorf("%w: Anthropic messages API requires max_tokens >= 1 (got %d)", domain.ErrInvalid, req.MaxTokens)
	}
	thinkingEnabled, effort, err := resolveAnthropicThinkingEnabled(req)
	if err != nil {
		return anthropicRequest{}, err
	}

	var thinking *anthropicThinking
	var outputConfig *anthropicOutputConfig
	var tempPtr *float64
	var topPPtr *float64

	if thinkingEnabled {
		mode := strings.ToLower(metadataString(req.Metadata, "anthropic_thinking_mode"))
		switch mode {
		case "adaptive":
			// Claude 4.6+/4.7 adaptive thinking: never send budget_tokens; express depth via output_config.effort.
			thinking = &anthropicThinking{Type: "adaptive"}
			if mappedEffort := mapAnthropicAdaptiveEffort(effort); mappedEffort != "" {
				outputConfig = &anthropicOutputConfig{Effort: mappedEffort}
			}
		case "", "enabled", "budget":
			if req.MaxTokens <= 1024 {
				return anthropicRequest{}, fmt.Errorf("%w: Anthropic thinking needs max_tokens above 1024", domain.ErrCapability)
			}
			budget := calculateAnthropicBudget(effort, req.MaxTokens, req.Metadata)
			thinking = &anthropicThinking{Type: "enabled", BudgetTokens: budget}
		default:
			return anthropicRequest{}, fmt.Errorf("%w: unsupported anthropic_thinking_mode %q", domain.ErrInvalid, mode)
		}
		tempPtr = nil
		topPPtr = nil
	} else {
		if req.Temperature > 0 {
			t := req.Temperature
			tempPtr = &t
		}
		if req.TopP > 0 {
			tp := req.TopP
			topPPtr = &tp
		}
	}

	messages, err := toAnthropicMessages(req.Messages)
	if err != nil {
		return anthropicRequest{}, err
	}

	cacheEnabled, cacheControl, autoTopLevel := resolveAnthropicCacheControl(req.Metadata)
	if cacheEnabled && !autoTopLevel && cacheControl != nil && len(messages) >= 2 {
		// Pin an explicit cache breakpoint on the latest stable turn before the new trailing turn.
		markAnthropicMessageCache(&messages[len(messages)-2], cacheControl)
	}
	var systemPrompt any
	if strings.TrimSpace(req.SystemPrompt) != "" {
		sysBlock := map[string]any{
			"type": "text",
			"text": req.SystemPrompt,
		}
		if cacheEnabled && cacheControl != nil {
			sysBlock["cache_control"] = cacheControl
		}
		systemPrompt = []map[string]any{sysBlock}
	}

	var topLevelCacheControl any
	if cacheEnabled && autoTopLevel && cacheControl != nil {
		topLevelCacheControl = cacheControl
	}

	return anthropicRequest{
		Model:         req.Model,
		System:        systemPrompt,
		Messages:      messages,
		Tools:         toAnthropicTools(req.Tools, cacheEnabled, cacheControl),
		ToolChoice:    toAnthropicToolChoice(req.ToolChoice),
		Thinking:      thinking,
		OutputConfig:  outputConfig,
		CacheControl:  topLevelCacheControl,
		MaxTokens:     req.MaxTokens,
		Temperature:   tempPtr,
		TopP:          topPPtr,
		StopSequences: req.Stop,
		Stream:        stream,
	}, nil
}

func mapAnthropicAdaptiveEffort(effort string) string {
	switch strings.ToLower(strings.TrimSpace(effort)) {
	case "", "off", "none":
		return ""
	case "minimal", "low":
		return "low"
	case "medium":
		return "medium"
	case "high":
		return "high"
	case "xhigh":
		return "xhigh"
	case "max", "ultra":
		return "max"
	default:
		return strings.ToLower(strings.TrimSpace(effort))
	}
}

func (r *ProviderRouter) anthropicChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	payload, err := buildAnthropicRequest(req, false)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}

	var decoded anthropicResponse
	if _, err = r.doJSON(ctx, target, "/messages", body, func(request *http.Request) {
		request.Header.Set("x-api-key", target.apiKey)
		request.Header.Set("anthropic-version", "2023-06-01")
	}, &decoded); err != nil {
		return domain.TextGenerationResponse{}, err
	}
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = strings.TrimSpace(decoded.Error.Type)
		}
		if msg == "" {
			msg = "upstream anthropic error"
		}
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, strings.TrimSpace(decoded.Error.Type), msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	result := domain.TextGenerationResponse{
		Model:        decoded.Model,
		FinishReason: decoded.Stop,
		Usage: anthropicTokenUsage(
			decoded.Usage.InputTokens,
			decoded.Usage.CacheCreationInputTokens,
			decoded.Usage.CacheReadInputTokens,
			decoded.Usage.OutputTokens,
			decoded.Usage.CacheCreation,
		),
	}
	for _, block := range decoded.Content {
		if block.Type == "thinking" {
			result.Thinking += block.Thinking
		}
		if block.Type == "text" {
			result.Content += block.Text
		}
		if block.Type == "tool_use" {
			result.ToolCalls = append(result.ToolCalls, domain.ToolCall{
				ID:   block.ID,
				Type: "function",
				Function: domain.ToolCallFunction{
					Name:      block.Name,
					Arguments: string(block.Input),
				},
			})
		}
	}
	if strings.TrimSpace(result.Content) == "" && strings.TrimSpace(result.Thinking) == "" && len(result.ToolCalls) == 0 {
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "anthropic response contained no content or tool calls"), http.StatusBadGateway, "upstream_empty_response", "llm.generation_failed")
	}
	return result, nil
}

func (r *ProviderRouter) anthropicStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	payload, err := buildAnthropicRequest(req, true)
	if err != nil {
		return err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}

	var uncachedInput, cacheCreation, cacheRead, outputTokens int
	var breakdown *anthropicCacheCreation
	usageSeen := false
	buildTokenUsage := func() *domain.TokenUsage {
		return anthropicTokenUsage(uncachedInput, cacheCreation, cacheRead, outputTokens, breakdown)
	}
	buildGenUsage := func(tu *domain.TokenUsage) domain.GenerationUsage {
		return domain.GenerationUsage{
			InputTokens:  tu.InputTokens,
			OutputTokens: tu.OutputTokens,
			TotalTokens:  tu.TotalTokens,
			CachedTokens: tu.CachedTokens,
		}
	}

	defer func() {
		if err != nil && usageSeen {
			// Report measured usage without treating an interrupted stream as done.
			tu := buildTokenUsage()
			if req.OnTokenUsage != nil {
				req.OnTokenUsage(tu)
			}
			gu := buildGenUsage(tu)
			_ = onEvent(domain.StreamEvent{Type: domain.StreamEventUsage, Usage: &gu})
		}
	}()
	doneSent := false
	toolBuilders := make(map[int]*toolCallBuilder)

	err = r.nativeSSE(ctx, target, "/messages", body, func(request *http.Request) {
		request.Header.Set("anthropic-version", "2023-06-01")
	}, func(event string, data []byte) error {
		if event == "error" {
			var errPayload struct {
				Error struct {
					Type    string `json:"type"`
					Message string `json:"message"`
				} `json:"error"`
			}
			_ = json.Unmarshal(data, &errPayload)
			msg := errPayload.Error.Message
			if msg == "" {
				msg = string(data)
			}
			return platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, strings.TrimSpace(errPayload.Error.Type), msg), http.StatusBadGateway, "upstream_stream_error", "llm.generation_failed")
		}

		var ssePayload struct {
			Index        int `json:"index"`
			ContentBlock struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"content_block"`
			Message struct {
				Usage anthropicUsagePayload `json:"usage"`
			} `json:"message"`
			Delta struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				Thinking    string `json:"thinking"`
				PartialJSON string `json:"partial_json"`
			} `json:"delta"`
			Usage anthropicUsagePayload `json:"usage"`
		}
		if uErr := json.Unmarshal(data, &ssePayload); uErr != nil {
			return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "malformed anthropic SSE frame: "+uErr.Error()), http.StatusBadGateway, "upstream_stream_decode_failed", "llm.generation_failed")
		}

		if event == "message_start" {
			uncachedInput = ssePayload.Message.Usage.InputTokens
			cacheCreation = ssePayload.Message.Usage.CacheCreationInputTokens
			cacheRead = ssePayload.Message.Usage.CacheReadInputTokens
			if ssePayload.Message.Usage.CacheCreation != nil {
				breakdown = ssePayload.Message.Usage.CacheCreation
			}
			usageSeen = uncachedInput > 0 || cacheCreation > 0 || cacheRead > 0 || breakdown != nil
		}
		if event == "message_delta" {
			if ssePayload.Usage.InputTokens > 0 {
				uncachedInput = ssePayload.Usage.InputTokens
			}
			if ssePayload.Usage.CacheCreationInputTokens > 0 {
				cacheCreation = ssePayload.Usage.CacheCreationInputTokens
			}
			if ssePayload.Usage.CacheReadInputTokens > 0 {
				cacheRead = ssePayload.Usage.CacheReadInputTokens
			}
			if ssePayload.Usage.CacheCreation != nil {
				breakdown = ssePayload.Usage.CacheCreation
			}
			if ssePayload.Usage.OutputTokens > 0 {
				outputTokens = ssePayload.Usage.OutputTokens
			}
			usageSeen = usageSeen || uncachedInput > 0 || cacheCreation > 0 || cacheRead > 0 || outputTokens > 0 || breakdown != nil
		}

		if event == "content_block_start" && ssePayload.ContentBlock.Type == "tool_use" {
			toolBuilders[ssePayload.Index] = &toolCallBuilder{
				id:   ssePayload.ContentBlock.ID,
				name: ssePayload.ContentBlock.Name,
			}
		}
		if event == "content_block_delta" {
			if ssePayload.Delta.Type == "input_json_delta" {
				if b, ok := toolBuilders[ssePayload.Index]; ok {
					b.arguments.WriteString(ssePayload.Delta.PartialJSON)
				}
			}
			if ssePayload.Delta.Text != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: ssePayload.Delta.Text}); err != nil {
					return err
				}
			}
			if ssePayload.Delta.Thinking != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventThink, Delta: ssePayload.Delta.Thinking}); err != nil {
					return err
				}
			}
		}
		if event == "message_stop" {
			indices := make([]int, 0, len(toolBuilders))
			for idx := range toolBuilders {
				indices = append(indices, idx)
			}
			sort.Ints(indices)
			for _, idx := range indices {
				b := toolBuilders[idx]
				if err := onEvent(domain.StreamEvent{
					Type:       domain.StreamEventToolCall,
					ToolCallID: b.id,
					ToolName:   b.name,
					ToolArgs:   b.arguments.String(),
				}); err != nil {
					return err
				}
			}
			doneSent = true
			tu := buildTokenUsage()
			if req.OnTokenUsage != nil {
				req.OnTokenUsage(tu)
			}
			gu := buildGenUsage(tu)
			return onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &gu})
		}
		return nil
	})
	if err == nil && !doneSent {
		return fmt.Errorf("anthropic stream ended prematurely without message_stop: %w", io.ErrUnexpectedEOF)
	}
	return err
}
