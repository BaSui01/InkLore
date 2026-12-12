package infrastructure

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

// --- OpenAI Responses API Protocol ---

type responsesInput struct {
	Role      string `json:"role,omitempty"`
	Content   any    `json:"content,omitempty"`
	Type      string `json:"type,omitempty"`
	CallID    string `json:"call_id,omitempty"`
	Name      string `json:"name,omitempty"`
	Arguments string `json:"arguments,omitempty"`
	Output    string `json:"output,omitempty"`
}

type responsesTool struct {
	Type        string `json:"type"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Parameters  any    `json:"parameters,omitempty"`
}

type responsesReasoning struct {
	Effort  string `json:"effort,omitempty"`
	Summary string `json:"summary,omitempty"`
}

type responsesTextConfig struct {
	Format any `json:"format,omitempty"`
}

type responsesRequest struct {
	Model             string               `json:"model"`
	Instructions      string               `json:"instructions,omitempty"`
	Input             []responsesInput     `json:"input"`
	Tools             []responsesTool      `json:"tools,omitempty"`
	ToolChoice        any                  `json:"tool_choice,omitempty"`
	ParallelToolCalls bool                 `json:"parallel_tool_calls"`
	Reasoning         *responsesReasoning  `json:"reasoning,omitempty"`
	Text              *responsesTextConfig `json:"text,omitempty"`
	ServiceTier       string               `json:"service_tier,omitempty"`
	Temperature       float64              `json:"temperature,omitempty"`
	TopP              float64              `json:"top_p,omitempty"`
	PresencePenalty   float64              `json:"presence_penalty,omitempty"`
	FrequencyPenalty  float64              `json:"frequency_penalty,omitempty"`
	Seed              *int                 `json:"seed,omitempty"`
	Stop              []string             `json:"stop,omitempty"`
	MaxOutputTokens   int                  `json:"max_output_tokens"`
	PromptCacheKey    string               `json:"prompt_cache_key,omitempty"`
	Stream            bool                 `json:"stream,omitempty"`
}

type responsesUsagePayload struct {
	InputTokens        int `json:"input_tokens"`
	OutputTokens       int `json:"output_tokens"`
	TotalTokens        int `json:"total_tokens"`
	InputTokensDetails struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"input_tokens_details,omitempty"`
	OutputTokensDetails struct {
		ReasoningTokens int `json:"reasoning_tokens"`
	} `json:"output_tokens_details,omitempty"`
}

type responsesResponse struct {
	ID     string `json:"id"`
	Model  string `json:"model"`
	Status string `json:"status,omitempty"`
	Output []struct {
		Type      string `json:"type"`
		Name      string `json:"name"`
		CallID    string `json:"call_id"`
		Arguments string `json:"arguments"`
		Summary   []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"summary,omitempty"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	} `json:"output"`
	Usage responsesUsagePayload `json:"usage"`
	Error *struct {
		Message string `json:"message"`
		Type    string `json:"type"`
		Code    string `json:"code"`
	} `json:"error,omitempty"`
}

func extractResponsesTokenUsage(u responsesUsagePayload) *domain.TokenUsage {
	cached := u.InputTokensDetails.CachedTokens
	miss := 0
	if u.InputTokens >= cached {
		miss = u.InputTokens - cached
	}
	total := u.TotalTokens
	if total == 0 {
		total = u.InputTokens + u.OutputTokens
	}
	return &domain.TokenUsage{
		PromptTokens:          u.InputTokens,
		CompletionTokens:      u.OutputTokens,
		TotalTokens:           total,
		ReasoningTokens:       u.OutputTokensDetails.ReasoningTokens,
		CachedTokens:          cached,
		PromptCacheHitTokens:  cached,
		PromptCacheMissTokens: miss,
		InputTokens:           u.InputTokens,
		OutputTokens:          u.OutputTokens,
	}
}

