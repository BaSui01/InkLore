package infrastructure

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

// --- Google Gemini generateContent Native Protocol ---

type geminiPart struct {
	Text         string            `json:"text,omitempty"`
	Thought      bool              `json:"thought,omitempty"`
	InlineData   *geminiInlineData `json:"inlineData,omitempty"`
	FileData     *geminiFileData   `json:"fileData,omitempty"`
	FunctionCall *geminiFunction   `json:"functionCall,omitempty"`
	FunctionResp *geminiFunction   `json:"functionResponse,omitempty"`
}

type geminiInlineData struct {
	MimeType string `json:"mimeType"`
	Data     string `json:"data"`
}

type geminiFileData struct {
	MimeType string `json:"mimeType,omitempty"`
	FileURI  string `json:"fileUri"`
}

type geminiFunction struct {
	Name     string         `json:"name"`
	Args     map[string]any `json:"args,omitempty"`
	Response map[string]any `json:"response,omitempty"`
}

type geminiSafetySetting struct {
	Category  string `json:"category"`
	Threshold string `json:"threshold"`
}

type geminiToolConfig struct {
	FunctionCallingConfig *struct {
		Mode string `json:"mode,omitempty"`
	} `json:"functionCallingConfig,omitempty"`
}

type geminiThinkingConfig struct {
	IncludeThoughts bool   `json:"includeThoughts"`
	ThinkingBudget  *int   `json:"thinkingBudget,omitempty"`
	ThinkingLevel   string `json:"thinkingLevel,omitempty"`
}

type geminiFunctionDeclaration struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Parameters  any    `json:"parameters,omitempty"`
}

type geminiTool struct {
	FunctionDeclarations []geminiFunctionDeclaration `json:"functionDeclarations"`
}

type geminiRequest struct {
	SystemInstruction *struct {
		Parts []geminiPart `json:"parts"`
	} `json:"systemInstruction,omitempty"`
	Contents []struct {
		Role  string       `json:"role"`
		Parts []geminiPart `json:"parts"`
	} `json:"contents"`
	Tools            []geminiTool          `json:"tools,omitempty"`
	ToolConfig       *geminiToolConfig     `json:"toolConfig,omitempty"`
	SafetySettings   []geminiSafetySetting `json:"safetySettings,omitempty"`
	GenerationConfig struct {
		Temperature      float64               `json:"temperature,omitempty"`
		TopP             float64               `json:"topP,omitempty"`
		PresencePenalty  float64               `json:"presencePenalty,omitempty"`
		FrequencyPenalty float64               `json:"frequencyPenalty,omitempty"`
		Seed             *int                  `json:"seed,omitempty"`
		ResponseMimeType string                `json:"responseMimeType,omitempty"`
		ResponseSchema   any                   `json:"responseSchema,omitempty"`
		MaxOutputTokens  int                   `json:"maxOutputTokens,omitempty"`
		StopSequences    []string              `json:"stopSequences,omitempty"`
		ThinkingConfig   *geminiThinkingConfig `json:"thinkingConfig,omitempty"`
	} `json:"generationConfig,omitempty"`
}

type geminiUsageMetadata struct {
	Prompt                  int `json:"promptTokenCount"`
	Output                  int `json:"candidatesTokenCount"`
	Total                   int `json:"totalTokenCount"`
	CachedContentTokenCount int `json:"cachedContentTokenCount,omitempty"`
	ThoughtsTokenCount      int `json:"thoughtsTokenCount,omitempty"`
}

type geminiResponse struct {
	Candidates []struct {
		Content struct {
			Parts []geminiPart `json:"parts"`
		} `json:"content"`
		FinishReason string `json:"finishReason"`
	} `json:"candidates"`
	Usage geminiUsageMetadata `json:"usageMetadata"`
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Status  string `json:"status"`
	} `json:"error,omitempty"`
}

func toGeminiToolConfig(choice any) *geminiToolConfig {
	if choice == nil {
		return nil
	}
	mode := "AUTO"
	if s, ok := choice.(string); ok {
		switch strings.ToLower(strings.TrimSpace(s)) {
		case "auto":
			mode = "AUTO"
		case "required", "any":
			mode = "ANY"
		case "none":
			mode = "NONE"
		default:
			return nil
		}
	}
	return &geminiToolConfig{
		FunctionCallingConfig: &struct {
			Mode string `json:"mode,omitempty"`
		}{Mode: mode},
	}
}

