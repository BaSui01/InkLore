package infrastructure

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

// Decide implements domain.DecisionGateway across OpenAI Decisions, Google Gemini Decisions,
// and TypeSafe Jev endpoints, plus a structured JSON fallback for standard chat providers.
func (r *ProviderRouter) Decide(ctx context.Context, req domain.DecisionRequest) (result domain.DecisionResult, err error) {
	if r == nil || !r.isLiveAPI {
		return domain.DecisionResult{}, domain.ErrProviderNotConfigured
	}

	target, model, err := r.resolveDecisionTarget(ctx, req)
	if err != nil {
		return domain.DecisionResult{}, err
	}

	startedAt := time.Now()
	defer func() {
		r.recordUpstream(target, err)
		inTok, outTok := 0, 0
		if result.Usage != nil {
			inTok = result.Usage.InputTokens
			outTok = result.Usage.OutputTokens
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, target, startedAt, inTok, outTok, err)
	}()

	switch resolveDecisionProtocol(target.protocol, model) {
	case protocolOpenAIDecisions:
		return r.decideOpenAI(ctx, target, model, req)
	case protocolGeminiDecisions:
		return r.decideGemini(ctx, target, model, req)
	case protocolTypeSafe:
		return r.decideTypeSafe(ctx, target, model, req)
	default:
		return r.decideFallbackChat(ctx, model, req)
	}
}

func (r *ProviderRouter) resolveDecisionTarget(ctx context.Context, req domain.DecisionRequest) (upstreamTarget, string, error) {
	if r.tenantDispatchResolver != nil {
		chatReq := domain.TextGenerationRequest{
			Model:     req.Model,
			TaskKey:   req.TaskKey,
			RequestID: req.RequestID,
		}
		resolved, err := r.tenantDispatchResolver(ctx, chatReq)
		if err == nil {
			model := strings.TrimSpace(resolved.UpstreamModel)
			if model == "" {
				model = strings.TrimSpace(req.Model)
			}
			return upstreamTarget{
				baseURL:  strings.TrimRight(resolved.BaseURL, "/"),
				apiKey:   resolved.APIKey,
				protocol: normalizeProtocol(resolved.Protocol),
			}, model, nil
		}
	}
	target, err := r.resolveUpstream(ctx, req.Model)
	if err != nil {
		return upstreamTarget{}, "", err
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = r.config.ActiveModel
	}
	return target, model, nil
}

func resolveDecisionProtocol(protocol, model string) string {
	p := normalizeProtocol(protocol)
	if p == protocolOpenAIDecisions || p == protocolGeminiDecisions || p == protocolTypeSafe {
		return p
	}
	lower := strings.ToLower(strings.TrimSpace(model))
	switch {
	case strings.Contains(lower, "jev") || strings.Contains(lower, "typesafe"):
		return protocolTypeSafe
	case strings.Contains(lower, "gemini-decision") || p == protocolGemini || p == protocolGeminiInteractions:
		return protocolGeminiDecisions
	case strings.Contains(lower, "gpt-6-luna") || strings.Contains(lower, "decisions"):
		return protocolOpenAIDecisions
	default:
		return p
	}
}

func decisionInputText(req domain.DecisionRequest) string {
	if strings.TrimSpace(req.Context) != "" {
		return req.Context
	}
	return req.Prompt
}

// --- 1. OpenAI Decisions API (POST /v1/decisions) ---

type openAIDecisionChoice struct {
	Value string `json:"value"`
}

type openAIDecisionQuestion struct {
	Type         string                 `json:"type"`
	Name         string                 `json:"name"`
	Instructions string                 `json:"instructions"`
	Choices      []openAIDecisionChoice `json:"choices,omitempty"`
}

type openAIDecisionRequest struct {
	Model     string                   `json:"model"`
	Input     string                   `json:"input"`
	Questions []openAIDecisionQuestion `json:"questions"`
}