func toResponsesInput(req nativeTextRequest) ([]responsesInput, error) {
	result := make([]responsesInput, 0, len(req.Messages))
	for _, message := range req.Messages {
		if message.Role == domain.ChatMessageRoleTool {
			result = append(result, responsesInput{
				Type:   "function_call_output",
				CallID: message.ToolCallID,
				Output: message.Content,
			})
			continue
		}

		blocks := effectiveContentBlocks(message)
		if len(blocks) > 0 || len(message.ToolCalls) == 0 {
			contentItems := make([]map[string]any, 0, len(blocks))
			for _, block := range blocks {
				switch block.Type {
				case domain.ContentBlockText:
					contentItems = append(contentItems, map[string]any{
						"type": "input_text",
						"text": block.Text,
					})
				case domain.ContentBlockImageBase64, domain.ContentBlockImageURL:
					_, _, imgURL, err := resolveContentBlockImage(block)
					if err != nil {
						return nil, err
					}
					detail, err := normalizeImageDetail(block.Detail)
					if err != nil {
						return nil, err
					}
					item := map[string]any{
						"type":      "input_image",
						"image_url": imgURL,
					}
					if detail != "" {
						item["detail"] = detail
					}
					contentItems = append(contentItems, item)
				default:
					return nil, fmt.Errorf("%w: unsupported content block type %q", domain.ErrInvalid, block.Type)
				}
			}
			if len(contentItems) == 0 {
				contentItems = append(contentItems, map[string]any{
					"type": "input_text",
					"text": message.Content,
				})
			}
			result = append(result, responsesInput{
				Role:    message.Role,
				Content: contentItems,
			})
		}

		for _, call := range message.ToolCalls {
			result = append(result, responsesInput{
				Type:      "function_call",
				CallID:    call.ID,
				Name:      call.Function.Name,
				Arguments: call.Function.Arguments,
			})
		}
	}
	return result, nil
}

func buildResponsesTextConfig(rf *domain.ResponseFormat) (*responsesTextConfig, error) {
	if rf == nil {
		return nil, nil
	}
	switch strings.ToLower(strings.TrimSpace(rf.Type)) {
	case domain.ResponseFormatText:
		return &responsesTextConfig{
			Format: map[string]any{"type": "text"},
		}, nil
	case domain.ResponseFormatJSONObject:
		return &responsesTextConfig{
			Format: map[string]any{"type": "json_object"},
		}, nil
	case domain.ResponseFormatJSONSchema:
		if rf.JSONSchema == nil || rf.JSONSchema.Schema == nil || strings.TrimSpace(rf.JSONSchema.Name) == "" {
			return nil, fmt.Errorf("%w: json_schema response_format requires name and schema", domain.ErrStructured)
		}
		return &responsesTextConfig{
			Format: map[string]any{
				"type":   "json_schema",
				"name":   strings.TrimSpace(rf.JSONSchema.Name),
				"strict": true,
				"schema": rf.JSONSchema.Schema,
			},
		}, nil
	default:
		return nil, fmt.Errorf("%w: unsupported response_format type %q", domain.ErrStructured, rf.Type)
	}
}

