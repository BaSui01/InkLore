package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
)

const maxDecisionQuestions = 1000

// Decide executes discriminative ("System One") classification, routing, and scoring
// strictly by target.Protocol with zero chat fallback or protocol name-guessing.
func (r *ProviderRouter) Decide(ctx context.Context, req domain.DecisionRequest) (result domain.DecisionResult, err error) {
	if r == nil || (!r.isLiveAPI && r.tenantDispatchResolver == nil && r.tenantResolver == nil) {
		return domain.DecisionResult{}, domain.ErrProviderNotConfigured
	}
	if strings.TrimSpace(req.Model) == "" && strings.TrimSpace(req.ModelID) == "" {
		return domain.DecisionResult{}, platformerr.New(http.StatusBadRequest, "llm_model_required", "llm.invalid_request")
	}

	target, model, err := r.resolveTenantTarget(ctx, req.TenantID, req.ModelID, req.PolicyVersionID, req.Model, req.TaskKey, req.RequestID)
	if err != nil {
		return domain.DecisionResult{}, err
	}
	if target.ModelType != "" && !strings.EqualFold(strings.TrimSpace(target.ModelType), domain.ModelTypeDecision) {
		return domain.DecisionResult{}, domain.ErrCapability
	}
	if req.HasVisionInput() && !targetHasCapability(target.Capabilities, string(domain.CapabilityVision)) {
		return domain.DecisionResult{}, domain.ErrVisionNotSupported
	}

	questions, err := normalizeDecisionQuestions(req)
	if err != nil {
		return domain.DecisionResult{}, err
	}

	upstream := toUpstreamTarget(target)
	startedAt := time.Now()
	defer func() {
		r.recordUpstream(upstream, err)
		inTok := 0
		if result.Usage != nil {
			inTok = result.Usage.InputTokens
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, upstream, startedAt, inTok, 0, err)
	}()

	switch target.Protocol {
	case domain.ProtocolOpenAI:
		return r.decideOpenAI(ctx, upstream, model, req, questions)
	case domain.ProtocolGemini:
		return r.decideGemini(ctx, upstream, model, req, questions)
	case domain.ProtocolTypeSafe:
		return r.decideTypeSafe(ctx, upstream, model, req, questions)
	default:
		return domain.DecisionResult{}, domain.ErrCapability
	}
}

func normalizeDecisionQuestions(req domain.DecisionRequest) ([]domain.DecisionQuestion, error) {
	if len(req.Questions) > 0 {
		if len(req.Questions) > maxDecisionQuestions {
			return nil, domain.ErrInvalid
		}
		seen := make(map[string]struct{}, len(req.Questions))
		out := make([]domain.DecisionQuestion, 0, len(req.Questions))
		for i, q := range req.Questions {
			name := strings.TrimSpace(q.Name)
			if name == "" {
				if len(req.Questions) == 1 {
					name = "decision"
				} else {
					name = fmt.Sprintf("q_%d", i+1)
				}
			}
			if _, exists := seen[name]; exists {
				return nil, domain.ErrInvalid
			}
			seen[name] = struct{}{}

			prompt := strings.TrimSpace(q.Prompt)
			if prompt == "" {
				return nil, domain.ErrInvalid
			}

			switch q.Kind {
			case domain.DecisionKindBoolean:
			case domain.DecisionKindChoice:
				if len(q.Options) == 0 || len(q.Options) > 255 {
					return nil, domain.ErrInvalid
				}
				for _, opt := range q.Options {
					if strings.TrimSpace(opt.Key) == "" {
						return nil, domain.ErrInvalid
					}
				}
			case domain.DecisionKindScore:
				if len(q.Options) < 2 || len(q.Options) > 10 {
					return nil, domain.ErrInvalid
				}
				for _, opt := range q.Options {
					if strings.TrimSpace(opt.Key) == "" {
						return nil, domain.ErrInvalid
					}
				}
			default:
				return nil, domain.ErrInvalid
			}

			opts := make([]domain.DecisionOption, len(q.Options))
			for idx, opt := range q.Options {
				opts[idx] = domain.DecisionOption{
					Key:         strings.TrimSpace(opt.Key),
					Description: strings.TrimSpace(opt.Description),
				}
			}
			out = append(out, domain.DecisionQuestion{
				Name:    name,
				Kind:    q.Kind,
				Prompt:  prompt,
				Options: opts,
			})
		}
		return out, nil
	}

	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return nil, domain.ErrInvalid
	}
	if len(req.Candidates) > 0 {
		if len(req.Candidates) > 255 {
			return nil, domain.ErrInvalid
		}
		opts := make([]domain.DecisionOption, 0, len(req.Candidates))
		for _, c := range req.Candidates {
			trimmed := strings.TrimSpace(c)
			if trimmed == "" {
				return nil, domain.ErrInvalid
			}
			opts = append(opts, domain.DecisionOption{
				Key:         trimmed,
				Description: trimmed,
			})
		}
		return []domain.DecisionQuestion{{
			Name:    "decision",
			Kind:    domain.DecisionKindChoice,
			Prompt:  prompt,
			Options: opts,
		}}, nil
	}

	return []domain.DecisionQuestion{{
		Name:   "decision",
		Kind:   domain.DecisionKindBoolean,
		Prompt: prompt,
	}}, nil
}