func buildGeminiThinkingConfig(req nativeTextRequest) (*geminiThinkingConfig, error) {
	effort, err := validateTargetReasoningEffort(req.SupportedThinkingEfforts, req.ReasoningEffort)
	if err != nil {
		return nil, err
	}
	if (req.ThinkingEnabled != nil && !*req.ThinkingEnabled) || effort == "off" || effort == "none" {
		return nil, nil
	}
	shouldThink := (req.ThinkingEnabled != nil && *req.ThinkingEnabled) || effort != ""
	if !shouldThink {
		return nil, nil
	}

	mode := strings.ToLower(metadataString(req.Metadata, "gemini_thinking_mode"))
	if mode == "" {
		if _, hasBudget := metadataInt(req.Metadata, "gemini_thinking_budget"); hasBudget {
			mode = "budget"
		}
	}

	switch mode {
	case "level":
		level := strings.ToUpper(metadataString(req.Metadata, "gemini_default_thinking_level"))
		switch effort {
		case "minimal":
			level = "MINIMAL"
		case "low":
			level = "LOW"
		case "medium":
			level = "MEDIUM"
		case "high":
			level = "HIGH"
		case "xhigh", "max":
			level = "XHIGH"
		}
		if level == "" {
			level = "HIGH"
		}
		return &geminiThinkingConfig{
			IncludeThoughts: true,
			ThinkingLevel:   level,
		}, nil

	case "budget":
		budget := -1 // Gemini dynamic thinking budget when no explicit override is configured in metadata
		if budgetsRaw, ok := req.Metadata["gemini_thinking_budgets"].(map[string]any); ok && effort != "" {
			if b, ok := metadataInt(budgetsRaw, effort); ok {
				budget = b
			}
		} else if b, ok := metadataInt(req.Metadata, "gemini_thinking_budget"); ok {
			budget = b
		}
		return &geminiThinkingConfig{
			IncludeThoughts: true,
			ThinkingBudget:  &budget,
		}, nil

	case "":
		return &geminiThinkingConfig{
			IncludeThoughts: true,
		}, nil

	default:
		return nil, fmt.Errorf("%w: unsupported gemini_thinking_mode %q", domain.ErrInvalid, mode)
	}
}

func toGeminiRequest(req nativeTextRequest) (geminiRequest, error) {
	result := geminiRequest{}
	if strings.TrimSpace(req.SystemPrompt) != "" {
		result.SystemInstruction = &struct {
			Parts []geminiPart `json:"parts"`
		}{Parts: []geminiPart{{Text: req.SystemPrompt}}}
	}

	for _, message := range req.Messages {
		role := "user"
		if message.Role == domain.ChatMessageRoleAssistant {
			role = "model"
		}
		parts := []geminiPart{}
		if message.Role == domain.ChatMessageRoleTool {
			name := message.Name
			if name == "" {
				name = "function_response"
			}
			parts = append(parts, geminiPart{FunctionResp: &geminiFunction{
				Name:     name,
				Response: map[string]any{"content": message.Content},
			}})
			if len(result.Contents) > 0 && result.Contents[len(result.Contents)-1].Role == "user" {
				result.Contents[len(result.Contents)-1].Parts = append(result.Contents[len(result.Contents)-1].Parts, parts...)
				continue
			}
		} else {
			for _, block := range effectiveContentBlocks(message) {
				switch block.Type {
				case domain.ContentBlockText:
					if strings.TrimSpace(block.Text) != "" {
						parts = append(parts, geminiPart{Text: block.Text})
					}
				case domain.ContentBlockImageBase64, domain.ContentBlockImageURL:
					mimeType, b64Data, imgURL, err := resolveContentBlockImage(block)
					if err != nil {
						return geminiRequest{}, err
					}
					if b64Data != "" {
						parts = append(parts, geminiPart{
							InlineData: &geminiInlineData{
								MimeType: mimeType,
								Data:     b64Data,
							},
						})
					} else {
						if mimeType == "" {
							return geminiRequest{}, fmt.Errorf("%w: gemini fileData image_url requires mime_type or base64 inlineData", domain.ErrInvalid)
						}
						parts = append(parts, geminiPart{
							FileData: &geminiFileData{
								MimeType: mimeType,
								FileURI:  imgURL,
							},
						})
					}
				default:
					return geminiRequest{}, fmt.Errorf("%w: unsupported content block type %q", domain.ErrInvalid, block.Type)
				}
			}
		}

		for _, call := range message.ToolCalls {
			args := map[string]any{}
			_ = json.Unmarshal([]byte(call.Function.Arguments), &args)
			parts = append(parts, geminiPart{FunctionCall: &geminiFunction{Name: call.Function.Name, Args: args}})
		}
		result.Contents = append(result.Contents, struct {
			Role  string       `json:"role"`
			Parts []geminiPart `json:"parts"`
		}{Role: role, Parts: parts})
	}

	if len(req.Tools) > 0 {
		decls := make([]geminiFunctionDeclaration, 0, len(req.Tools))
		for _, tool := range req.Tools {
			decls = append(decls, geminiFunctionDeclaration{
				Name:        tool.Function.Name,
				Description: tool.Function.Description,
				Parameters:  sanitizeGeminiToolParameters(tool.Function.Parameters),
			})
		}
		result.Tools = []geminiTool{{FunctionDeclarations: decls}}
	}

	thinkingCfg, err := buildGeminiThinkingConfig(req)
	if err != nil {
		return geminiRequest{}, err
	}
	omitSampling := shouldOmitGeminiSamplingParams(req.Metadata, thinkingCfg != nil)
	result.ToolConfig = toGeminiToolConfig(req.ToolChoice)
	if !omitSampling {
		result.GenerationConfig.Temperature = req.Temperature
		result.GenerationConfig.TopP = req.TopP
	}
	result.GenerationConfig.PresencePenalty = req.PresencePenalty
	result.GenerationConfig.FrequencyPenalty = req.FrequencyPenalty
	result.GenerationConfig.Seed = req.Seed
	result.GenerationConfig.MaxOutputTokens = req.MaxTokens
	result.GenerationConfig.StopSequences = req.Stop
	if req.ResponseFormat != nil {
		switch strings.ToLower(strings.TrimSpace(req.ResponseFormat.Type)) {
		case domain.ResponseFormatJSONSchema:
			if req.ResponseFormat.JSONSchema == nil || req.ResponseFormat.JSONSchema.Schema == nil {
				return geminiRequest{}, fmt.Errorf("%w: json_schema response_format requires schema", domain.ErrStructured)
			}
			result.GenerationConfig.ResponseMimeType = "application/json"
			result.GenerationConfig.ResponseSchema = sanitizeGeminiSchema(req.ResponseFormat.JSONSchema.Schema)
		case domain.ResponseFormatJSONObject:
			result.GenerationConfig.ResponseMimeType = "application/json"
		case domain.ResponseFormatText:
		default:
			return geminiRequest{}, fmt.Errorf("%w: unsupported response_format type %q", domain.ErrStructured, req.ResponseFormat.Type)
		}
	}

	result.GenerationConfig.ThinkingConfig = thinkingCfg
	return result, nil
}