type openAIDecisionResponse struct {
	Model   string `json:"model"`
	Answers []struct {
		Name          string  `json:"name"`
		Type          string  `json:"type"`
		SelectedValue string  `json:"selected_value"`
		Probability   float64 `json:"probability"`
		Confidence    float64 `json:"confidence"`
	} `json:"answers"`
	Usage struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (r *ProviderRouter) decideOpenAI(ctx context.Context, target upstreamTarget, model string, req domain.DecisionRequest) (domain.DecisionResult, error) {
	q := openAIDecisionQuestion{
		Name:         "decision",
		Instructions: req.Prompt,
	}
	if len(req.Candidates) > 0 {
		q.Type = "choice"
		q.Choices = make([]openAIDecisionChoice, 0, len(req.Candidates))
		for _, c := range req.Candidates {
			q.Choices = append(q.Choices, openAIDecisionChoice{Value: c})
		}
	} else {
		q.Type = "predicate"
	}
	body, err := json.Marshal(openAIDecisionRequest{
		Model:     model,
		Input:     decisionInputText(req),
		Questions: []openAIDecisionQuestion{q},
	})
	if err != nil {
		return domain.DecisionResult{}, err
	}
	base := strings.TrimRight(target.baseURL, "/")
	path := "/v1/decisions"
	switch {
	case strings.HasSuffix(base, "/decisions"):
		path = ""
	case strings.HasSuffix(base, "/v1"):
		path = "/decisions"
	}
	var decoded openAIDecisionResponse
	if _, err := r.doJSON(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}, &decoded); err != nil {
		return domain.DecisionResult{}, err
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		return domain.DecisionResult{}, platformerr.New(http.StatusInternalServerError, "upstream_error", decoded.Error.Message)
	}
	res := domain.DecisionResult{
		Model: model,
		Usage: &domain.TokenUsage{
			InputTokens:  decoded.Usage.InputTokens,
			OutputTokens: decoded.Usage.OutputTokens,
			TotalTokens:  decoded.Usage.InputTokens + decoded.Usage.OutputTokens,
		},
	}
	if len(decoded.Answers) > 0 {
		ans := decoded.Answers[0]
		res.Selected = ans.SelectedValue
		if res.Selected == "" && q.Type == "predicate" {
			if ans.Probability >= 0.5 {
				res.Selected = "true"
			} else {
				res.Selected = "false"
			}
		}
		res.Confidence = ans.Confidence
		if res.Confidence == 0 {
			res.Confidence = ans.Probability
		}
	}
	return res, nil
}

// --- 2. Google Gemini Decisions API (POST /v1beta/decisions) ---

type geminiDecisionQuestion struct {
	Type         string            `json:"type"`
	Instructions string            `json:"instructions"`
	Criteria     map[string]string `json:"criteria,omitempty"`
}

type geminiDecisionRequest struct {
	Model     string                            `json:"model"`
	Input     string                            `json:"input"`
	Questions map[string]geminiDecisionQuestion `json:"questions"`
}

type geminiDecisionResponse struct {
	Results map[string]struct {
		Type          string             `json:"type"`
		Answer        any                `json:"answer"`
		Probability   float64            `json:"probability"`
		Probabilities map[string]float64 `json:"probabilities"`
		Confidence    float64            `json:"confidence"`
	} `json:"results"`
	Usage struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (r *ProviderRouter) decideGemini(ctx context.Context, target upstreamTarget, model string, req domain.DecisionRequest) (domain.DecisionResult, error) {
	q := geminiDecisionQuestion{
		Instructions: req.Prompt,
	}
	if len(req.Candidates) > 0 {
		q.Type = "choice"
		q.Criteria = make(map[string]string, len(req.Candidates))
		for _, c := range req.Candidates {
			q.Criteria[c] = c
		}
	} else {
		q.Type = "noul"
	}
	body, err := json.Marshal(geminiDecisionRequest{
		Model:     model,
		Input:     decisionInputText(req),
		Questions: map[string]geminiDecisionQuestion{"decision": q},
	})
	if err != nil {
		return domain.DecisionResult{}, err
	}
	base := strings.TrimRight(target.baseURL, "/")
	path := "/v1beta/decisions"
	switch {
	case strings.HasSuffix(base, "/decisions"):
		path = ""
	case strings.HasSuffix(base, "/v1beta") || strings.HasSuffix(base, "/v1"):
		path = "/decisions"
	}
	var decoded geminiDecisionResponse
	if _, err := r.doJSON(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}, &decoded); err != nil {
		return domain.DecisionResult{}, err
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		return domain.DecisionResult{}, platformerr.New(http.StatusInternalServerError, "upstream_error", decoded.Error.Message)
	}
	res := domain.DecisionResult{
		Model: model,
		Usage: &domain.TokenUsage{
			InputTokens:  decoded.Usage.InputTokens,
			OutputTokens: decoded.Usage.OutputTokens,
			TotalTokens:  decoded.Usage.InputTokens + decoded.Usage.OutputTokens,
		},
	}
	if ans, ok := decoded.Results["decision"]; ok {
		switch v := ans.Answer.(type) {
		case string:
			res.Selected = v
		case bool:
			if v {
				res.Selected = "true"
			} else {
				res.Selected = "false"
			}
		}
		res.Confidence = ans.Confidence
		if res.Confidence == 0 {
			res.Confidence = ans.Probability
		}
		if res.Confidence == 0 && res.Selected != "" {
			res.Confidence = ans.Probabilities[res.Selected]
		}
	}
	return res, nil
}

