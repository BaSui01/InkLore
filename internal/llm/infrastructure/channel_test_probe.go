package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/uow"
)

// ChannelProbeService executes real backend connectivity and inference/decision
// probes against a stored channel or unsaved channel form configuration.
type ChannelProbeService struct {
	manager *uow.Manager
}

func NewChannelProbeService(manager *uow.Manager) *ChannelProbeService {
	return &ChannelProbeService{manager: manager}
}

func (s *ChannelProbeService) TestChannel(ctx context.Context, tenantID string, input d.ChannelTestInput) (d.ChannelTestResult, error) {
	protocol := normalizeProtocol(input.Protocol)
	baseURL := strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	apiKey := strings.TrimSpace(input.APIKey)
	testModel := strings.TrimSpace(input.TestModel)

	if strings.TrimSpace(input.ChannelID) != "" && s != nil && s.manager != nil {
		db, err := s.manager.DB(ctx)
		if err != nil {
			return d.ChannelTestResult{}, err
		}
		var chRow struct {
			BaseURL       string
			ProviderID    string
			Protocol      string
			UpstreamModel string
		}
		res := db.Raw(`SELECT c.base_url, c.provider_id, COALESCE(NULLIF(c.protocol, ''), pr.protocol) AS protocol, c.upstream_model
			FROM llm_channels c
			JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
			WHERE c.tenant_id=? AND c.id=? AND c.deleted_at IS NULL`, tenantID, input.ChannelID).Scan(&chRow)
		if res.Error != nil {
			return d.ChannelTestResult{}, res.Error
		}
		if res.RowsAffected != 1 {
			return d.ChannelTestResult{}, d.ErrNotFound
		}
		if protocol == "" {
			protocol = normalizeProtocol(chRow.Protocol)
		}
		if baseURL == "" {
			baseURL = strings.TrimRight(strings.TrimSpace(chRow.BaseURL), "/")
		}
		if testModel == "" {
			var boundModel struct {
				UpstreamModel string
				ModelName     string
			}
			_ = db.Raw(`SELECT cm.upstream_model, m.upstream_name AS model_name
				FROM llm_channel_models cm
				JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
				WHERE cm.tenant_id=? AND cm.channel_id=? AND cm.deleted_at IS NULL AND m.deleted_at IS NULL
				ORDER BY cm.enabled DESC, cm.priority ASC LIMIT 1`, tenantID, input.ChannelID).Scan(&boundModel)
			testModel = strings.TrimSpace(boundModel.UpstreamModel)
			if testModel == "" {
				testModel = strings.TrimSpace(boundModel.ModelName)
			}
			if testModel == "" {
				testModel = strings.TrimSpace(chRow.UpstreamModel)
			}
		}
		if apiKey == "" {
			var keyRow struct {
				SecretKind      string
				SecretLocator   string
				SecretVersion   string
				EncryptedSecret string
			}
			kq := db.Raw(`SELECT secret_kind, secret_locator, secret_version, encrypted_secret
				FROM llm_keys
				WHERE tenant_id=? AND channel_id=? AND deleted_at IS NULL
				ORDER BY enabled DESC, weight DESC, created_at DESC LIMIT 1`, tenantID, input.ChannelID).Scan(&keyRow)
			if kq.Error == nil && kq.RowsAffected == 1 {
				if keyRow.SecretKind == "secret_store" && strings.TrimSpace(keyRow.EncryptedSecret) != "" {
					if dec, decErr := DecryptKeySecret(keyRow.EncryptedSecret); decErr == nil {
						apiKey = string(dec)
						clear(dec)
					}
				} else if keyRow.SecretKind == "env" {
					if dec, decErr := resolveDeploymentSecret(SecretBinding{
						ProviderID: chRow.ProviderID,
						Ref: d.SecretRef{
							Kind:    keyRow.SecretKind,
							Locator: keyRow.SecretLocator,
							Version: keyRow.SecretVersion,
						},
					}); decErr == nil {
						apiKey = string(dec)
						clear(dec)
					}
				}
			}
		}
	}

	if protocol == "" {
		protocol = protocolOpenAI
	}
	if baseURL == "" {
		baseURL = defaultBaseURLForProtocol(protocol)
	}
	if testModel == "" {
		testModel = defaultProbeModelForProtocol(protocol)
	}

	endpoint, method, headers, body := buildProbeRequest(protocol, baseURL, apiKey, testModel)
	parsedURL, err := url.Parse(endpoint)
	if err != nil || parsedURL.Host == "" {
		return d.ChannelTestResult{
			OK:       false,
			Endpoint: endpoint,
			Model:    testModel,
			Protocol: protocol,
			Message:  "invalid endpoint URL",
		}, nil
	}

	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var client *http.Client
	if isLocalOrPrivateHost(parsedURL.Host) && parsedURL.Scheme == "http" {
		client = &http.Client{
			Timeout:       15 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
		}
	} else {
		policy := httpguard.Policy{
			Timeout:          15 * time.Second,
			MaxResponseBytes: 1 << 20,
			DisableProxy:     true,
		}
		if _, valErr := httpguard.ValidateURL(reqCtx, endpoint, policy); valErr != nil {
			return d.ChannelTestResult{
				OK:       false,
				Endpoint: endpoint,
				Model:    testModel,
				Protocol: protocol,
				Message:  "endpoint blocked by SSRF/HTTPS guard",
			}, nil
		}
		client = httpguard.NewClient(policy)
		client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	}

	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	httpReq, err := http.NewRequestWithContext(reqCtx, method, endpoint, bodyReader)
	if err != nil {
		return d.ChannelTestResult{
			OK:       false,
			Endpoint: endpoint,
			Model:    testModel,
			Protocol: protocol,
			Message:  "failed to construct probe request",
		}, nil
	}
	httpReq.Header.Set("Accept", "application/json")
	httpReq.Header.Set("User-Agent", "InkLore-ChannelProbe/1.0")
	for k, v := range headers {
		httpReq.Header.Set(k, v)
	}

	started := time.Now()
	resp, err := client.Do(httpReq)
	latency := time.Since(started).Milliseconds()
	if err != nil {
		return d.ChannelTestResult{
			OK:        false,
			LatencyMS: latency,
			Endpoint:  endpoint,
			Model:     testModel,
			Protocol:  protocol,
			Message:   "upstream connection failed",
		}, nil
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return d.ChannelTestResult{
			OK:         true,
			StatusCode: resp.StatusCode,
			LatencyMS:  latency,
			Endpoint:   endpoint,
			Model:      testModel,
			Protocol:   protocol,
			Message:    fmt.Sprintf("HTTP %d OK (%d ms)", resp.StatusCode, latency),
		}, nil
	}

	errMsg := extractProbeErrorMessage(rawResp, resp.StatusCode)
	return d.ChannelTestResult{
		OK:         false,
		StatusCode: resp.StatusCode,
		LatencyMS:  latency,
		Endpoint:   endpoint,
		Model:      testModel,
		Protocol:   protocol,
		Message:    errMsg,
	}, nil
}