func geminiAPIPrefix(baseURL string, metadata map[string]any) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, "/v1beta") || strings.HasSuffix(base, "/v1") || strings.HasSuffix(base, "/v1alpha") {
		return ""
	}
	ver := strings.Trim(metadataString(metadata, "gemini_api_version"), "/")
	if ver == "" {
		ver = "v1beta"
	}
	return "/" + ver
}

func extractGeminiTokenUsage(u geminiUsageMetadata) *domain.TokenUsage {
	cached := u.CachedContentTokenCount
	miss := 0
	if u.Prompt >= cached {
		miss = u.Prompt - cached
	}
	total := u.Total
	if total == 0 {
		total = u.Prompt + u.Output
	}
	return &domain.TokenUsage{
		PromptTokens:          u.Prompt,
		CompletionTokens:      u.Output,
		TotalTokens:           total,
		ReasoningTokens:       u.ThoughtsTokenCount,
		CachedTokens:          cached,
		PromptCacheHitTokens:  cached,
		PromptCacheMissTokens: miss,
		InputTokens:           u.Prompt,
		OutputTokens:          u.Output,
	}
}

func (r *ProviderRouter) geminiChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	payload, err := toGeminiRequest(req)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	var decoded geminiResponse
	prefix := geminiAPIPrefix(target.baseURL, req.Metadata)
	path := prefix + "/models/" + url.PathEscape(strings.TrimPrefix(req.Model, "models/")) + ":generateContent"
	if _, err = r.doJSON(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
	}, &decoded); err != nil {
		return domain.TextGenerationResponse{}, err
	}
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = strings.TrimSpace(decoded.Error.Status)
		}
		if msg == "" {
			msg = "upstream gemini error"
		}
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, strings.TrimSpace(decoded.Error.Status), msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}
	if len(decoded.Candidates) == 0 {
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "gemini returned no candidates"), http.StatusBadGateway, "upstream_empty_response", "llm.generation_failed")
	}
	return geminiResult(decoded, req.Model), nil
}

func geminiResult(decoded geminiResponse, requestedModel string) domain.TextGenerationResponse {
	result := domain.TextGenerationResponse{
		Model: requestedModel,
		Usage: extractGeminiTokenUsage(decoded.Usage),
	}
	if len(decoded.Candidates) == 0 {
		return result
	}
	result.FinishReason = strings.ToLower(decoded.Candidates[0].FinishReason)
	for index, part := range decoded.Candidates[0].Content.Parts {
		if part.Thought {
			result.Thinking += part.Text
		} else {
			result.Content += part.Text
		}
		if part.FunctionCall != nil {
			arguments, _ := json.Marshal(part.FunctionCall.Args)
			result.ToolCalls = append(result.ToolCalls, domain.ToolCall{
				ID:   fmt.Sprintf("gemini_call_%d", index),
				Type: "function",
				Function: domain.ToolCallFunction{
					Name:      part.FunctionCall.Name,
					Arguments: string(arguments),
				},
			})
		}
	}
	return result
}

