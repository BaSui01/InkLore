package infrastructure

import (
	"context"
	"encoding/json"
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

type responsesRequest struct {
	Model             string              `json:"model"`
	Instructions      string              `json:"instructions,omitempty"`
	Input             []responsesInput    `json:"input"`
	Tools             []responsesTool     `json:"tools,omitempty"`
	ToolChoice        any                 `json:"tool_choice,omitempty"`
	ParallelToolCalls bool                `json:"parallel_tool_calls"`
	Reasoning         *responsesReasoning `json:"reasoning,omitempty"`
	Temperature       float64             `json:"temperature,omitempty"`
	TopP              float64             `json:"top_p,omitempty"`
	PresencePenalty   float64             `json:"presence_penalty,omitempty"`
	FrequencyPenalty  float64             `json:"frequency_penalty,omitempty"`
	Seed              *int                `json:"seed,omitempty"`
	Stop              []string            `json:"stop,omitempty"`
	MaxOutputTokens   int                 `json:"max_output_tokens,omitempty"`
	Stream            bool                `json:"stream,omitempty"`
}

type responsesResponse struct {
	ID     string `json:"id"`
	Model  string `json:"model"`
	Output []struct {
		Type      string `json:"type"`
		Name      string `json:"name"`
		CallID    string `json:"call_id"`
		Arguments string `json:"arguments"`
		Content   []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	} `json:"output"`
	Usage struct {
		InputTokens       int `json:"input_tokens"`
		OutputTokens      int `json:"output_tokens"`
		TotalTokens       int `json:"total_tokens"`
		InputTokenDetails struct {
			CachedTokens int `json:"cached_tokens"`
		} `json:"input_token_details,omitempty"`
		OutputTokenDetails struct {
			ReasoningTokens int `json:"reasoning_tokens"`
		} `json:"output_token_details,omitempty"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
		Type    string `json:"type"`
	} `json:"error,omitempty"`
}

func toResponsesInput(req nativeTextRequest) []responsesInput {
	result := make([]responsesInput, 0, len(req.Messages))
	for _, message := range req.Messages {
		if message.Role == domain.ChatMessageRoleTool {
			result = append(result, responsesInput{Type: "function_call_output", CallID: message.ToolCallID, Output: message.Content})
			continue
		}
		result = append(result, responsesInput{Role: message.Role, Content: []map[string]string{{"type": "input_text", "text": message.Content}}})
		for _, call := range message.ToolCalls {
			result = append(result, responsesInput{Type: "function_call", CallID: call.ID, Name: call.Function.Name, Arguments: call.Function.Arguments})
		}
	}
	return result
}

func (r *ProviderRouter) responsesChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	maxTokens := req.MaxTokens
	if maxTokens < 1 {
		maxTokens = 8192
	}
	tools := make([]responsesTool, 0, len(req.Tools))
	for _, tool := range req.Tools {
		tools = append(tools, responsesTool{Type: "function", Name: tool.Function.Name, Description: tool.Function.Description, Parameters: tool.Function.Parameters})
	}
	var reasoning *responsesReasoning
	if effort := normalizeOpenAIReasoningEffort(req.Model, req.ReasoningEffort); effort != "" {
		reasoning = &responsesReasoning{Effort: effort, Summary: "auto"}
	}

	parallelTools := true
	if req.ParallelToolCalls != nil {
		parallelTools = *req.ParallelToolCalls
	}
	body, err := json.Marshal(responsesRequest{
		Model:             req.Model,
		Instructions:      req.SystemPrompt,
		Input:             toResponsesInput(req),
		Tools:             tools,
		ToolChoice:        req.ToolChoice,
		ParallelToolCalls: parallelTools,
		Reasoning:         reasoning,
		Temperature:       req.Temperature,
		TopP:              req.TopP,
		PresencePenalty:   req.PresencePenalty,
		FrequencyPenalty:  req.FrequencyPenalty,
		Seed:              req.Seed,
		Stop:              req.Stop,
		MaxOutputTokens:   maxTokens,
	})
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	var decoded responsesResponse
	if _, err = r.doJSON(ctx, target, "/responses", body, nil, &decoded); err != nil {
		return domain.TextGenerationResponse{}, err
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		return domain.TextGenerationResponse{}, platformerr.New(http.StatusInternalServerError, "upstream_error", decoded.Error.Message)
	}

	cached := decoded.Usage.InputTokenDetails.CachedTokens
	reasoningTokens := decoded.Usage.OutputTokenDetails.ReasoningTokens

	result := domain.TextGenerationResponse{
		Model: decoded.Model,
		Usage: &domain.TokenUsage{
			PromptTokens:          decoded.Usage.InputTokens,
			CompletionTokens:      decoded.Usage.OutputTokens,
			TotalTokens:           decoded.Usage.TotalTokens,
			ReasoningTokens:       reasoningTokens,
			CachedTokens:          cached,
			PromptCacheHitTokens:  cached,
			PromptCacheMissTokens: decoded.Usage.InputTokens - cached,
			InputTokens:           decoded.Usage.InputTokens,
			OutputTokens:          decoded.Usage.OutputTokens,
		},
	}
	if result.Model == "" {
		result.Model = req.Model
	}
	for _, item := range decoded.Output {
		if item.Type == "message" {
			for _, part := range item.Content {
				if part.Type == "output_text" {
					result.Content += part.Text
				}
			}
		}
		if item.Type == "function_call" {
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
	return result, nil
}

func (r *ProviderRouter) responsesStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	tools := make([]responsesTool, 0, len(req.Tools))
	for _, tool := range req.Tools {
		tools = append(tools, responsesTool{Type: "function", Name: tool.Function.Name, Description: tool.Function.Description, Parameters: tool.Function.Parameters})
	}
	var reasoning *responsesReasoning
	if effort := normalizeOpenAIReasoningEffort(req.Model, req.ReasoningEffort); effort != "" {
		reasoning = &responsesReasoning{Effort: effort, Summary: "auto"}
	}

	parallelTools := true
	if req.ParallelToolCalls != nil {
		parallelTools = *req.ParallelToolCalls
	}
	body, err := json.Marshal(responsesRequest{
		Model:             req.Model,
		Instructions:      req.SystemPrompt,
		Input:             toResponsesInput(req),
		Tools:             tools,
		ToolChoice:        req.ToolChoice,
		ParallelToolCalls: parallelTools,
		Reasoning:         reasoning,
		Temperature:       req.Temperature,
		TopP:              req.TopP,
		PresencePenalty:   req.PresencePenalty,
		FrequencyPenalty:  req.FrequencyPenalty,
		Seed:              req.Seed,
		Stop:              req.Stop,
		MaxOutputTokens:   maxInt(req.MaxTokens, 8192),
		Stream:            true,
	})
	if err != nil {
		return err
	}
	usage := domain.GenerationUsage{}
	doneSent := false
	toolCallArgs := make(map[string]*strings.Builder)

	err = r.nativeSSE(ctx, target, "/responses", body, nil, func(event string, data []byte) error {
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
			return platformerr.New(http.StatusInternalServerError, "upstream_stream_error", msg)
		}

		var payload struct {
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
		if json.Unmarshal(data, &payload) != nil {
			return nil
		}

		switch event {
		case "response.reasoning.delta":
			if payload.Delta != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventThink, Delta: payload.Delta}); err != nil {
					return err
				}
			}
		case "response.output_text.delta":
			if payload.Delta != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: payload.Delta}); err != nil {
					return err
				}
			}
		case "response.function_call_arguments.delta":
			key := payload.CallID
			if key == "" {
				key = payload.ItemID
			}
			if key != "" {
				b, exists := toolCallArgs[key]
				if !exists {
					b = &strings.Builder{}
					toolCallArgs[key] = b
				}
				b.WriteString(payload.Delta)
			}
		case "response.output_item.done":
			callID := payload.Item.CallID
			if callID == "" {
				callID = payload.CallID
			}
			name := payload.Item.Name
			if name == "" {
				name = payload.Name
			}
			if callID != "" && (payload.Item.Type == "" || payload.Item.Type == "function_call") {
				args := payload.Item.Arguments
				if args == "" {
					if b, exists := toolCallArgs[callID]; exists {
						args = b.String()
					} else if payload.Item.ID != "" {
						if b, exists := toolCallArgs[payload.Item.ID]; exists {
							args = b.String()
						}
					}
				}
				_ = onEvent(domain.StreamEvent{
					Type:       domain.StreamEventToolCall,
					ToolCallID: callID,
					ToolName:   name,
					ToolArgs:   args,
				})
			}
		case "response.completed":
			usage = domain.GenerationUsage{
				InputTokens:  payload.Response.Usage.InputTokens,
				OutputTokens: payload.Response.Usage.OutputTokens,
				TotalTokens:  payload.Response.Usage.TotalTokens,
			}
			doneSent = true
			return onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &usage})
		}

		if payload.Delta != "" && event == "" {
			return onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: payload.Delta})
		}
		return nil
	})
	if err == nil && !doneSent {
		usage.TotalTokens = usage.InputTokens + usage.OutputTokens
		err = onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &usage})
	}
	return err
}
