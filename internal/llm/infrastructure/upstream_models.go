package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/logger"
)

type UpstreamModelService struct{}

func (s *UpstreamModelService) FetchUpstreamModels(ctx context.Context, q d.UpstreamModelsQuery) ([]d.UpstreamModelItem, error) {
	return FetchUpstreamModels(ctx, q)
}

func isDevFakeIPAllowed() bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "development")
}

// FetchUpstreamModels 向上游供应商/端点请求获取可用模型标识与元数据列表，严格基于上游响应，无静态假数据或隐式回退。
func FetchUpstreamModels(ctx context.Context, q d.UpstreamModelsQuery) ([]d.UpstreamModelItem, error) {
	protocol := normalizeProtocol(q.Protocol)
	if protocol == "" {
		return nil, fmt.Errorf("%w: unsupported protocol %q", d.ErrInvalid, q.Protocol)
	}
	if protocol == protocolTypeSafe {
		return nil, fmt.Errorf("%w: typesafe protocol does not support upstream model listing", d.ErrCapability)
	}

	baseURL := strings.TrimRight(strings.TrimSpace(q.BaseURL), "/")
	if baseURL == "" {
		return nil, fmt.Errorf("%w: base_url is required", d.ErrInvalid)
	}
	// Never resolve a client-supplied key string as a server environment variable.
	// Catalog discovery may use only the literal key explicitly supplied by the operator.
	apiKey := strings.TrimSpace(q.APIKey)

	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	policy := httpguard.Policy{
		Timeout:          10 * time.Second,
		MaxResponseBytes: 1 << 20,
		DisableProxy:     true,
		AllowFakeIP:      isDevFakeIPAllowed(),
	}
	validated, err := httpguard.ValidateURL(reqCtx, baseURL, policy)
	if err != nil {
		return nil, fmt.Errorf("%w: unsafe upstream model endpoint", d.ErrInvalid)
	}
	if !strings.EqualFold(validated.Scheme, "https") || validated.RawQuery != "" || validated.Fragment != "" {
		return nil, fmt.Errorf("%w: upstream model endpoint requires HTTPS without query or fragment", d.ErrInvalid)
	}

	client := httpguard.NewClient(policy)
	// Never follow provider-controlled redirects.
	// A redirect could otherwise change the destination or forward credentials.
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}

	var items []d.UpstreamModelItem
	switch protocol {
	case protocolAnthropic:
		items, err = fetchAnthropicModels(reqCtx, client, baseURL, apiKey)
	case protocolGemini, protocolGeminiInteractions:
		items, err = fetchGeminiModels(reqCtx, client, baseURL, apiKey)
	case protocolOpenAI, protocolResponses:
		items, err = fetchOpenAIModels(reqCtx, client, baseURL, apiKey)
	default:
		return nil, fmt.Errorf("%w: unsupported protocol %q", d.ErrInvalid, q.Protocol)
	}
	if err != nil {
		return nil, err
	}

	// Best-effort metadata enrichment from NewAPI/OneAPI /api/pricing on the same validated HTTPS origin.
	// Failure here never fails model discovery and never leaks credentials (no auth header is sent).
	if pricingByModel := fetchNewAPIPricingMetadata(reqCtx, client, validated); len(pricingByModel) > 0 {
		enrichUpstreamItemsWithPricing(items, pricingByModel)
	}
	for i := range items {
		finalizeUpstreamItem(&items[i])
	}
	return items, nil
}

func openAIModelsURL(base string) string {
	b := strings.TrimRight(strings.TrimSpace(base), "/")
	b = strings.TrimRight(strings.TrimSuffix(b, "/responses"), "/")
	b = strings.TrimRight(strings.TrimSuffix(b, "/chat/completions"), "/")
	if strings.HasSuffix(b, "/models") {
		return b
	}
	if strings.HasSuffix(b, "/v1") || strings.Contains(b, "/v1/") {
		return b + "/models"
	}
	return b + "/v1/models"
}

func fetchOpenAIModels(ctx context.Context, client *http.Client, baseURL, apiKey string) ([]d.UpstreamModelItem, error) {
	return doFetchOpenAIModels(ctx, client, openAIModelsURL(baseURL), apiKey)
}