func buildResponsesRequest(req nativeTextRequest, stream bool) (responsesRequest, error) {
	if req.MaxTokens < 16 {
		return responsesRequest{}, fmt.Errorf("%w: OpenAI Responses API requires max_output_tokens >= 16 (got %d)", domain.ErrInvalid, req.MaxTokens)
	}
	effort, err := validateTargetReasoningEffort(req.SupportedThinkingEfforts, req.ReasoningEffort)
	if err != nil {
		return responsesRequest{}, err
	}
	inputs, err := toResponsesInput(req)
	if err != nil {
		return responsesRequest{}, err
	}
	textCfg, err := buildResponsesTextConfig(req.ResponseFormat)
	if err != nil {
		return responsesRequest{}, err
	}

	tools := make([]responsesTool, 0, len(req.Tools))
	for _, tool := range req.Tools {
		tools = append(tools, responsesTool{
			Type:        "function",
			Name:        tool.Function.Name,
			Description: tool.Function.Description,
			Parameters:  tool.Function.Parameters,
		})
	}

	var reasoning *responsesReasoning
	if effort != "" && (req.ThinkingEnabled == nil || *req.ThinkingEnabled) {
		reasoning = &responsesReasoning{Effort: effort, Summary: "auto"}
	} else if req.ThinkingEnabled != nil && *req.ThinkingEnabled {
		reasoning = &responsesReasoning{Summary: "auto"}
	}

	parallelTools := true
	if req.ParallelToolCalls != nil {
		parallelTools = *req.ParallelToolCalls
	}

	temp := req.Temperature
	topP := req.TopP
	if reasoning != nil {
		temp = 0
		topP = 0
	}

	return responsesRequest{
		Model:             req.Model,
		Instructions:      req.SystemPrompt,
		Input:             inputs,
		Tools:             tools,
		ToolChoice:        req.ToolChoice,
		ParallelToolCalls: parallelTools,
		Reasoning:         reasoning,
		Text:              textCfg,
		ServiceTier:       resolveServiceTier(req.ServiceTier, false),
		Temperature:       temp,
		TopP:              topP,
		PresencePenalty:   req.PresencePenalty,
		FrequencyPenalty:  req.FrequencyPenalty,
		Seed:              req.Seed,
		Stop:              req.Stop,
		MaxOutputTokens:   req.MaxTokens,
		PromptCacheKey:    strings.TrimSpace(req.RequestID),
		Stream:            stream,
	}, nil
}

func (r *ProviderRouter) responsesChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	payload, err := buildResponsesRequest(req, false)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	var decoded responsesResponse
	if _, err = r.doJSON(ctx, target, openAIAPIRelativePath(target.baseURL, "/responses"), body, nil, &decoded); err != nil {
		return domain.TextGenerationResponse{}, err
	}
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = strings.TrimSpace(decoded.Error.Type)
		}
		if msg == "" {
			msg = strings.TrimSpace(decoded.Error.Code)
		}
		if msg == "" {
			msg = "upstream responses error"
		}
		codeDetail := strings.TrimSpace(decoded.Error.Type + " " + decoded.Error.Code)
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, codeDetail, msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}
	if st := strings.ToLower(strings.TrimSpace(decoded.Status)); st == "failed" || st == "incomplete" || st == "cancelled" {
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "responses endpoint returned status "+st), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	result := domain.TextGenerationResponse{
		Model: decoded.Model,
		Usage: extractResponsesTokenUsage(decoded.Usage),
	}
	if result.Model == "" {
		result.Model = req.Model
	}
	for _, item := range decoded.Output {
		switch item.Type {
		case "message":
			for _, part := range item.Content {
				if part.Type == "output_text" {
					result.Content += part.Text
				}
			}
		case "reasoning":
			for _, s := range item.Summary {
				result.Thinking += s.Text
			}
			for _, part := range item.Content {
				if part.Text != "" {
					result.Thinking += part.Text
				}
			}
		case "function_call":
			result.ToolCalls = append(result.ToolCalls, domain.ToolCall{
				ID:   item.CallID,
				Type: "function",
				Function: domain.ToolCallFunction{
					Name:      item.Name,
					Arguments: item.Arguments,
				},
			})
		}
	}
	if strings.TrimSpace(result.Content) == "" && strings.TrimSpace(result.Thinking) == "" && len(result.ToolCalls) == 0 {
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "responses endpoint returned no output"), http.StatusBadGateway, "upstream_empty_response", "llm.generation_failed")
	}
	return result, nil
}