func decisionInputText(req domain.DecisionRequest) string {
	if strings.TrimSpace(req.Context) != "" {
		return req.Context
	}
	return req.Prompt
}

func buildOpenAIDecisionInput(req domain.DecisionRequest) any {
	if len(req.Inputs) == 0 {
		return decisionInputText(req)
	}
	if len(req.Inputs) == 1 && req.Inputs[0].Type == domain.ContentBlockText && strings.TrimSpace(req.Context) == "" {
		return req.Inputs[0].Text
	}
	parts := make([]map[string]any, 0, len(req.Inputs)+1)
	if strings.TrimSpace(req.Context) != "" {
		parts = append(parts, map[string]any{"type": "input_text", "text": req.Context})
	}
	for _, block := range req.Inputs {
		switch block.Type {
		case domain.ContentBlockText:
			parts = append(parts, map[string]any{"type": "input_text", "text": block.Text})
		case domain.ContentBlockImageBase64:
			mime := strings.TrimSpace(block.MimeType)
			if mime == "" {
				mime = "image/png"
			}
			imgURL := block.Data
			if !strings.HasPrefix(imgURL, "data:") {
				imgURL = fmt.Sprintf("data:%s;base64,%s", mime, block.Data)
			}
			item := map[string]any{"type": "input_image", "image_url": imgURL}
			if detail := strings.TrimSpace(block.Detail); detail != "" {
				item["detail"] = detail
			}
			parts = append(parts, item)
		case domain.ContentBlockImageURL:
			item := map[string]any{"type": "input_image", "image_url": block.URL}
			if detail := strings.TrimSpace(block.Detail); detail != "" {
				item["detail"] = detail
			}
			parts = append(parts, item)
		}
	}
	return parts
}

func buildGeminiDecisionInput(req domain.DecisionRequest) any {
	if len(req.Inputs) == 0 {
		return decisionInputText(req)
	}
	if len(req.Inputs) == 1 && req.Inputs[0].Type == domain.ContentBlockText && strings.TrimSpace(req.Context) == "" {
		return req.Inputs[0].Text
	}
	parts := make([]map[string]any, 0, len(req.Inputs)+1)
	if strings.TrimSpace(req.Context) != "" {
		parts = append(parts, map[string]any{"type": "text", "text": req.Context})
	}
	for _, block := range req.Inputs {
		switch block.Type {
		case domain.ContentBlockText:
			parts = append(parts, map[string]any{"type": "text", "text": block.Text})
		case domain.ContentBlockImageBase64:
			encoded, extractedMime := extractBase64DataAndMime(strings.TrimSpace(block.Data))
			mime := strings.TrimSpace(block.MimeType)
			if mime == "" {
				mime = extractedMime
			}
			parts = append(parts, map[string]any{
				"type": "image",
				"inlineData": map[string]any{
					"mimeType": mime,
					"data":     encoded,
				},
			})
		case domain.ContentBlockImageURL:
			parts = append(parts, map[string]any{
				"type":      "image_url",
				"image_url": block.URL,
			})
		}
	}
	return parts
}