// --- 3. TypeSafe Jev API (POST /v1/systemone) ---

type typeSafeDecisionRequest struct {
	Model     string                            `json:"model"`
	State     string                            `json:"state"`
	Questions map[string]geminiDecisionQuestion `json:"questions"`
}

type typeSafeDecisionResponse struct {
	Model   string `json:"model"`
	Answers map[string]struct {
		Type          string             `json:"type"`
		Choice        string             `json:"choice"`
		Noul          float64            `json:"noul"`
		Probabilities map[string]float64 `json:"probabilities"`
	} `json:"answers"`
	Usage struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (r *ProviderRouter) decideTypeSafe(ctx context.Context, target upstreamTarget, model string, req domain.DecisionRequest) (domain.DecisionResult, error) {
	q := geminiDecisionQuestion{
		Instructions: req.Prompt,
	}
	if len(req.Candidates) > 0 {
		q.Type = "choice"
		q.Criteria = make(map[string]string, len(req.Candidates))
		for _, c := range req.Candidates {
			q.Criteria[c] = c
		}
	} else {
		q.Type = "noul"
	}
	body, err := json.Marshal(typeSafeDecisionRequest{
		Model:     model,
		State:     decisionInputText(req),
		Questions: map[string]geminiDecisionQuestion{"decision": q},
	})
	if err != nil {
		return domain.DecisionResult{}, err
	}
	base := strings.TrimRight(target.baseURL, "/")
	path := "/v1/systemone"
	switch {
	case strings.HasSuffix(base, "/systemone"):
		path = ""
	case strings.HasSuffix(base, "/v1"):
		path = "/systemone"
	}
	var decoded typeSafeDecisionResponse
	if _, err := r.doJSON(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("Authorization", "Bearer "+target.apiKey)
	}, &decoded); err != nil {
		return domain.DecisionResult{}, err
	}
	if decoded.Error != nil && decoded.Error.Message != "" {
		return domain.DecisionResult{}, platformerr.New(http.StatusInternalServerError, "upstream_error", decoded.Error.Message)
	}
	res := domain.DecisionResult{
		Model: model,
		Usage: &domain.TokenUsage{
			InputTokens:  decoded.Usage.InputTokens,
			OutputTokens: decoded.Usage.OutputTokens,
			TotalTokens:  decoded.Usage.InputTokens + decoded.Usage.OutputTokens,
		},
	}
	if ans, ok := decoded.Answers["decision"]; ok {
		if ans.Choice != "" {
			res.Selected = ans.Choice
			res.Confidence = ans.Probabilities[ans.Choice]
		} else {
			if ans.Noul >= 0.5 {
				res.Selected = "true"
			} else {
				res.Selected = "false"
			}
			res.Confidence = ans.Noul
		}
	}
	return res, nil
}

// --- Fallback for standard chat models used as decision router ---

func (r *ProviderRouter) decideFallbackChat(ctx context.Context, model string, req domain.DecisionRequest) (domain.DecisionResult, error) {
	prompt := req.Prompt
	if len(req.Candidates) > 0 {
		prompt += "\nCandidates: " + strings.Join(req.Candidates, ", ")
	}
	if strings.TrimSpace(req.Context) != "" {
		prompt += "\nContext:\n" + req.Context
	}
	prompt += "\nRespond ONLY with JSON: {\"selected\":\"<choice>\",\"confidence\":0.0,\"reason\":\"...\"}"
	chatRes, err := r.GenerateChat(ctx, domain.TextGenerationRequest{
		Model:       model,
		Messages:    []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: prompt}},
		Temperature: 0,
		RequestID:   req.RequestID,
		TaskKey:     req.TaskKey,
	})
	if err != nil {
		return domain.DecisionResult{}, err
	}
	extracted, err := domain.ExtractJSON(chatRes.Content)
	if err != nil {
		return domain.DecisionResult{Model: model, Selected: strings.TrimSpace(chatRes.Content), Usage: chatRes.Usage}, nil
	}
	var parsed struct {
		Selected   string  `json:"selected"`
		Confidence float64 `json:"confidence"`
		Reason     string  `json:"reason"`
	}
	if json.Unmarshal([]byte(extracted), &parsed) != nil {
		return domain.DecisionResult{Model: model, Selected: strings.TrimSpace(chatRes.Content), Usage: chatRes.Usage}, nil
	}
	return domain.DecisionResult{
		Model:      model,
		Selected:   parsed.Selected,
		Confidence: parsed.Confidence,
		Reason:     parsed.Reason,
		Usage:      chatRes.Usage,
	}, nil
}