func doFetchOpenAIModels(ctx context.Context, client *http.Client, targetURL, apiKey string) ([]d.UpstreamModelItem, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid upstream model request", d.ErrInvalid)
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "InkLore-Gateway/1.0")
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("upstream connection failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("read upstream response failed: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, newUpstreamStatusError(resp.StatusCode, extractUpstreamErrorBodyMessage(body, resp.StatusCode))
	}

	var parsed struct {
		Data []struct {
			ID                     string   `json:"id"`
			Name                   string   `json:"name"`
			Description            string   `json:"description"`
			OwnedBy                string   `json:"owned_by"`
			SupportedEndpointTypes []string `json:"supported_endpoint_types"`
			ContextLength          int64    `json:"context_length"`
			ContextWindow          int64    `json:"context_window"`
			MaxContextLength       int64    `json:"max_context_length"`
			MaxOutputTokens        int64    `json:"max_output_tokens"`
			MaxTokens              int64    `json:"max_tokens"`
		} `json:"data"`
		Models []struct {
			Name                   string   `json:"name"`
			ID                     string   `json:"id"`
			DisplayName            string   `json:"display_name"`
			Description            string   `json:"description"`
			OwnedBy                string   `json:"owned_by"`
			SupportedEndpointTypes []string `json:"supported_endpoint_types"`
			ContextLength          int64    `json:"context_length"`
			ContextWindow          int64    `json:"context_window"`
			MaxOutputTokens        int64    `json:"max_output_tokens"`
		} `json:"models"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("parse upstream models json failed: %w", err)
	}
	if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
		return nil, newUpstreamStatusError(http.StatusBadGateway, logger.SanitizeTransportErrorMessage(parsed.Error.Message))
	}

	seen := make(map[string]bool)
	items := make([]d.UpstreamModelItem, 0, len(parsed.Data)+len(parsed.Models))
	for _, item := range parsed.Data {
		id := strings.TrimSpace(item.ID)
		if id != "" && !seen[id] {
			seen[id] = true
			name := strings.TrimSpace(item.Name)
			if name == "" {
				name = id
			}
			ctxWin := firstPositiveInt64(item.ContextWindow, item.ContextLength, item.MaxContextLength)
			maxOut := firstPositiveInt64(item.MaxOutputTokens, item.MaxTokens)
			items = append(items, d.UpstreamModelItem{
				ID:                 id,
				Name:               name,
				Description:        strings.TrimSpace(item.Description),
				OwnedBy:            strings.TrimSpace(item.OwnedBy),
				SupportedProtocols: mapEndpointTypesToProtocols(item.SupportedEndpointTypes),
				ContextWindow:      ctxWin,
				MaxOutputTokens:    maxOut,
				ModelType:          inferModelTypeFromEndpoints(item.SupportedEndpointTypes, nil),
			})
		}
	}
	for _, item := range parsed.Models {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			id = strings.TrimSpace(item.Name)
		}
		if id != "" && !seen[id] {
			seen[id] = true
			name := strings.TrimSpace(item.DisplayName)
			if name == "" {
				name = id
			}
			items = append(items, d.UpstreamModelItem{
				ID:                 id,
				Name:               name,
				Description:        strings.TrimSpace(item.Description),
				OwnedBy:            strings.TrimSpace(item.OwnedBy),
				SupportedProtocols: mapEndpointTypesToProtocols(item.SupportedEndpointTypes),
				ContextWindow:      firstPositiveInt64(item.ContextWindow, item.ContextLength),
				MaxOutputTokens:    item.MaxOutputTokens,
				ModelType:          inferModelTypeFromEndpoints(item.SupportedEndpointTypes, nil),
			})
		}
	}

	if len(items) == 0 {
		return nil, errors.New("upstream returned empty model list")
	}
	return items, nil
}

func fetchAnthropicModels(ctx context.Context, client *http.Client, baseURL, apiKey string) ([]d.UpstreamModelItem, error) {
	targetURL := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	targetURL = strings.TrimRight(strings.TrimSuffix(targetURL, "/messages"), "/")
	if !strings.HasSuffix(targetURL, "/models") {
		if strings.HasSuffix(targetURL, "/v1") || strings.Contains(targetURL, "/v1/") {
			targetURL += "/models"
		} else {
			targetURL += "/v1/models"
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid upstream model request", d.ErrInvalid)
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("anthropic-version", "2023-06-01")
	req.Header.Set("User-Agent", "InkLore-Gateway/1.0")
	if apiKey != "" {
		req.Header.Set("x-api-key", apiKey)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("anthropic connection failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("read anthropic response failed: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, newUpstreamStatusError(resp.StatusCode, extractUpstreamErrorBodyMessage(body, resp.StatusCode))
	}

	var parsed struct {
		Data []struct {
			ID              string `json:"id"`
			DisplayName     string `json:"display_name"`
			MaxInputTokens  int64  `json:"max_input_tokens"`
			MaxOutputTokens int64  `json:"max_tokens"`
		} `json:"data"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("parse anthropic models json failed: %w", err)
	}
	if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
		return nil, newUpstreamStatusError(http.StatusBadGateway, logger.SanitizeTransportErrorMessage(parsed.Error.Message))
	}

	if len(parsed.Data) == 0 {
		return nil, errors.New("anthropic returned empty model list")
	}

	seen := make(map[string]bool)
	items := make([]d.UpstreamModelItem, 0, len(parsed.Data))
	for _, item := range parsed.Data {
		id := strings.TrimSpace(item.ID)
		if id != "" && !seen[id] {
			seen[id] = true
			name := strings.TrimSpace(item.DisplayName)
			if name == "" {
				name = id
			}
			var ctxWin int64
			if item.MaxInputTokens > 0 {
				ctxWin = item.MaxInputTokens + maxInt64(item.MaxOutputTokens, 0)
			}
			items = append(items, d.UpstreamModelItem{
				ID:                 id,
				Name:               name,
				Vendor:             "anthropic",
				SupportedProtocols: []string{d.ProtocolAnthropic},
				ContextWindow:      ctxWin,
				MaxOutputTokens:    maxInt64(item.MaxOutputTokens, 0),
			})
		}
	}
	if len(items) == 0 {
		return nil, errors.New("anthropic returned empty model list")
	}
	return items, nil
}