type decisionUsagePayload struct {
	InputTokens        *int `json:"input_tokens,omitempty"`
	PromptTokens       *int `json:"prompt_tokens,omitempty"`
	OutputTokens       *int `json:"output_tokens,omitempty"`
	TotalTokens        *int `json:"total_tokens,omitempty"`
	InputTokensDetails *struct {
		TextTokens   int `json:"text_tokens"`
		ImageTokens  int `json:"image_tokens"`
		CachedTokens int `json:"cached_tokens"`
	} `json:"input_tokens_details,omitempty"`
	PromptTokensDetails *struct {
		TextTokens   int `json:"text_tokens"`
		ImageTokens  int `json:"image_tokens"`
		CachedTokens int `json:"cached_tokens"`
	} `json:"prompt_tokens_details,omitempty"`
}

func parseDecisionUsage(usage *decisionUsagePayload, meta *geminiImageUsageMetadata) (*domain.TokenUsage, error) {
	if usage != nil && (usage.InputTokens != nil || usage.PromptTokens != nil) {
		inTokens := 0
		if usage.InputTokens != nil {
			inTokens = *usage.InputTokens
		} else {
			inTokens = *usage.PromptTokens
		}
		var imgIn, cached int
		if usage.InputTokensDetails != nil {
			imgIn = usage.InputTokensDetails.ImageTokens
			cached = usage.InputTokensDetails.CachedTokens
		} else if usage.PromptTokensDetails != nil {
			imgIn = usage.PromptTokensDetails.ImageTokens
			cached = usage.PromptTokensDetails.CachedTokens
		}
		return &domain.TokenUsage{
			PromptTokens:          inTokens,
			CompletionTokens:      0,
			TotalTokens:           inTokens,
			CachedTokens:          cached,
			PromptCacheHitTokens:  cached,
			PromptCacheMissTokens: max(0, inTokens-cached),
			InputTokens:           inTokens,
			OutputTokens:          0,
			ImageInputTokens:      imgIn,
		}, nil
	}
	if meta != nil && (meta.PromptTokenCount > 0 || meta.TotalTokenCount > 0 || len(meta.PromptTokensDetails) > 0) {
		inTokens := meta.PromptTokenCount
		imgIn := 0
		for _, d := range meta.PromptTokensDetails {
			if strings.EqualFold(strings.TrimSpace(d.Modality), "IMAGE") {
				imgIn += d.TokenCount
			}
		}
		return &domain.TokenUsage{
			PromptTokens:     inTokens,
			CompletionTokens: 0,
			TotalTokens:      inTokens,
			InputTokens:      inTokens,
			OutputTokens:     0,
			ImageInputTokens: imgIn,
		}, nil
	}
	return nil, domain.ErrUsageMissing
}

// --- 1. OpenAI Decisions API (POST /v1/decisions) ---

type openAIDecisionChoice struct {
	Value       string `json:"value"`
	Description string `json:"description,omitempty"`
}

type openAIDecisionScoreLevel struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type openAIDecisionQuestion struct {
	Type         string                     `json:"type"`
	Name         string                     `json:"name"`
	Instructions string                     `json:"instructions"`
	Choices      []openAIDecisionChoice     `json:"choices,omitempty"`
	Levels       []openAIDecisionScoreLevel `json:"levels,omitempty"`
}

type openAIDecisionRequest struct {
	Model     string                   `json:"model"`
	Input     any                      `json:"input"`
	Questions []openAIDecisionQuestion `json:"questions"`
}