func (r *ProviderRouter) responsesStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	payload, err := buildResponsesRequest(req, true)
	if err != nil {
		return err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	usage := domain.GenerationUsage{}
	doneSent := false
	toolCallArgs := make(map[string]*strings.Builder)

	err = r.nativeSSE(ctx, target, openAIAPIRelativePath(target.baseURL, "/responses"), body, nil, func(event string, data []byte) error {
		if event == "error" {
			var errPayload struct {
				Error struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			_ = json.Unmarshal(data, &errPayload)
			msg := errPayload.Error.Message
			if msg == "" {
				msg = string(data)
			}
			return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, msg), http.StatusInternalServerError, "upstream_stream_error", "llm.generation_failed")
		}

		var ssePayload struct {
			Delta  string `json:"delta"`
			ItemID string `json:"item_id"`
			CallID string `json:"call_id"`
			Name   string `json:"name"`
			Item   struct {
				ID        string `json:"id"`
				Type      string `json:"type"`
				CallID    string `json:"call_id"`
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"item"`
			Response responsesResponse `json:"response"`
		}
		if uErr := json.Unmarshal(data, &ssePayload); uErr != nil {
			return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "malformed responses SSE frame: "+uErr.Error()), http.StatusBadGateway, "upstream_stream_decode_failed", "llm.generation_failed")
		}

		switch event {
		case "response.reasoning.delta", "response.reasoning_summary_text.delta":
			if ssePayload.Delta != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventThink, Delta: ssePayload.Delta}); err != nil {
					return err
				}
			}
		case "response.output_text.delta":
			if ssePayload.Delta != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: ssePayload.Delta}); err != nil {
					return err
				}
			}
		case "response.function_call_arguments.delta":
			key := ssePayload.CallID
			if key == "" {
				key = ssePayload.ItemID
			}
			if key != "" {
				b, exists := toolCallArgs[key]
				if !exists {
					b = &strings.Builder{}
					toolCallArgs[key] = b
				}
				b.WriteString(ssePayload.Delta)
			}
		case "response.output_item.done":
			callID := ssePayload.Item.CallID
			if callID == "" {
				callID = ssePayload.CallID
			}
			name := ssePayload.Item.Name
			if name == "" {
				name = ssePayload.Name
			}
			if callID != "" && (ssePayload.Item.Type == "" || ssePayload.Item.Type == "function_call") {
				args := ssePayload.Item.Arguments
				if args == "" {
					if b, exists := toolCallArgs[callID]; exists {
						args = b.String()
					} else if ssePayload.Item.ID != "" {
						if b, exists := toolCallArgs[ssePayload.Item.ID]; exists {
							args = b.String()
						}
					}
				}
				if err := onEvent(domain.StreamEvent{
					Type:       domain.StreamEventToolCall,
					ToolCallID: callID,
					ToolName:   name,
					ToolArgs:   args,
				}); err != nil {
					return err
				}
			}
		case "response.failed", "response.incomplete":
			msg := "responses stream " + event
			codeDetail := ""
			if ssePayload.Response.Error != nil {
				if m := strings.TrimSpace(ssePayload.Response.Error.Message); m != "" {
					msg = m
				}
				codeDetail = strings.TrimSpace(ssePayload.Response.Error.Type + " " + ssePayload.Response.Error.Code)
			}
			return platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, codeDetail, msg), http.StatusBadGateway, "upstream_stream_error", "llm.generation_failed")
		case "response.completed":
			fullUsage := extractResponsesTokenUsage(ssePayload.Response.Usage)
			if req.OnTokenUsage != nil {
				req.OnTokenUsage(fullUsage)
			}
			usage = domain.GenerationUsage{
				InputTokens:  fullUsage.InputTokens,
				OutputTokens: fullUsage.OutputTokens,
				TotalTokens:  fullUsage.TotalTokens,
				CachedTokens: fullUsage.CachedTokens,
			}
			doneSent = true
			return onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &usage})
		}

		if ssePayload.Delta != "" && event == "" {
			return onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: ssePayload.Delta})
		}
		return nil
	})
	if err == nil && !doneSent {
		return fmt.Errorf("responses stream ended prematurely without response.completed: %w", io.ErrUnexpectedEOF)
	}
	return err
}
