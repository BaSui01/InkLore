package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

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

// FetchUpstreamModels 向上游供应商/端点请求获取可用模型标识列表，严格基于上游响应，无静态假数据或隐式回退。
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

	switch protocol {
	case protocolAnthropic:
		return fetchAnthropicModels(reqCtx, client, baseURL, apiKey)
	case protocolGemini, protocolGeminiInteractions:
		return fetchGeminiModels(reqCtx, client, baseURL, apiKey)
	case protocolOpenAI, protocolResponses:
		return fetchOpenAIModels(reqCtx, client, baseURL, apiKey)
	default:
		return nil, fmt.Errorf("%w: unsupported protocol %q", d.ErrInvalid, q.Protocol)
	}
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
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			Name string `json:"name"`
			ID   string `json:"id"`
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
			items = append(items, d.UpstreamModelItem{ID: id, Name: id})
		}
	}
	for _, item := range parsed.Models {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			id = strings.TrimSpace(item.Name)
		}
		if id != "" && !seen[id] {
			seen[id] = true
			items = append(items, d.UpstreamModelItem{ID: id, Name: id})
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
			ID          string `json:"id"`
			DisplayName string `json:"display_name"`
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
			name := item.DisplayName
			if name == "" {
				name = id
			}
			items = append(items, d.UpstreamModelItem{ID: id, Name: name})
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
			Name        string `json:"name"`
			DisplayName string `json:"displayName"`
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
			name := item.DisplayName
			if name == "" {
				name = cleanID
			}
			items = append(items, d.UpstreamModelItem{ID: cleanID, Name: name})
		}
	}
	if len(items) == 0 {
		return nil, errors.New("gemini returned empty model list")
	}
	return items, nil
}