func (r *ProviderRouter) geminiStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	payload, err := toGeminiRequest(req)
	if err != nil {
		return err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	prefix := geminiAPIPrefix(target.baseURL, req.Metadata)
	path := prefix + "/models/" + url.PathEscape(strings.TrimPrefix(req.Model, "models/")) + ":streamGenerateContent?alt=sse"
	var latestMeta geminiUsageMetadata
	toolIndex := 0
	finishReason := ""

	err = r.nativeSSE(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
	}, func(_ string, data []byte) error {
		var ssePayload geminiResponse
		if uErr := json.Unmarshal(data, &ssePayload); uErr != nil {
			return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "malformed gemini SSE frame: "+uErr.Error()), http.StatusBadGateway, "upstream_stream_decode_failed", "llm.generation_failed")
		}
		if ssePayload.Error != nil && (ssePayload.Error.Message != "" || ssePayload.Error.Status != "" || ssePayload.Error.Code != 0) {
			msg := strings.TrimSpace(ssePayload.Error.Message)
			if msg == "" {
				msg = strings.TrimSpace(ssePayload.Error.Status)
			}
			if msg == "" {
				msg = fmt.Sprintf("upstream gemini stream error code %d", ssePayload.Error.Code)
			}
			return platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, strings.TrimSpace(ssePayload.Error.Status), msg), http.StatusBadGateway, "upstream_stream_error", "llm.generation_failed")
		}
		if len(ssePayload.Candidates) > 0 {
			if fr := strings.TrimSpace(ssePayload.Candidates[0].FinishReason); fr != "" {
				finishReason = fr
			}
			for _, part := range ssePayload.Candidates[0].Content.Parts {
				if part.Thought && part.Text != "" {
					if err := onEvent(domain.StreamEvent{Type: domain.StreamEventThink, Delta: part.Text}); err != nil {
						return err
					}
				} else if part.Text != "" {
					if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: part.Text}); err != nil {
						return err
					}
				}
				if part.FunctionCall != nil {
					args, _ := json.Marshal(part.FunctionCall.Args)
					toolIndex++
					if err := onEvent(domain.StreamEvent{
						Type:       domain.StreamEventToolCall,
						ToolCallID: fmt.Sprintf("gemini_call_%d", toolIndex),
						ToolName:   part.FunctionCall.Name,
						ToolArgs:   string(args),
					}); err != nil {
						return err
					}
				}
			}
		}
		if ssePayload.Usage.Prompt > 0 {
			latestMeta.Prompt = ssePayload.Usage.Prompt
		}
		if ssePayload.Usage.Output > 0 {
			latestMeta.Output = ssePayload.Usage.Output
		}
		if ssePayload.Usage.Total > 0 {
			latestMeta.Total = ssePayload.Usage.Total
		}
		if ssePayload.Usage.CachedContentTokenCount > 0 {
			latestMeta.CachedContentTokenCount = ssePayload.Usage.CachedContentTokenCount
		}
		if ssePayload.Usage.ThoughtsTokenCount > 0 {
			latestMeta.ThoughtsTokenCount = ssePayload.Usage.ThoughtsTokenCount
		}
		return nil
	})
	if err == nil && finishReason == "" {
		return fmt.Errorf("gemini stream ended prematurely without finishReason: %w", io.ErrUnexpectedEOF)
	}
	if err == nil {
		tu := extractGeminiTokenUsage(latestMeta)
		if req.OnTokenUsage != nil {
			req.OnTokenUsage(tu)
		}
		gu := domain.GenerationUsage{
			InputTokens:  tu.InputTokens,
			OutputTokens: tu.OutputTokens,
			TotalTokens:  tu.TotalTokens,
			CachedTokens: tu.CachedTokens,
		}
		err = onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &gu})
	}
	return err
}

// --- Google Gemini Interactions GA API Protocol (POST /{api_version}/interactions) ---

type geminiInteractionsResultPart struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type geminiInteractionsInputItem struct {
	Type       string                         `json:"type,omitempty"`
	Role       string                         `json:"role,omitempty"`
	Text       string                         `json:"text,omitempty"`
	InlineData *geminiInlineData              `json:"inlineData,omitempty"`
	URI        string                         `json:"uri,omitempty"`
	MimeType   string                         `json:"mime_type,omitempty"`
	CallID     string                         `json:"call_id,omitempty"`
	Name       string                         `json:"name,omitempty"`
	Arguments  any                            `json:"arguments,omitempty"`
	Result     []geminiInteractionsResultPart `json:"result,omitempty"`
}

