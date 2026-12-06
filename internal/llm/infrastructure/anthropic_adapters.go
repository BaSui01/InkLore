package infrastructure

import (
	"context"
	"encoding/json"
	"fmt"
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

type anthropicRequest struct {
	Model         string             `json:"model"`
	System        any                `json:"system,omitempty"`
	Messages      []anthropicMessage `json:"messages"`
	Tools         []anthropicTool    `json:"tools,omitempty"`
	ToolChoice    any                `json:"tool_choice,omitempty"`
	Thinking      *anthropicThinking `json:"thinking,omitempty"`
	MaxTokens     int                `json:"max_tokens"`
	Temperature   *float64           `json:"temperature,omitempty"`
	TopP          *float64           `json:"top_p,omitempty"`
	StopSequences []string           `json:"stop_sequences,omitempty"`
	Stream        bool               `json:"stream,omitempty"`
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
	Usage struct {
		InputTokens              int `json:"input_tokens"`
		OutputTokens             int `json:"output_tokens"`
		CacheCreationInputTokens int `json:"cache_creation_input_tokens,omitempty"`
		CacheReadInputTokens     int `json:"cache_read_input_tokens,omitempty"`
	} `json:"usage"`
}

func isAnthropicThinkingEnabled(req nativeTextRequest) bool {
	if req.ThinkingEnabled != nil {
		return *req.ThinkingEnabled
	}
	m := strings.ToLower(req.Model)
	return strings.Contains(m, "claude-3-7") || strings.Contains(m, "claude-4")
}

func calculateAnthropicBudget(effort string, maxTokens int) int {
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

func toAnthropicMessages(messages []domain.ChatMessage) []anthropicMessage {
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

		if len(message.ToolCalls) == 0 {
			result = append(result, anthropicMessage{Role: message.Role, Content: message.Content})
			continue
		}

		blocks := make([]map[string]any, 0, len(message.ToolCalls)+1)
		if strings.TrimSpace(message.Content) != "" {
			blocks = append(blocks, map[string]any{"type": "text", "text": message.Content})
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
		result = append(result, anthropicMessage{Role: "assistant", Content: blocks})
	}
	return result
}

func toAnthropicTools(tools []domain.Tool) []anthropicTool {
	if len(tools) == 0 {
		return nil
	}
	result := make([]anthropicTool, 0, len(tools))
	for i, tool := range tools {
		t := anthropicTool{Name: tool.Function.Name, Description: tool.Function.Description, InputSchema: tool.Function.Parameters}
		if i == len(tools)-1 {
			t.CacheControl = map[string]string{"type": "ephemeral"}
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
func anthropicTokenUsage(uncached, created, read, output int) *domain.TokenUsage {
	input := uncached + created + read
	return &domain.TokenUsage{
		PromptTokens: input, InputTokens: input,
		CompletionTokens: output, OutputTokens: output,
		TotalTokens: input + output, CachedTokens: read,
		PromptCacheHitTokens: read, PromptCacheMissTokens: uncached + created,
	}
}

func (r *ProviderRouter) anthropicChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	maxTokens := req.MaxTokens
	if maxTokens < 1 {
		maxTokens = 8192
	}

	var thinking *anthropicThinking
	var tempPtr *float64
	var topPPtr *float64

	if isAnthropicThinkingEnabled(req) {
		if maxTokens <= 1024 {
			return domain.TextGenerationResponse{}, fmt.Errorf("%w: Anthropic thinking needs max_tokens above 1024", domain.ErrCapability)
		}
		budget := calculateAnthropicBudget(req.ReasoningEffort, maxTokens)
		thinking = &anthropicThinking{Type: "enabled", BudgetTokens: budget}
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

	var systemPrompt any
	if strings.TrimSpace(req.SystemPrompt) != "" {
		systemPrompt = []map[string]any{{
			"type":          "text",
			"text":          req.SystemPrompt,
			"cache_control": map[string]string{"type": "ephemeral"},
		}}
	}

	body, err := json.Marshal(anthropicRequest{
		Model:         req.Model,
		System:        systemPrompt,
		Messages:      toAnthropicMessages(req.Messages),
		Tools:         toAnthropicTools(req.Tools),
		ToolChoice:    toAnthropicToolChoice(req.ToolChoice),
		Thinking:      thinking,
		MaxTokens:     maxTokens,
		Temperature:   tempPtr,
		TopP:          topPPtr,
		StopSequences: req.Stop,
		Stream:        false,
	})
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

	result := domain.TextGenerationResponse{
		Model:        decoded.Model,
		FinishReason: decoded.Stop,
		Usage: anthropicTokenUsage(decoded.Usage.InputTokens, decoded.Usage.CacheCreationInputTokens,
			decoded.Usage.CacheReadInputTokens, decoded.Usage.OutputTokens),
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
	return result, nil
}

func (r *ProviderRouter) anthropicStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	maxTokens := req.MaxTokens
	if maxTokens < 1 {
		maxTokens = 8192
	}
	var thinking *anthropicThinking
	var tempPtr *float64
	var topPPtr *float64

	if isAnthropicThinkingEnabled(req) {
		if maxTokens <= 1024 {
			return fmt.Errorf("%w: Anthropic thinking needs max_tokens above 1024", domain.ErrCapability)
		}
		budget := calculateAnthropicBudget(req.ReasoningEffort, maxTokens)
		thinking = &anthropicThinking{Type: "enabled", BudgetTokens: budget}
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

	var systemPrompt any
	if strings.TrimSpace(req.SystemPrompt) != "" {
		systemPrompt = []map[string]any{{
			"type":          "text",
			"text":          req.SystemPrompt,
			"cache_control": map[string]string{"type": "ephemeral"},
		}}
	}

	body, err := json.Marshal(anthropicRequest{
		Model:         req.Model,
		System:        systemPrompt,
		Messages:      toAnthropicMessages(req.Messages),
		Tools:         toAnthropicTools(req.Tools),
		ToolChoice:    toAnthropicToolChoice(req.ToolChoice),
		Thinking:      thinking,
		MaxTokens:     maxTokens,
		Temperature:   tempPtr,
		TopP:          topPPtr,
		StopSequences: req.Stop,
		Stream:        true,
	})
	if err != nil {
		return err
	}

	usage := domain.GenerationUsage{}
	var uncachedInput, cacheCreation, cacheRead int
	usageSeen := false
	defer func() {
		if err != nil && usageSeen {
			// Report measured usage without treating an interrupted stream as done.
			usage.TotalTokens = usage.InputTokens + usage.OutputTokens
			_ = onEvent(domain.StreamEvent{Type: domain.StreamEventUsage, Usage: &usage})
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
			return platformerr.New(http.StatusInternalServerError, "upstream_stream_error", msg)
		}

		var payload struct {
			Index        int `json:"index"`
			ContentBlock struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"content_block"`
			Message struct {
				Usage struct {
					InputTokens              int `json:"input_tokens"`
					CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
					CacheReadInputTokens     int `json:"cache_read_input_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Delta struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				Thinking    string `json:"thinking"`
				PartialJSON string `json:"partial_json"`
			} `json:"delta"`
			Usage struct {
				InputTokens              int `json:"input_tokens"`
				CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
				CacheReadInputTokens     int `json:"cache_read_input_tokens"`
				OutputTokens             int `json:"output_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal(data, &payload) != nil {
			return nil
		}

		if event == "message_start" {
			uncachedInput = payload.Message.Usage.InputTokens
			cacheCreation = payload.Message.Usage.CacheCreationInputTokens
			cacheRead = payload.Message.Usage.CacheReadInputTokens
			usageSeen = uncachedInput > 0 || cacheCreation > 0 || cacheRead > 0
		}
		if event == "message_delta" {
			if payload.Usage.InputTokens > 0 {
				uncachedInput = payload.Usage.InputTokens
			}
			if payload.Usage.CacheCreationInputTokens > 0 {
				cacheCreation = payload.Usage.CacheCreationInputTokens
			}
			if payload.Usage.CacheReadInputTokens > 0 {
				cacheRead = payload.Usage.CacheReadInputTokens
			}
			usage.OutputTokens = payload.Usage.OutputTokens
			usageSeen = usageSeen || uncachedInput > 0 || cacheCreation > 0 || cacheRead > 0 || usage.OutputTokens > 0
		}
		usage.InputTokens = uncachedInput + cacheCreation + cacheRead
		usage.CachedTokens = cacheRead

		if event == "content_block_start" && payload.ContentBlock.Type == "tool_use" {
			toolBuilders[payload.Index] = &toolCallBuilder{
				id:   payload.ContentBlock.ID,
				name: payload.ContentBlock.Name,
			}
		}
		if event == "content_block_delta" {
			if payload.Delta.Type == "input_json_delta" {
				if b, ok := toolBuilders[payload.Index]; ok {
					b.arguments.WriteString(payload.Delta.PartialJSON)
				}
			}
			if payload.Delta.Text != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: payload.Delta.Text}); err != nil {
					return err
				}
			}
			if payload.Delta.Thinking != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventThink, Delta: payload.Delta.Thinking}); err != nil {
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
				_ = onEvent(domain.StreamEvent{
					Type:       domain.StreamEventToolCall,
					ToolCallID: b.id,
					ToolName:   b.name,
					ToolArgs:   b.arguments.String(),
				})
			}
			doneSent = true
			usage.TotalTokens = usage.InputTokens + usage.OutputTokens
			return onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &usage})
		}
		return nil
	})
	if err == nil && !doneSent {
		usage.TotalTokens = usage.InputTokens + usage.OutputTokens
		err = onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &usage})
	}
	return err
}