func fetchGeminiModels(ctx context.Context, client *http.Client, baseURL, apiKey string) ([]d.UpstreamModelItem, error) {
	targetURL := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	targetURL = strings.TrimRight(strings.TrimSuffix(targetURL, "/interactions"), "/")
	if !strings.HasSuffix(targetURL, "/models") {
		targetURL = targetURL + geminiAPIPrefix(targetURL, nil) + "/models"
	}

	// Gemini accepts x-goog-api-key; never duplicate a secret in the URL query.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid upstream model request", d.ErrInvalid)
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "InkLore-Gateway/1.0")
	if apiKey != "" {
		req.Header.Set("x-goog-api-key", apiKey)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("gemini connection failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("read gemini response failed: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, newUpstreamStatusError(resp.StatusCode, extractUpstreamErrorBodyMessage(body, resp.StatusCode))
	}

	var parsed struct {
		Models []struct {
			Name                       string   `json:"name"`
			DisplayName                string   `json:"displayName"`
			Description                string   `json:"description"`
			InputTokenLimit            int64    `json:"inputTokenLimit"`
			OutputTokenLimit           int64    `json:"outputTokenLimit"`
			SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
			Thinking                   *bool    `json:"thinking"`
		} `json:"models"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("parse gemini models json failed: %w", err)
	}
	if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
		return nil, newUpstreamStatusError(http.StatusBadGateway, logger.SanitizeTransportErrorMessage(parsed.Error.Message))
	}

	if len(parsed.Models) == 0 {
		return nil, errors.New("gemini returned empty model list")
	}

	seen := make(map[string]bool)
	items := make([]d.UpstreamModelItem, 0, len(parsed.Models))
	for _, item := range parsed.Models {
		cleanID := strings.TrimPrefix(strings.TrimSpace(item.Name), "models/")
		if cleanID != "" && !seen[cleanID] {
			seen[cleanID] = true
			name := strings.TrimSpace(item.DisplayName)
			if name == "" {
				name = cleanID
			}
			var ctxWin int64
			if item.InputTokenLimit > 0 {
				ctxWin = item.InputTokenLimit
			}
			var caps []string
			modelType := inferGeminiModelType(item.SupportedGenerationMethods)
			if modelType == d.ModelTypeLLM && item.Thinking != nil && *item.Thinking {
				caps = []string{"text", "reasoning"}
			}
			items = append(items, d.UpstreamModelItem{
				ID:                 cleanID,
				Name:               name,
				Description:        strings.TrimSpace(item.Description),
				ModelType:          modelType,
				Capabilities:       caps,
				SupportedProtocols: []string{d.ProtocolGemini},
				ContextWindow:      ctxWin,
				MaxOutputTokens:    maxInt64(item.OutputTokenLimit, 0),
			})
		}
	}
	if len(items) == 0 {
		return nil, errors.New("gemini returned empty model list")
	}
	return items, nil
}

type newAPIPricingItem struct {
	ModelName              string   `json:"model_name"`
	Description            string   `json:"description"`
	Icon                   string   `json:"icon"`
	Tags                   string   `json:"tags"`
	SupportedEndpointTypes []string `json:"supported_endpoint_types"`
	BillingExpr            string   `json:"billing_expr"`
}

func fetchNewAPIPricingMetadata(ctx context.Context, client *http.Client, validatedBase *url.URL) map[string]newAPIPricingItem {
	if validatedBase == nil || !strings.EqualFold(validatedBase.Scheme, "https") || validatedBase.Host == "" {
		return nil
	}
	pricingURL := (&url.URL{
		Scheme: "https",
		Host:   validatedBase.Host,
		Path:   "/api/pricing",
	}).String()

	probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, pricingURL, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "InkLore-Gateway/1.0")

	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil
	}
	var parsed struct {
		Data []newAPIPricingItem `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || len(parsed.Data) == 0 {
		return nil
	}
	out := make(map[string]newAPIPricingItem, len(parsed.Data))
	for _, row := range parsed.Data {
		name := strings.TrimSpace(row.ModelName)
		if name != "" {
			out[name] = row
		}
	}
	return out
}

func enrichUpstreamItemsWithPricing(items []d.UpstreamModelItem, pricingByModel map[string]newAPIPricingItem) {
	for i := range items {
		row, ok := pricingByModel[items[i].ID]
		if !ok {
			continue
		}
		if items[i].Description == "" {
			items[i].Description = strings.TrimSpace(row.Description)
		}
		tags := splitUpstreamTags(row.Tags)
		if len(tags) > 0 {
			items[i].Tags = tags
		}
		if len(row.SupportedEndpointTypes) > 0 {
			protos := mapEndpointTypesToProtocols(row.SupportedEndpointTypes)
			if len(protos) > 0 {
				items[i].SupportedProtocols = mergeUniqueStrings(items[i].SupportedProtocols, protos)
			}
		}
		if items[i].Vendor == "" {
			items[i].Vendor = inferVendor(items[i].OwnedBy, row.Icon, items[i].ID)
		}
		if items[i].ModelType == "" {
			items[i].ModelType = inferModelTypeFromEndpoints(row.SupportedEndpointTypes, tags)
		}
		if items[i].ContextWindow <= 0 {
			items[i].ContextWindow = parseContextWindowFromMeta(tags, items[i].Description)
		}
		caps := inferCapabilitiesFromTags(items[i].ModelType, tags, items[i].Description)
		if len(caps) > 0 {
			items[i].Capabilities = mergeUniqueStrings(items[i].Capabilities, caps)
		}
		if expr := compileSuggestedBillingExpr(row.BillingExpr); expr != "" {
			items[i].SuggestedExprSource = expr
		}
	}
}

func finalizeUpstreamItem(item *d.UpstreamModelItem) {
	if item.Vendor == "" {
		item.Vendor = inferVendor(item.OwnedBy, "", item.ID)
	}
	if item.ModelType == "" {
		if strings.Contains(strings.ToLower(item.OwnedBy), "task plugin") {
			item.ModelType = d.ModelTypeDecision
		}
	}
	if len(item.Capabilities) > 0 && item.ModelType == "" {
		item.ModelType = d.ModelTypeLLM
	}
}

func firstPositiveInt64(vals ...int64) int64 {
	for _, v := range vals {
		if v > 0 {
			return v
		}
	}
	return 0
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func splitUpstreamTags(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	normalized := strings.ReplaceAll(raw, "，", ",")
	parts := strings.Split(normalized, ",")
	seen := make(map[string]bool, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed != "" && !seen[trimmed] {
			seen[trimmed] = true
			out = append(out, trimmed)
		}
	}
	return out
}

func mergeUniqueStrings(base, extra []string) []string {
	if len(extra) == 0 {
		return base
	}
	seen := make(map[string]bool, len(base)+len(extra))
	out := make([]string, 0, len(base)+len(extra))
	for _, s := range base {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	for _, s := range extra {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

func mapEndpointTypesToProtocols(endpoints []string) []string {
	out := make([]string, 0, len(endpoints))
	seen := make(map[string]bool, len(endpoints))
	add := func(p string) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for _, raw := range endpoints {
		switch strings.ToLower(strings.TrimSpace(raw)) {
		case "openai", "image-generation":
			add(d.ProtocolOpenAI)
		case "openai-response", "responses":
			add(d.ProtocolResponses)
		case "anthropic":
			add(d.ProtocolAnthropic)
		case "gemini":
			add(d.ProtocolGemini)
		}
	}
	return out
}

func inferModelTypeFromEndpoints(endpoints, tags []string) string {
	for _, ep := range endpoints {
		if strings.EqualFold(strings.TrimSpace(ep), "image-generation") {
			return d.ModelTypeImage
		}
	}
	for _, tag := range tags {
		lower := strings.ToLower(strings.TrimSpace(tag))
		if strings.Contains(lower, "图像生成") || strings.Contains(lower, "image generation") {
			return d.ModelTypeImage
		}
		if strings.Contains(lower, "向量") || strings.Contains(lower, "embedding") {
			return d.ModelTypeEmbedding
		}
		if strings.Contains(lower, "重排") || strings.Contains(lower, "rerank") {
			return d.ModelTypeRerank
		}
	}
	if len(endpoints) > 0 {
		return d.ModelTypeLLM
	}
	return ""
}

func inferGeminiModelType(methods []string) string {
	if len(methods) == 0 {
		return ""
	}
	hasGenContent := false
	hasEmbed := false
	hasPredict := false
	for _, m := range methods {
		switch strings.TrimSpace(m) {
		case "generateContent", "streamGenerateContent":
			hasGenContent = true
		case "embedContent", "batchEmbedContents":
			hasEmbed = true
		case "predict", "generateImages":
			hasPredict = true
		}
	}
	if hasGenContent {
		return d.ModelTypeLLM
	}
	if hasPredict {
		return d.ModelTypeImage
	}
	if hasEmbed {
		return d.ModelTypeEmbedding
	}
	return ""
}

var ctxTagPattern = regexp.MustCompile(`(?i)\b(\d+(?:\.\d+)?)\s*([mk])\b`)

func parseContextWindowFromMeta(tags []string, description string) int64 {
	for _, tag := range tags {
		if v := matchTokenScale(tag); v > 0 {
			return v
		}
	}
	if description != "" {
		if v := matchTokenScale(description); v > 0 {
			return v
		}
	}
	return 0
}

func matchTokenScale(text string) int64 {
	matches := ctxTagPattern.FindAllStringSubmatch(text, -1)
	for _, m := range matches {
		if len(m) != 3 {
			continue
		}
		num, err := strconv.ParseFloat(m[1], 64)
		if err != nil || num <= 0 {
			continue
		}
		unit := strings.ToUpper(m[2])
		var scaled float64
		switch unit {
		case "M":
			scaled = num * 1_000_000
		case "K":
			scaled = num * 1_000
		}
		res := int64(scaled + 0.5)
		if res >= 2000 && res <= 10_000_000 {
			return res
		}
	}
	return 0
}

func inferCapabilitiesFromTags(modelType string, tags []string, description string) []string {
	if modelType == "" && len(tags) > 0 {
		modelType = d.ModelTypeLLM
	}
	var hasVision, hasTools, hasReasoning, hasStructured bool
	for _, raw := range tags {
		lower := strings.ToLower(strings.TrimSpace(raw))
		if lower == "" {
			continue
		}
		if strings.Contains(lower, "多模态") || strings.Contains(lower, "视觉") || strings.Contains(lower, "vision") || strings.Contains(lower, "图像") {
			hasVision = true
		}
		if strings.Contains(lower, "工具") || strings.Contains(lower, "函数") || strings.Contains(lower, "tool") {
			hasTools = true
		}
		if strings.Contains(lower, "推理") || strings.Contains(lower, "思考") || strings.Contains(lower, "reason") || strings.Contains(lower, "thinking") {
			hasReasoning = true
		}
		if strings.Contains(lower, "结构化") || strings.Contains(lower, "structured") || strings.Contains(lower, "json") {
			hasStructured = true
		}
	}
	if !hasReasoning && strings.Contains(description, "思考") {
		hasReasoning = true
	}

	switch modelType {
	case d.ModelTypeImage:
		if hasVision {
			return []string{"image", "vision"}
		}
		return []string{"image"}
	case d.ModelTypeDecision:
		if hasVision {
			return []string{"decision", "vision"}
		}
		return []string{"decision"}
	case d.ModelTypeEmbedding:
		if hasVision {
			return []string{"embedding", "vision"}
		}
		return []string{"embedding"}
	case d.ModelTypeRerank:
		return []string{"rerank"}
	case d.ModelTypeLLM:
		caps := []string{"text"}
		if hasVision {
			caps = append(caps, "vision")
		}
		if hasTools {
			caps = append(caps, "tools")
		}
		if hasStructured {
			caps = append(caps, "structured")
		}
		if hasReasoning {
			caps = append(caps, "reasoning")
		}
		return caps
	default:
		return nil
	}
}

func inferVendor(ownedBy, icon, modelID string) string {
	for _, raw := range []string{ownedBy, icon} {
		lower := strings.ToLower(strings.TrimSpace(raw))
		switch {
		case strings.Contains(lower, "google") || strings.Contains(lower, "gemini"):
			return "google"
		case strings.Contains(lower, "openai"):
			return "openai"
		case strings.Contains(lower, "anthropic") || strings.Contains(lower, "claude"):
			return "anthropic"
		case strings.Contains(lower, "deepseek"):
			return "deepseek"
		case strings.Contains(lower, "zhipu") || strings.Contains(lower, "glm"):
			return "zhipu"
		case strings.Contains(lower, "xai") || strings.Contains(lower, "grok"):
			return "xai"
		}
	}
	idLower := strings.ToLower(strings.TrimSpace(modelID))
	switch {
	case strings.HasPrefix(idLower, "gemini") || strings.HasPrefix(idLower, "imagen"):
		return "google"
	case strings.HasPrefix(idLower, "gpt") || strings.HasPrefix(idLower, "o1") || strings.HasPrefix(idLower, "o3") || strings.HasPrefix(idLower, "o4") || strings.HasPrefix(idLower, "codex"):
		return "openai"
	case strings.HasPrefix(idLower, "claude"):
		return "anthropic"
	case strings.HasPrefix(idLower, "deepseek"):
		return "deepseek"
	case strings.HasPrefix(idLower, "glm"):
		return "zhipu"
	case strings.HasPrefix(idLower, "grok"):
		return "xai"
	}
	return ""
}

func compileSuggestedBillingExpr(rawExpr string) string {
	trimmed := strings.TrimSpace(rawExpr)
	if trimmed == "" {
		return ""
	}
	candidate := trimmed
	if !strings.HasPrefix(candidate, "v1:") {
		candidate = "v1:" + candidate
	}
	if _, err := billingexpr.Compile(candidate); err != nil {
		return ""
	}
	return candidate
}