type geminiInteractionsTool struct {
	Type        string `json:"type"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Parameters  any    `json:"parameters,omitempty"`
}

type geminiInteractionsGenConfig struct {
	Temperature     float64 `json:"temperature,omitempty"`
	TopP            float64 `json:"top_p,omitempty"`
	MaxOutputTokens int     `json:"max_output_tokens,omitempty"`
	ThinkingLevel   string  `json:"thinking_level,omitempty"`
	ThinkingBudget  *int    `json:"thinking_budget,omitempty"`
}

type geminiInteractionsRequest struct {
	Model                 string                        `json:"model"`
	Input                 []geminiInteractionsInputItem `json:"input"`
	SystemInstruction     string                        `json:"system_instruction,omitempty"`
	Tools                 []geminiInteractionsTool      `json:"tools,omitempty"`
	ResponseFormat        any                           `json:"response_format,omitempty"`
	ResponseMimeType      string                        `json:"response_mime_type,omitempty"`
	PreviousInteractionID string                        `json:"previous_interaction_id,omitempty"`
	Store                 *bool                         `json:"store,omitempty"`
	GenerationConfig      *geminiInteractionsGenConfig  `json:"generation_config,omitempty"`
	Stream                bool                          `json:"stream,omitempty"`
}

type geminiInteractionsResponse struct {
	ID     string `json:"id"`
	Object string `json:"object"`
	Model  string `json:"model"`
	Status string `json:"status"`
	Steps  []struct {
		ID      string `json:"id,omitempty"`
		Type    string `json:"type"`
		Name    string `json:"name,omitempty"`
		Content []struct {
			Type      string `json:"type"`
			ID        string `json:"id,omitempty"`
			Text      string `json:"text,omitempty"`
			CallID    string `json:"call_id,omitempty"`
			Name      string `json:"name,omitempty"`
			Arguments any    `json:"arguments,omitempty"`
		} `json:"content"`
	} `json:"steps"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
		TotalTokens      int `json:"total_tokens"`
		CachedTokens     int `json:"cached_tokens,omitempty"`
		ReasoningTokens  int `json:"reasoning_tokens,omitempty"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
		Code    int    `json:"code,omitempty"`
	} `json:"error,omitempty"`
}

func toGeminiInteractionsInput(req nativeTextRequest) ([]geminiInteractionsInputItem, error) {
	result := make([]geminiInteractionsInputItem, 0, len(req.Messages))
	for _, m := range req.Messages {
		role := m.Role
		if role == domain.ChatMessageRoleAssistant {
			role = "model"
		}
		if m.Role == domain.ChatMessageRoleTool {
			result = append(result, geminiInteractionsInputItem{
				Type:   "function_result",
				CallID: m.ToolCallID,
				Name:   strings.TrimSpace(m.Name),
				Result: []geminiInteractionsResultPart{{Type: "text", Text: m.Content}},
			})
			continue
		}
		for _, block := range effectiveContentBlocks(m) {
			switch block.Type {
			case domain.ContentBlockText:
				if strings.TrimSpace(block.Text) != "" {
					result = append(result, geminiInteractionsInputItem{
						Type: "text",
						Role: role,
						Text: block.Text,
					})
				}
			case domain.ContentBlockImageBase64, domain.ContentBlockImageURL:
				mimeType, b64Data, imgURL, err := resolveContentBlockImage(block)
				if err != nil {
					return nil, err
				}
				if b64Data != "" {
					result = append(result, geminiInteractionsInputItem{
						Type:       "image",
						Role:       role,
						InlineData: &geminiInlineData{MimeType: mimeType, Data: b64Data},
					})
				} else {
					result = append(result, geminiInteractionsInputItem{
						Type:     "image",
						Role:     role,
						URI:      imgURL,
						MimeType: mimeType,
					})
				}
			default:
				return nil, fmt.Errorf("%w: unsupported content block type %q", domain.ErrInvalid, block.Type)
			}
		}
		for _, call := range m.ToolCalls {
			var args any
			if json.Unmarshal([]byte(call.Function.Arguments), &args) != nil {
				args = map[string]any{}
			}
			result = append(result, geminiInteractionsInputItem{
				Type:      "function_call",
				CallID:    call.ID,
				Name:      call.Function.Name,
				Arguments: args,
			})
		}
	}
	return result, nil
}

func toGeminiInteractionsTools(tools []domain.Tool) []geminiInteractionsTool {
	if len(tools) == 0 {
		return nil
	}
	res := make([]geminiInteractionsTool, 0, len(tools))
	for _, t := range tools {
		res = append(res, geminiInteractionsTool{
			Type:        "function",
			Name:        t.Function.Name,
			Description: t.Function.Description,
			Parameters:  t.Function.Parameters,
		})
	}
	return res
}

func buildGeminiInteractionsRequest(req nativeTextRequest, stream bool) (geminiInteractionsRequest, error) {
	inputItems, err := toGeminiInteractionsInput(req)
	if err != nil {
		return geminiInteractionsRequest{}, err
	}

	mimeType := ""
	var responseFormat any
	if req.ResponseFormat != nil {
		switch strings.ToLower(strings.TrimSpace(req.ResponseFormat.Type)) {
		case domain.ResponseFormatJSONSchema:
			if req.ResponseFormat.JSONSchema == nil || req.ResponseFormat.JSONSchema.Schema == nil {
				return geminiInteractionsRequest{}, fmt.Errorf("%w: json_schema response_format requires schema", domain.ErrStructured)
			}
			mimeType = "application/json"
			responseFormat = req.ResponseFormat.JSONSchema.Schema
		case domain.ResponseFormatJSONObject:
			mimeType = "application/json"
		case domain.ResponseFormatText:
		default:
			return geminiInteractionsRequest{}, fmt.Errorf("%w: unsupported response_format type %q", domain.ErrStructured, req.ResponseFormat.Type)
		}
	}

	thinkingCfg, err := buildGeminiThinkingConfig(req)
	if err != nil {
		return geminiInteractionsRequest{}, err
	}
	omitSampling := shouldOmitGeminiSamplingParams(req.Metadata, thinkingCfg != nil)
	var genCfg *geminiInteractionsGenConfig
	if (!omitSampling && (req.Temperature > 0 || req.TopP > 0)) || req.MaxTokens > 0 || thinkingCfg != nil {
		genCfg = &geminiInteractionsGenConfig{
			MaxOutputTokens: req.MaxTokens,
		}
		if thinkingCfg != nil {
			genCfg.ThinkingLevel = strings.ToLower(thinkingCfg.ThinkingLevel)
			genCfg.ThinkingBudget = thinkingCfg.ThinkingBudget
		}
		if !omitSampling {
			genCfg.Temperature = req.Temperature
			genCfg.TopP = req.TopP
		}
	}

	prevID := metadataString(req.Metadata, "previous_interaction_id")
	var storePtr *bool
	if prevID == "" {
		stateless := false
		storePtr = &stateless
	}

	return geminiInteractionsRequest{
		Model:                 req.Model,
		Input:                 inputItems,
		SystemInstruction:     req.SystemPrompt,
		Tools:                 toGeminiInteractionsTools(req.Tools),
		ResponseFormat:        responseFormat,
		ResponseMimeType:      mimeType,
		PreviousInteractionID: prevID,
		Store:                 storePtr,
		GenerationConfig:      genCfg,
		Stream:                stream,
	}, nil
}

func shouldOmitGeminiSamplingParams(meta map[string]any, thinkingEnabled bool) bool {
	if thinkingEnabled {
		return true
	}
	if omit, ok := metadataBool(meta, "omit_sampling_params"); ok {
		return omit
	}
	if omit, ok := metadataBool(meta, "gemini_omit_sampling_params"); ok {
		return omit
	}
	return false
}

func geminiInteractionsPath(baseURL string, metadata map[string]any, stream bool) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	path := ""
	if !strings.HasSuffix(base, "/interactions") {
		path = geminiAPIPrefix(base, metadata) + "/interactions"
	}
	if stream {
		return path + "?alt=sse"
	}
	return path
}

func (r *ProviderRouter) geminiInteractionsChat(ctx context.Context, target upstreamTarget, req nativeTextRequest) (domain.TextGenerationResponse, error) {
	payload, err := buildGeminiInteractionsRequest(req, false)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return domain.TextGenerationResponse{}, err
	}

	path := geminiInteractionsPath(target.baseURL, req.Metadata, false)
	var decoded geminiInteractionsResponse
	if _, err = r.doJSON(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
	}, &decoded); err != nil {
		return domain.TextGenerationResponse{}, err
	}
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = fmt.Sprintf("upstream gemini interactions error code %d", decoded.Error.Code)
		}
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}
	if st := strings.ToLower(strings.TrimSpace(decoded.Status)); st == "failed" || st == "cancelled" || st == "incomplete" {
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "gemini interactions returned status "+st), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	cached := decoded.Usage.CachedTokens
	miss := 0
	if decoded.Usage.PromptTokens >= cached {
		miss = decoded.Usage.PromptTokens - cached
	}
	result := domain.TextGenerationResponse{
		Model: decoded.Model,
		Usage: &domain.TokenUsage{
			PromptTokens:          decoded.Usage.PromptTokens,
			CompletionTokens:      decoded.Usage.CompletionTokens,
			TotalTokens:           decoded.Usage.TotalTokens,
			ReasoningTokens:       decoded.Usage.ReasoningTokens,
			CachedTokens:          cached,
			PromptCacheHitTokens:  cached,
			PromptCacheMissTokens: miss,
			InputTokens:           decoded.Usage.PromptTokens,
			OutputTokens:          decoded.Usage.CompletionTokens,
		},
	}
	if result.Model == "" {
		result.Model = req.Model
	}

	// Parse strictly from Interactions GA steps[] (deprecated Outputs removed).
	for _, step := range decoded.Steps {
		for _, c := range step.Content {
			switch c.Type {
			case "thought", "reasoning":
				result.Thinking += c.Text
			case "text":
				result.Content += c.Text
			case "function_call":
				callID := c.CallID
				if callID == "" {
					callID = c.ID
				}
				if callID == "" {
					callID = step.ID
				}
				name := c.Name
				if name == "" {
					name = step.Name
				}
				argsBytes, _ := json.Marshal(c.Arguments)
				result.ToolCalls = append(result.ToolCalls, domain.ToolCall{
					ID:   callID,
					Type: "function",
					Function: domain.ToolCallFunction{
						Name:      name,
						Arguments: string(argsBytes),
					},
				})
			}
		}
	}

	if strings.TrimSpace(result.Content) == "" && strings.TrimSpace(result.Thinking) == "" && len(result.ToolCalls) == 0 {
		return domain.TextGenerationResponse{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "gemini interactions returned no output"), http.StatusBadGateway, "upstream_empty_response", "llm.generation_failed")
	}
	return result, nil
}

func (r *ProviderRouter) geminiInteractionsStream(ctx context.Context, target upstreamTarget, req nativeTextRequest, onEvent domain.StreamEventHandler) error {
	payload, err := buildGeminiInteractionsRequest(req, true)
	if err != nil {
		return err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}

	path := geminiInteractionsPath(target.baseURL, req.Metadata, true)
	usage := domain.GenerationUsage{}
	doneSent := false
	toolCallArgs := make(map[string]*strings.Builder)

	err = r.nativeSSE(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
	}, func(event string, data []byte) error {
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
			Delta struct {
				Type      string `json:"type"`
				Text      string `json:"text"`
				CallID    string `json:"call_id"`
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"delta"`
			Response geminiInteractionsResponse `json:"response"`
		}
		if uErr := json.Unmarshal(data, &ssePayload); uErr != nil {
			return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, "malformed gemini interactions SSE frame: "+uErr.Error()), http.StatusBadGateway, "upstream_stream_decode_failed", "llm.generation_failed")
		}

		switch ssePayload.Delta.Type {
		case "thought", "reasoning":
			if ssePayload.Delta.Text != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventThink, Delta: ssePayload.Delta.Text}); err != nil {
					return err
				}
			}
		case "text":
			if ssePayload.Delta.Text != "" {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: ssePayload.Delta.Text}); err != nil {
					return err
				}
			}
		case "function_call":
			if ssePayload.Delta.CallID != "" {
				b, exists := toolCallArgs[ssePayload.Delta.CallID]
				if !exists {
					b = &strings.Builder{}
					toolCallArgs[ssePayload.Delta.CallID] = b
				}
				b.WriteString(ssePayload.Delta.Arguments)
			}
		default:
			if ssePayload.Delta.Text != "" && (event == "step.delta" || event == "") {
				if err := onEvent(domain.StreamEvent{Type: domain.StreamEventMessage, Delta: ssePayload.Delta.Text}); err != nil {
					return err
				}
			}
		}

		if event == "interaction.output_item.done" && ssePayload.Delta.CallID != "" {
			args := ""
			if b, exists := toolCallArgs[ssePayload.Delta.CallID]; exists {
				args = b.String()
			}
			if err := onEvent(domain.StreamEvent{
				Type:       domain.StreamEventToolCall,
				ToolCallID: ssePayload.Delta.CallID,
				ToolName:   ssePayload.Delta.Name,
				ToolArgs:   args,
			}); err != nil {
				return err
			}
		}

		if event == "interaction.failed" || event == "interaction.cancelled" {
			msg := "gemini interactions stream " + event
			if ssePayload.Response.Error != nil && strings.TrimSpace(ssePayload.Response.Error.Message) != "" {
				msg = strings.TrimSpace(ssePayload.Response.Error.Message)
			}
			return platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, msg), http.StatusBadGateway, "upstream_stream_error", "llm.generation_failed")
		}

		if event == "interaction.completed" {
			cached := ssePayload.Response.Usage.CachedTokens
			miss := 0
			if ssePayload.Response.Usage.PromptTokens >= cached {
				miss = ssePayload.Response.Usage.PromptTokens - cached
			}
			if req.OnTokenUsage != nil {
				req.OnTokenUsage(&domain.TokenUsage{
					PromptTokens:          ssePayload.Response.Usage.PromptTokens,
					CompletionTokens:      ssePayload.Response.Usage.CompletionTokens,
					TotalTokens:           ssePayload.Response.Usage.TotalTokens,
					ReasoningTokens:       ssePayload.Response.Usage.ReasoningTokens,
					CachedTokens:          cached,
					PromptCacheHitTokens:  cached,
					PromptCacheMissTokens: miss,
					InputTokens:           ssePayload.Response.Usage.PromptTokens,
					OutputTokens:          ssePayload.Response.Usage.CompletionTokens,
				})
			}
			usage = domain.GenerationUsage{
				InputTokens:  ssePayload.Response.Usage.PromptTokens,
				OutputTokens: ssePayload.Response.Usage.CompletionTokens,
				TotalTokens:  ssePayload.Response.Usage.TotalTokens,
				CachedTokens: cached,
			}
			doneSent = true
			return onEvent(domain.StreamEvent{Type: domain.StreamEventDone, Usage: &usage})
		}
		return nil
	})

	if err == nil && !doneSent {
		return fmt.Errorf("gemini interactions stream ended prematurely without interaction.completed: %w", io.ErrUnexpectedEOF)
	}
	return err
}