type openAIDecisionAnswer struct {
	Name          string             `json:"name"`
	Type          string             `json:"type"`
	SelectedValue string             `json:"selected_value,omitempty"`
	SelectedLabel string             `json:"selected_label,omitempty"`
	Probability   *float64           `json:"probability,omitempty"`
	ExpectedScore float64            `json:"expected_score,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
	Distribution  map[string]float64 `json:"distribution,omitempty"`
	Confidence    float64            `json:"confidence,omitempty"`
	Reason        string             `json:"reason,omitempty"`
	Explanation   string             `json:"explanation,omitempty"`
}

type openAIDecisionResponse struct {
	Model       string                 `json:"model"`
	Reason      string                 `json:"reason,omitempty"`
	Explanation string                 `json:"explanation,omitempty"`
	Answers     []openAIDecisionAnswer `json:"answers"`
	Usage       *decisionUsagePayload  `json:"usage,omitempty"`
	Error       *struct {
		Message string `json:"message"`
		Type    string `json:"type"`
	} `json:"error,omitempty"`
}

func (r *ProviderRouter) decideOpenAI(ctx context.Context, target upstreamTarget, model string, req domain.DecisionRequest, questions []domain.DecisionQuestion) (domain.DecisionResult, error) {
	wireQuestions := make([]openAIDecisionQuestion, 0, len(questions))
	for _, q := range questions {
		item := openAIDecisionQuestion{
			Name:         q.Name,
			Instructions: q.Prompt,
		}
		switch q.Kind {
		case domain.DecisionKindBoolean:
			item.Type = "predicate"
		case domain.DecisionKindChoice:
			item.Type = "choice"
			item.Choices = make([]openAIDecisionChoice, 0, len(q.Options))
			for _, opt := range q.Options {
				item.Choices = append(item.Choices, openAIDecisionChoice{
					Value:       opt.Key,
					Description: opt.Description,
				})
			}
		case domain.DecisionKindScore:
			item.Type = "score"
			item.Levels = make([]openAIDecisionScoreLevel, 0, len(q.Options))
			for _, opt := range q.Options {
				item.Levels = append(item.Levels, openAIDecisionScoreLevel{
					Label:       opt.Key,
					Description: opt.Description,
				})
			}
		}
		wireQuestions = append(wireQuestions, item)
	}

	body, err := json.Marshal(openAIDecisionRequest{
		Model:     model,
		Input:     buildOpenAIDecisionInput(req),
		Questions: wireQuestions,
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
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = strings.TrimSpace(decoded.Error.Type)
		}
		if msg == "" {
			msg = "upstream openai decisions error"
		}
		return domain.DecisionResult{}, platformerr.Wrap(newUpstreamDetailedStatusError(http.StatusBadGateway, strings.TrimSpace(decoded.Error.Type), msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	usage, err := parseDecisionUsage(decoded.Usage, nil)
	if err != nil {
		return domain.DecisionResult{}, err
	}

	answerByName := make(map[string]openAIDecisionAnswer, len(decoded.Answers))
	for _, ans := range decoded.Answers {
		if ans.Name != "" {
			answerByName[ans.Name] = ans
		}
	}

	answers := make(map[string]domain.DecisionAnswer, len(questions))
	for i, q := range questions {
		ans, ok := answerByName[q.Name]
		if !ok && i < len(decoded.Answers) && decoded.Answers[i].Name == "" {
			ans = decoded.Answers[i]
			ok = true
		}
		if !ok {
			return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("openai decisions response missing answer for question %q", q.Name)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		dist := ans.Distribution
		if len(dist) == 0 {
			dist = ans.Probabilities
		}
		da := domain.DecisionAnswer{
			Kind:         q.Kind,
			Distribution: dist,
			Confidence:   ans.Confidence,
		}
		switch q.Kind {
		case domain.DecisionKindBoolean:
			selected := strings.TrimSpace(ans.SelectedValue)
			if selected == "" {
				if ans.Probability == nil {
					return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("openai decisions response missing probability/selected_value for boolean question %q", q.Name)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
				}
				da.Probability = *ans.Probability
				if *ans.Probability >= 0.5 {
					selected = "true"
				} else {
					selected = "false"
				}
			} else if ans.Probability != nil {
				da.Probability = *ans.Probability
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && ans.Probability != nil {
				da.Confidence = *ans.Probability
			}
		case domain.DecisionKindChoice:
			selected := strings.TrimSpace(ans.SelectedValue)
			if selected == "" {
				selected = maxDistributionKey(dist)
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && selected != "" {
				da.Confidence = dist[selected]
			}
			if da.Confidence == 0 && ans.Probability != nil {
				da.Confidence = *ans.Probability
			}
		case domain.DecisionKindScore:
			da.ExpectedScore = ans.ExpectedScore
			selected := strings.TrimSpace(ans.SelectedLabel)
			if selected == "" {
				selected = strings.TrimSpace(ans.SelectedValue)
			}
			if selected == "" {
				selected = maxDistributionKey(dist)
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && selected != "" {
				da.Confidence = dist[selected]
			}
			if da.Confidence == 0 && ans.Probability != nil {
				da.Confidence = *ans.Probability
			}
		}
		answers[q.Name] = da
	}

	// OpenAI decision result assembly
	res := domain.DecisionResult{
		Model:   model,
		Reason:  firstNonEmptyDecisionStr(decoded.Reason, decoded.Explanation),
		Answers: answers,
		Usage:   usage,
	}
	if primary, ok := answers[questions[0].Name]; ok {
		res.Selected = primary.SelectedKey
		res.Confidence = primary.Confidence
		if primaryAns, exists := answerByName[questions[0].Name]; exists {
			if r := firstNonEmptyDecisionStr(primaryAns.Reason, primaryAns.Explanation); r != "" {
				res.Reason = r
			}
		} else if len(decoded.Answers) > 0 {
			if r := firstNonEmptyDecisionStr(decoded.Answers[0].Reason, decoded.Answers[0].Explanation); r != "" {
				res.Reason = r
			}
		}
	}
	return res, nil
}

// --- 2. Google Gemini Decisions API (POST /v1beta/decisions) ---

type geminiDecisionRequest struct {
	Model     string         `json:"model"`
	Input     any            `json:"input"`
	Questions map[string]any `json:"questions"`
}

type geminiDecisionResponse struct {
	Model       string `json:"model,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Explanation string `json:"explanation,omitempty"`
	Answers     map[string]struct {
		Type          string             `json:"type"`
		Choice        string             `json:"choice,omitempty"`
		Noul          *float64           `json:"noul,omitempty"`
		ExpectedScore float64            `json:"expected_score,omitempty"`
		Probabilities map[string]float64 `json:"probabilities,omitempty"`
		Confidence    float64            `json:"confidence,omitempty"`
		Reason        string             `json:"reason,omitempty"`
		Explanation   string             `json:"explanation,omitempty"`
	} `json:"answers"`
	Usage         *decisionUsagePayload     `json:"usage,omitempty"`
	UsageMetadata *geminiImageUsageMetadata `json:"usageMetadata,omitempty"`
	Error         *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func buildDecisionQuestionsMap(questions []domain.DecisionQuestion, promptKey string) map[string]any {
	out := make(map[string]any, len(questions))
	for _, q := range questions {
		switch q.Kind {
		case domain.DecisionKindBoolean:
			out[q.Name] = map[string]any{
				"type":    "noul",
				promptKey: q.Prompt,
			}
		case domain.DecisionKindChoice:
			criteria := make(map[string]string, len(q.Options))
			for _, opt := range q.Options {
				desc := opt.Description
				if desc == "" {
					desc = opt.Key
				}
				criteria[opt.Key] = desc
			}
			out[q.Name] = map[string]any{
				"type":     "choice",
				promptKey:  q.Prompt,
				"criteria": criteria,
			}
		case domain.DecisionKindScore:
			// Score criteria MUST be an ordered string slice preserving option order.
			criteria := make([]string, 0, len(q.Options))
			for _, opt := range q.Options {
				entry := opt.Key
				if opt.Description != "" && opt.Description != opt.Key {
					entry = opt.Key + ": " + opt.Description
				}
				criteria = append(criteria, entry)
			}
			out[q.Name] = map[string]any{
				"type":     "score",
				promptKey:  q.Prompt,
				"criteria": criteria,
			}
		}
	}
	return out
}

func buildGeminiDecisionQuestionsMap(questions []domain.DecisionQuestion) map[string]any {
	return buildDecisionQuestionsMap(questions, "instructions")
}

func buildTypeSafeQuestionsMap(questions []domain.DecisionQuestion) map[string]any {
	return buildDecisionQuestionsMap(questions, "question")
}

func (r *ProviderRouter) decideGemini(ctx context.Context, target upstreamTarget, model string, req domain.DecisionRequest, questions []domain.DecisionQuestion) (domain.DecisionResult, error) {
	body, err := json.Marshal(geminiDecisionRequest{
		Model:     model,
		Input:     buildGeminiDecisionInput(req),
		Questions: buildGeminiDecisionQuestionsMap(questions),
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
	_, err = r.doJSON(ctx, target, path, body, func(request *http.Request) {
		request.Header.Set("x-goog-api-key", target.apiKey)
	}, &decoded)
	if err != nil {
		var statusErr domain.HTTPStatusError
		if errors.As(err, &statusErr) &&
			statusErr.ProviderHTTPStatus() == http.StatusUnauthorized &&
			!isOfficialGoogleBaseURL(target.baseURL) &&
			strings.TrimSpace(target.apiKey) != "" {
			// Some non-Google relays (e.g. NewAPI) do not accept x-goog-api-key on custom Gemini
			// decision routes and expect Authorization Bearer auth instead. Retry once with both.
			decoded = geminiDecisionResponse{}
			_, err = r.doJSON(ctx, target, path, body, func(request *http.Request) {
				request.Header.Set("x-goog-api-key", target.apiKey)
				request.Header.Set("Authorization", "Bearer "+target.apiKey)
			}, &decoded)
		}
	}
	if err != nil {
		return domain.DecisionResult{}, err
	}
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = "upstream gemini decisions error"
		}
		return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	usage, err := parseDecisionUsage(decoded.Usage, decoded.UsageMetadata)
	if err != nil {
		return domain.DecisionResult{}, err
	}

	answers := make(map[string]domain.DecisionAnswer, len(questions))
	for _, q := range questions {
		ans, ok := decoded.Answers[q.Name]
		if !ok {
			return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("gemini decisions response missing answer for question %q", q.Name)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		da := domain.DecisionAnswer{
			Kind:         q.Kind,
			Distribution: ans.Probabilities,
			Confidence:   ans.Confidence,
		}
		switch q.Kind {
		case domain.DecisionKindBoolean:
			if ans.Noul == nil {
				return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("gemini decisions response missing noul probability for boolean question %q", q.Name)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
			}
			da.Probability = *ans.Noul
			if *ans.Noul >= 0.5 {
				da.SelectedKey = "true"
			} else {
				da.SelectedKey = "false"
			}
			if da.Confidence == 0 {
				da.Confidence = *ans.Noul
			}
		case domain.DecisionKindChoice:
			selected := strings.TrimSpace(ans.Choice)
			if selected == "" {
				selected = maxDistributionKey(ans.Probabilities)
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && selected != "" {
				da.Confidence = ans.Probabilities[selected]
			}
		case domain.DecisionKindScore:
			da.ExpectedScore = ans.ExpectedScore
			selected := strings.TrimSpace(ans.Choice)
			if selected == "" {
				selected = maxDistributionKey(ans.Probabilities)
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && selected != "" {
				da.Confidence = ans.Probabilities[selected]
			}
		}
		answers[q.Name] = da
	}

	// Gemini decision result assembly
	res := domain.DecisionResult{
		Model:   model,
		Reason:  firstNonEmptyDecisionStr(decoded.Reason, decoded.Explanation),
		Answers: answers,
		Usage:   usage,
	}
	if primary, ok := answers[questions[0].Name]; ok {
		res.Selected = primary.SelectedKey
		res.Confidence = primary.Confidence
		if primaryRaw, exists := decoded.Answers[questions[0].Name]; exists {
			if r := firstNonEmptyDecisionStr(primaryRaw.Reason, primaryRaw.Explanation); r != "" {
				res.Reason = r
			}
		}
	}
	return res, nil
}

// --- 3. TypeSafe Jev API (POST /v1/systemone) ---

type typeSafeDecisionRequest struct {
	Model     string         `json:"model"`
	State     any            `json:"state"`
	Questions map[string]any `json:"questions"`
}

type typeSafeDecisionResponse struct {
	Model       string `json:"model"`
	Reason      string `json:"reason,omitempty"`
	Explanation string `json:"explanation,omitempty"`
	Answers     map[string]struct {
		Type          string             `json:"type"`
		Choice        string             `json:"choice"`
		Noul          *float64           `json:"noul"`
		ExpectedScore float64            `json:"expected_score,omitempty"`
		Confidence    float64            `json:"confidence,omitempty"`
		Probabilities map[string]float64 `json:"probabilities"`
		Reason        string             `json:"reason,omitempty"`
		Explanation   string             `json:"explanation,omitempty"`
	} `json:"answers"`
	Usage *decisionUsagePayload `json:"usage,omitempty"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (r *ProviderRouter) decideTypeSafe(ctx context.Context, target upstreamTarget, model string, req domain.DecisionRequest, questions []domain.DecisionQuestion) (domain.DecisionResult, error) {
	body, err := json.Marshal(typeSafeDecisionRequest{
		Model:     model,
		State:     buildGeminiDecisionInput(req),
		Questions: buildTypeSafeQuestionsMap(questions),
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
	if decoded.Error != nil {
		msg := strings.TrimSpace(decoded.Error.Message)
		if msg == "" {
			msg = "upstream typesafe decisions error"
		}
		return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, msg), http.StatusBadGateway, "upstream_error", "llm.generation_failed")
	}

	usage, err := parseDecisionUsage(decoded.Usage, nil)
	if err != nil {
		return domain.DecisionResult{}, err
	}

	answers := make(map[string]domain.DecisionAnswer, len(questions))
	for _, q := range questions {
		ans, ok := decoded.Answers[q.Name]
		if !ok {
			return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("typesafe decisions response missing answer for question %q", q.Name)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
		}
		da := domain.DecisionAnswer{
			Kind:         q.Kind,
			Distribution: ans.Probabilities,
			Confidence:   ans.Confidence,
		}
		switch q.Kind {
		case domain.DecisionKindBoolean:
			if ans.Noul == nil {
				return domain.DecisionResult{}, platformerr.Wrap(newUpstreamStatusError(http.StatusBadGateway, fmt.Sprintf("typesafe decisions response missing noul probability for boolean question %q", q.Name)), http.StatusBadGateway, "upstream_invalid_response", "llm.generation_failed")
			}
			da.Probability = *ans.Noul
			if *ans.Noul >= 0.5 {
				da.SelectedKey = "true"
			} else {
				da.SelectedKey = "false"
			}
			if da.Confidence == 0 {
				da.Confidence = *ans.Noul
			}
		case domain.DecisionKindChoice:
			selected := strings.TrimSpace(ans.Choice)
			if selected == "" {
				selected = maxDistributionKey(ans.Probabilities)
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && selected != "" {
				da.Confidence = ans.Probabilities[selected]
			}
		case domain.DecisionKindScore:
			da.ExpectedScore = ans.ExpectedScore
			selected := strings.TrimSpace(ans.Choice)
			if selected == "" {
				selected = maxDistributionKey(ans.Probabilities)
			}
			da.SelectedKey = selected
			if da.Confidence == 0 && selected != "" {
				da.Confidence = ans.Probabilities[selected]
			}
		}
		answers[q.Name] = da
	}

	res := domain.DecisionResult{
		Model:   model,
		Reason:  firstNonEmptyDecisionStr(decoded.Reason, decoded.Explanation),
		Answers: answers,
		Usage:   usage,
	}
	if primary, ok := answers[questions[0].Name]; ok {
		res.Selected = primary.SelectedKey
		res.Confidence = primary.Confidence
		if primaryRaw, exists := decoded.Answers[questions[0].Name]; exists {
			if r := firstNonEmptyDecisionStr(primaryRaw.Reason, primaryRaw.Explanation); r != "" {
				res.Reason = r
			}
		}
	}
	return res, nil
}

func isOfficialGoogleBaseURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	return host == "googleapis.com" || strings.HasSuffix(host, ".googleapis.com")
}

func firstNonEmptyDecisionStr(values ...string) string {
	for _, v := range values {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func maxDistributionKey(dist map[string]float64) string {
	if len(dist) == 0 {
		return ""
	}
	keys := make([]string, 0, len(dist))
	for k := range dist {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	bestKey := keys[0]
	bestVal := dist[bestKey]
	for _, k := range keys[1:] {
		if dist[k] > bestVal {
			bestKey = k
			bestVal = dist[k]
		}
	}
	return bestKey
}