func defaultProbeModelForProtocol(protocol string) string {
	switch protocol {
	case protocolAnthropic:
		return "claude-sonnet-5-5"
	case protocolGemini, protocolGeminiInteractions:
		return "gemini-4-hydrogen"
	case protocolOpenAIDecisions:
		return "gpt-6-luna"
	case protocolGeminiDecisions:
		return "gemini-decision-1"
	case protocolTypeSafe:
		return "jev"
	case protocolOpenAIImage:
		return "gpt-image-1.5"
	default:
		return "gpt-5.5"
	}
}

func buildProbeRequest(protocol, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte) {
	headers = map[string]string{"Content-Type": "application/json"}
	base := strings.TrimRight(baseURL, "/")

	switch protocol {
	case protocolOpenAIImage:
		endpoint = openAIModelsURL(base)
		method = http.MethodGet
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		return endpoint, method, headers, nil

	case protocolResponses:
		if strings.HasSuffix(base, "/responses") {
			endpoint = base
		} else if strings.HasSuffix(base, "/v1") {
			endpoint = base + "/responses"
		} else {
			endpoint = base + "/v1/responses"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model":             model,
			"input":             "ping",
			"max_output_tokens": 16,
		})
		return endpoint, method, headers, body

	case protocolAnthropic:
		if strings.HasSuffix(base, "/messages") {
			endpoint = base
		} else if strings.HasSuffix(base, "/v1") {
			endpoint = base + "/messages"
		} else {
			endpoint = base + "/v1/messages"
		}
		method = http.MethodPost
		headers["anthropic-version"] = "2023-06-01"
		if apiKey != "" {
			headers["x-api-key"] = apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model":      model,
			"max_tokens": 1,
			"messages":   []map[string]string{{"role": "user", "content": "ping"}},
		})
		return endpoint, method, headers, body

	case protocolGemini:
		endpoint = geminiImageEndpoint(base, model, ":generateContent")
		method = http.MethodPost
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"contents": []map[string]any{
				{"role": "user", "parts": []map[string]string{{"text": "ping"}}},
			},
			"generationConfig": map[string]any{"maxOutputTokens": 4},
		})
		return endpoint, method, headers, body

	case protocolGeminiInteractions:
		if strings.HasSuffix(base, "/interactions") {
			endpoint = base
		} else if strings.HasSuffix(base, "/v1beta") || strings.HasSuffix(base, "/v1") {
			endpoint = base + "/interactions"
		} else {
			endpoint = base + "/v1beta/interactions"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model":  model,
			"input":  "ping",
			"stream": false,
		})
		return endpoint, method, headers, body

	case protocolOpenAIDecisions:
		switch {
		case strings.HasSuffix(base, "/decisions"):
			endpoint = base
		case strings.HasSuffix(base, "/v1"):
			endpoint = base + "/decisions"
		default:
			endpoint = base + "/v1/decisions"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model": model,
			"input": "ping",
			"questions": []map[string]any{
				{"type": "predicate", "name": "ok", "instructions": "Is this text non-empty?"},
			},
		})
		return endpoint, method, headers, body

	case protocolGeminiDecisions:
		switch {
		case strings.HasSuffix(base, "/decisions"):
			endpoint = base
		case strings.HasSuffix(base, "/v1beta") || strings.HasSuffix(base, "/v1"):
			endpoint = base + "/decisions"
		default:
			endpoint = base + "/v1beta/decisions"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model": model,
			"input": "ping",
			"questions": map[string]any{
				"ok": map[string]any{"type": "noul", "instructions": "Is this text non-empty?"},
			},
		})
		return endpoint, method, headers, body

	case protocolTypeSafe:
		switch {
		case strings.HasSuffix(base, "/systemone"):
			endpoint = base
		case strings.HasSuffix(base, "/v1"):
			endpoint = base + "/systemone"
		default:
			endpoint = base + "/v1/systemone"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model": model,
			"state": "ping",
			"questions": map[string]any{
				"ok": map[string]any{"type": "noul", "instructions": "Is this text non-empty?"},
			},
		})
		return endpoint, method, headers, body

	default:
		if strings.HasSuffix(base, "/chat/completions") {
			endpoint = base
		} else if strings.HasSuffix(base, "/v1") {
			endpoint = base + "/chat/completions"
		} else {
			endpoint = base + "/v1/chat/completions"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, _ = json.Marshal(map[string]any{
			"model":      model,
			"messages":   []map[string]string{{"role": "user", "content": "ping"}},
			"max_tokens": 1,
		})
		return endpoint, method, headers, body
	}
}

func openAIModelsURL(base string) string {
	b := strings.TrimRight(base, "/")
	if strings.HasSuffix(b, "/models") {
		return b
	}
	if strings.HasSuffix(b, "/v1") || strings.Contains(b, "/v1/") {
		return b + "/models"
	}
	return b + "/v1/models"
}

func extractProbeErrorMessage(raw []byte, status int) string {
	var parsed struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(raw, &parsed) == nil {
		if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
			return fmt.Sprintf("HTTP %d: %s", status, strings.TrimSpace(parsed.Error.Message))
		}
		if strings.TrimSpace(parsed.Message) != "" {
			return fmt.Sprintf("HTTP %d: %s", status, strings.TrimSpace(parsed.Message))
		}
	}
	return fmt.Sprintf("HTTP %d %s", status, http.StatusText(status))
}