func decodeSchemaMap(raw any) map[string]any {
	if raw == nil {
		return nil
	}
	var bytesData []byte
	switch v := raw.(type) {
	case map[string]any:
		return v
	case json.RawMessage:
		bytesData = v
	case []byte:
		bytesData = v
	case string:
		bytesData = []byte(v)
	default:
		encoded, err := json.Marshal(v)
		if err != nil {
			return nil
		}
		bytesData = encoded
	}
	trimmed := strings.TrimSpace(string(bytesData))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(trimmed), &decoded); err != nil {
		return nil
	}
	return decoded
}

func sanitizeGeminiToolParameters(raw any) any {
	node := decodeSchemaMap(raw)
	if len(node) == 0 {
		return nil
	}
	sanitized := sanitizeGeminiSchemaMap(node, true)
	if len(sanitized) == 0 {
		return nil
	}
	return sanitized
}

func sanitizeGeminiSchema(raw any) any {
	node := decodeSchemaMap(raw)
	if len(node) == 0 {
		return nil
	}
	sanitized := sanitizeGeminiSchemaMap(node, false)
	if len(sanitized) == 0 {
		return nil
	}
	return sanitized
}

func sanitizeGeminiSchemaMap(node map[string]any, isTopLevelTool bool) map[string]any {
	if len(node) == 0 {
		return nil
	}
	out := make(map[string]any)

	var schemaType string
	switch tv := node["type"].(type) {
	case string:
		if t := strings.ToLower(strings.TrimSpace(tv)); t != "" {
			schemaType = t
			out["type"] = t
		}
	case []any:
		hasNull := false
		for _, elem := range tv {
			s, ok := elem.(string)
			if !ok {
				continue
			}
			norm := strings.ToLower(strings.TrimSpace(s))
			if norm == "null" {
				hasNull = true
			} else if schemaType == "" && norm != "" {
				schemaType = norm
			}
		}
		if schemaType != "" {
			out["type"] = schemaType
		}
		if hasNull {
			out["nullable"] = true
		}
	}

	for _, key := range []string{"format", "title", "description"} {
		if val, ok := node[key].(string); ok && val != "" {
			out[key] = val
		}
	}
	if nullable, ok := node["nullable"].(bool); ok {
		out["nullable"] = nullable
	}

	if rawEnum, ok := node["enum"].([]any); ok {
		enums := make([]string, 0, len(rawEnum))
		seen := make(map[string]struct{}, len(rawEnum))
		for _, item := range rawEnum {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				if _, exists := seen[s]; !exists {
					seen[s] = struct{}{}
					enums = append(enums, s)
				}
			}
		}
		if len(enums) > 0 {
			out["enum"] = enums
		}
	}

	if schemaType == "integer" || schemaType == "number" {
		for _, key := range []string{"minimum", "maximum"} {
			if val, ok := node[key]; ok && val != nil {
				out[key] = val
			}
		}
	}

	if schemaType == "array" {
		for _, key := range []string{"minItems", "maxItems"} {
			if val, ok := node[key]; ok && val != nil {
				out[key] = val
			}
		}
		var sanitizedItems map[string]any
		if itemsMap, ok := node["items"].(map[string]any); ok {
			sanitizedItems = sanitizeGeminiSchemaMap(itemsMap, false)
		}
		if len(sanitizedItems) == 0 {
			sanitizedItems = map[string]any{"type": "string"}
		}
		out["items"] = sanitizedItems
	} else if itemsMap, ok := node["items"].(map[string]any); ok {
		if sanitizedItems := sanitizeGeminiSchemaMap(itemsMap, false); len(sanitizedItems) > 0 {
			out["items"] = sanitizedItems
		}
	}

	if rawAnyOf, ok := node["anyOf"].([]any); ok {
		sanitizedAnyOf := make([]map[string]any, 0, len(rawAnyOf))
		for _, elem := range rawAnyOf {
			if m, ok := elem.(map[string]any); ok {
				if s := sanitizeGeminiSchemaMap(m, false); len(s) > 0 {
					sanitizedAnyOf = append(sanitizedAnyOf, s)
				}
			}
		}
		if len(sanitizedAnyOf) > 0 {
			out["anyOf"] = sanitizedAnyOf
		}
	}

	sanitizedProps := make(map[string]any)
	if rawProps, ok := node["properties"].(map[string]any); ok {
		for propName, propRaw := range rawProps {
			if propMap, ok := propRaw.(map[string]any); ok {
				if s := sanitizeGeminiSchemaMap(propMap, false); len(s) > 0 {
					sanitizedProps[propName] = s
				}
			}
		}
	}
	if len(sanitizedProps) > 0 {
		out["properties"] = sanitizedProps
	}

	if rawReq, ok := node["required"].([]any); ok && len(sanitizedProps) > 0 {
		reqKeys := make([]string, 0, len(rawReq))
		for _, item := range rawReq {
			if s, ok := item.(string); ok {
				if _, exists := sanitizedProps[s]; exists {
					reqKeys = append(reqKeys, s)
				}
			}
		}
		if len(reqKeys) > 0 {
			out["required"] = reqKeys
		}
	}

	if schemaType == "object" && len(sanitizedProps) == 0 {
		if isTopLevelTool {
			return nil
		}
		out["properties"] = map[string]any{
			"summary": map[string]any{
				"type":        "string",
				"description": "Optional attribute value",
			},
		}
	}

	return out
}
