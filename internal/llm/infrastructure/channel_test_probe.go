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
	platformerr "InkLore/internal/platform/errors"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/uow"
)

// ChannelProbeService executes real backend connectivity and capability-specific
// probes against a stored channel or unsaved channel form configuration.
type ChannelProbeService struct {
	manager *uow.Manager
}

func NewChannelProbeService(manager *uow.Manager) *ChannelProbeService {
	return &ChannelProbeService{manager: manager}
}

func probeValidationError(base error, msg string) error {
	appErr := platformerr.Contract(http.StatusUnprocessableEntity, base.Error(), nil)
	appErr.Err = fmt.Errorf("%w: %s", base, msg)
	return appErr
}

func providerProtocolForChannelProtocol(protocol string) string {
	switch normalizeProtocol(protocol) {
	case protocolOpenAI, protocolResponses:
		return d.ProtocolOpenAI
	case protocolGemini, protocolGeminiInteractions:
		return d.ProtocolGemini
	case protocolAnthropic:
		return d.ProtocolAnthropic
	case protocolTypeSafe:
		return d.ProtocolTypeSafe
	default:
		return ""
	}
}

func (s *ChannelProbeService) TestChannel(ctx context.Context, tenantID string, input d.ChannelTestInput) (d.ChannelTestResult, error) {
	rawProtocol := strings.TrimSpace(input.Protocol)
	protocol := normalizeProtocol(rawProtocol)
	if rawProtocol != "" && protocol == "" {
		return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, fmt.Sprintf("unsupported protocol %q", input.Protocol))
	}

	baseURL := strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	apiKey := strings.TrimSpace(input.APIKey)
	testModel := strings.TrimSpace(input.TestModel)
	channelID := strings.TrimSpace(input.ChannelID)

	var modelType string
	var metadata map[string]any

	if s != nil && s.manager != nil {
		db, err := s.manager.DB(ctx)
		if err != nil {
			return d.ChannelTestResult{}, err
		}

		if channelID != "" {
			var chRow struct {
				BaseURL       string
				ProviderID    string
				Protocol      string
				UpstreamModel string
			}
			res := db.Raw(`SELECT c.base_url, c.provider_id, COALESCE(NULLIF(c.protocol, ''), pr.protocol) AS protocol, c.upstream_model
				FROM llm_channels c
				JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
				WHERE c.tenant_id=? AND c.id=? AND c.deleted_at IS NULL AND pr.deleted_at IS NULL`, tenantID, channelID).Scan(&chRow)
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

			type boundModelRow struct {
				ModelID       string
				Protocol      string
				UpstreamModel string
				ModelName     string
				ModelType     string
				MetadataJSON  string
			}
			var bound boundModelRow
			if testModel != "" {
				q := db.Raw(`SELECT cm.model_id::text AS model_id,
						COALESCE(NULLIF(cm.protocol, ''), c.protocol) AS protocol,
						cm.upstream_model, m.upstream_name AS model_name, m.model_type,
						COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json
					FROM llm_channel_models cm
					JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
					JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
					WHERE cm.tenant_id=? AND cm.channel_id=? AND cm.deleted_at IS NULL AND m.deleted_at IS NULL
					  AND (btrim(cm.upstream_model)=? OR btrim(m.upstream_name)=? OR m.id::text=?)
					ORDER BY (?='' OR COALESCE(NULLIF(cm.protocol, ''), c.protocol)=?) DESC, cm.enabled DESC, cm.priority ASC LIMIT 1`,
					tenantID, channelID, testModel, testModel, testModel, protocol, protocol).Scan(&bound)
				if q.Error != nil {
					return d.ChannelTestResult{}, q.Error
				}
				if q.RowsAffected != 1 {
					q2 := db.Raw(`SELECT m.id::text AS model_id, '' AS protocol, '' AS upstream_model, m.upstream_name AS model_name, m.model_type,
							COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json
						FROM llm_models m
						WHERE m.tenant_id=? AND m.provider_id=?
						  AND (btrim(m.upstream_name)=? OR m.id::text=?)
						  AND m.deleted_at IS NULL
						ORDER BY m.enabled DESC, m.updated_at DESC LIMIT 1`,
						tenantID, chRow.ProviderID, testModel, testModel).Scan(&bound)
					if q2.Error != nil {
						return d.ChannelTestResult{}, q2.Error
					}
				}
			} else {
				q := db.Raw(`SELECT cm.model_id::text AS model_id,
						COALESCE(NULLIF(cm.protocol, ''), c.protocol) AS protocol,
						cm.upstream_model, m.upstream_name AS model_name, m.model_type,
						COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json
					FROM llm_channel_models cm
					JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
					JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
					WHERE cm.tenant_id=? AND cm.channel_id=? AND cm.deleted_at IS NULL AND m.deleted_at IS NULL
					ORDER BY (?='' OR COALESCE(NULLIF(cm.protocol, ''), c.protocol)=?) DESC, cm.enabled DESC, cm.priority ASC LIMIT 1`,
					tenantID, channelID, protocol, protocol).Scan(&bound)
				if q.Error != nil {
					return d.ChannelTestResult{}, q.Error
				}
				if q.RowsAffected == 1 {
					testModel = strings.TrimSpace(bound.UpstreamModel)
					if testModel == "" {
						testModel = strings.TrimSpace(bound.ModelName)
					}
				} else if strings.TrimSpace(chRow.UpstreamModel) != "" {
					testModel = strings.TrimSpace(chRow.UpstreamModel)
					q2 := db.Raw(`SELECT m.id::text AS model_id, '' AS protocol, '' AS upstream_model, m.upstream_name AS model_name, m.model_type,
							COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json
						FROM llm_models m
						WHERE m.tenant_id=? AND m.provider_id=? AND btrim(m.upstream_name)=? AND m.deleted_at IS NULL
						ORDER BY m.enabled DESC, m.updated_at DESC LIMIT 1`,
						tenantID, chRow.ProviderID, testModel).Scan(&bound)
					if q2.Error != nil {
						return d.ChannelTestResult{}, q2.Error
					}
				}
			}

			if protocol == "" && bound.Protocol != "" {
				protocol = normalizeProtocol(bound.Protocol)
			}

			modelType = strings.TrimSpace(bound.ModelType)
			if bound.MetadataJSON != "" {
				parsedMeta, metaErr := parseMetadataJSON(bound.MetadataJSON)
				if metaErr != nil {
					return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "invalid bound model metadata")
				}
				metadata = parsedMeta
			}

			if apiKey == "" {
				var keyRow struct {
					SecretKind      string
					SecretLocator   string
					SecretVersion   string
					EncryptedSecret string
				}
				targetModelID := strings.TrimSpace(bound.ModelID)
				kq := db.Raw(`SELECT k.secret_kind, k.secret_locator, k.secret_version, k.encrypted_secret
					FROM llm_keys k
					JOIN llm_channels c ON c.tenant_id=k.tenant_id AND c.id=k.channel_id
					WHERE k.tenant_id=? AND k.channel_id=? AND k.deleted_at IS NULL
					  AND COALESCE(NULLIF(k.protocol, ''), c.protocol) = ?
					  AND (
						NOT EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id)
						OR (? <> '' AND EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=?::uuid))
					  )
					ORDER BY
					  (? <> '' AND EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=?::uuid)) DESC,
					  k.enabled DESC, k.weight DESC, k.created_at DESC
					LIMIT 1`, tenantID, channelID, protocol, targetModelID, targetModelID, targetModelID, targetModelID).Scan(&keyRow)
				if kq.Error != nil {
					return d.ChannelTestResult{}, kq.Error
				}
				if kq.RowsAffected == 1 {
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
				} else {
					var totalKeys int64
					if err := db.Raw("SELECT count(*) FROM llm_keys WHERE tenant_id=? AND channel_id=? AND deleted_at IS NULL AND enabled=true", tenantID, channelID).Row().Scan(&totalKeys); err == nil && totalKeys > 0 {
						return d.ChannelTestResult{
							OK:       false,
							Endpoint: baseURL,
							Model:    testModel,
							Protocol: protocol,
							Message:  fmt.Sprintf("no enabled API key matched protocol %q and model %q", protocol, testModel),
						}, nil
					}
				}
			}
		} else if testModel != "" && protocol != "" {
			var modelRow struct {
				ModelType    string
				MetadataJSON string
			}
			provProto := providerProtocolForChannelProtocol(protocol)
			q := db.Raw(`SELECT m.model_type, COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json
				FROM llm_models m
				JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
				WHERE m.tenant_id=? AND pr.protocol=?
				  AND (btrim(m.upstream_name)=? OR m.id::text=?)
				  AND m.deleted_at IS NULL AND pr.deleted_at IS NULL
				ORDER BY m.enabled DESC, m.updated_at DESC LIMIT 1`,
				tenantID, provProto, testModel, testModel).Scan(&modelRow)
			if q.Error != nil {
				return d.ChannelTestResult{}, q.Error
			}
			if q.RowsAffected == 1 {
				modelType = strings.TrimSpace(modelRow.ModelType)
				if modelRow.MetadataJSON != "" {
					parsedMeta, metaErr := parseMetadataJSON(modelRow.MetadataJSON)
					if metaErr != nil {
						return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "invalid model metadata")
					}
					metadata = parsedMeta
				}
			}
		}
	}

	if protocol == "" {
		return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "protocol is required")
	}
	if baseURL == "" {
		return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "base_url is required")
	}
	if testModel == "" {
		return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "test_model is required")
	}
	if !d.IsValidModelType(modelType) {
		return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "bound model model_type is missing or unknown")
	}
	if !d.ValidateProviderModelType(providerProtocolForChannelProtocol(protocol), modelType) {
		return d.ChannelTestResult{}, probeValidationError(d.ErrCapability, fmt.Sprintf("protocol %q does not support model_type %q", protocol, modelType))
	}

	endpoint, method, headers, body, err := buildProbeRequest(protocol, modelType, metadata, baseURL, apiKey, testModel)
	if err != nil {
		return d.ChannelTestResult{}, err
	}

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
			AllowFakeIP:      isDevFakeIPAllowed(),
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

func buildProbeRequest(protocol, modelType string, metadata map[string]any, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte, err error) {
	switch modelType {
	case d.ModelTypeLLM:
		return buildLLMProbeRequest(protocol, metadata, baseURL, apiKey, model)
	case d.ModelTypeEmbedding:
		return buildEmbeddingProbeRequest(protocol, baseURL, apiKey, model)
	case d.ModelTypeDecision:
		return buildDecisionProbeRequest(protocol, baseURL, apiKey, model)
	case d.ModelTypeRerank:
		return buildRerankProbeRequest(protocol, metadata, baseURL, apiKey, model)
	case d.ModelTypeImage:
		return buildImageProbeRequest(protocol, metadata, baseURL, apiKey, model)
	default:
		return "", "", nil, nil, probeValidationError(d.ErrInvalid, fmt.Sprintf("unsupported model_type %q", modelType))
	}
}

func buildLLMProbeRequest(protocol string, metadata map[string]any, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte, err error) {
	headers = map[string]string{"Content-Type": "application/json"}
	base := strings.TrimRight(baseURL, "/")

	switch protocol {
	case protocolOpenAI:
		switch {
		case strings.HasSuffix(base, "/chat/completions"):
			endpoint = base
		case strings.HasSuffix(base, "/v1"):
			endpoint = base + "/chat/completions"
		default:
			endpoint = base + "/v1/chat/completions"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		payload := map[string]any{
			"model":    model,
			"messages": []map[string]string{{"role": "user", "content": "ping"}},
		}
		maxTok, maxCompTok := chatTokenLimits(upstreamTarget{protocol: protocolOpenAI, metadata: metadata}, model, 16)
		if maxCompTok > 0 {
			payload["max_completion_tokens"] = maxCompTok
		} else {
			payload["max_tokens"] = maxTok
		}
		body, err = json.Marshal(payload)
		return endpoint, method, headers, body, err

	case protocolResponses:
		switch {
		case strings.HasSuffix(base, "/responses"):
			endpoint = base
		case strings.HasSuffix(base, "/v1"):
			endpoint = base + "/responses"
		default:
			endpoint = base + "/v1/responses"
		}
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, err = json.Marshal(map[string]any{
			"model":             model,
			"input":             "ping",
			"max_output_tokens": 16,
		})
		return endpoint, method, headers, body, err

	case protocolAnthropic:
		switch {
		case strings.HasSuffix(base, "/messages"):
			endpoint = base
		case strings.HasSuffix(base, "/v1"):
			endpoint = base + "/messages"
		default:
			endpoint = base + "/v1/messages"
		}
		method = http.MethodPost
		headers["anthropic-version"] = "2023-06-01"
		if apiKey != "" {
			headers["x-api-key"] = apiKey
		}
		body, err = json.Marshal(map[string]any{
			"model":      model,
			"max_tokens": 16,
			"messages":   []map[string]string{{"role": "user", "content": "ping"}},
		})
		return endpoint, method, headers, body, err

	case protocolGemini:
		trimmed := strings.TrimRight(strings.TrimSuffix(base, "/interactions"), "/")
		prefix := geminiAPIPrefix(trimmed, metadata)
		endpoint = fmt.Sprintf("%s%s/models/%s:generateContent", trimmed, prefix, url.PathEscape(strings.TrimPrefix(model, "models/")))
		method = http.MethodPost
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
		}
		body, err = json.Marshal(map[string]any{
			"contents": []map[string]any{
				{"role": "user", "parts": []map[string]string{{"text": "ping"}}},
			},
			"generationConfig": map[string]any{"maxOutputTokens": 16},
		})
		return endpoint, method, headers, body, err

	case protocolGeminiInteractions:
		endpoint = base + geminiInteractionsPath(base, metadata, false)
		method = http.MethodPost
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
		}
		stateless := false
		body, err = json.Marshal(geminiInteractionsRequest{
			Model: model,
			Input: []geminiInteractionsInputItem{{
				Type: "text",
				Role: "user",
				Text: "ping",
			}},
			Store:  &stateless,
			Stream: false,
			GenerationConfig: &geminiInteractionsGenConfig{
				MaxOutputTokens: 16,
			},
		})
		return endpoint, method, headers, body, err

	default:
		return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("llm does not support protocol %q", protocol))
	}
}

func buildEmbeddingProbeRequest(protocol, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte, err error) {
	headers = map[string]string{"Content-Type": "application/json"}
	base := strings.TrimRight(baseURL, "/")

	switch protocol {
	case protocolOpenAI:
		endpoint = openAIEmbeddingsEndpoint(base)
		method = http.MethodPost
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		body, err = json.Marshal(openAIEmbeddingRequest{
			Model: model,
			Input: []string{"ping"},
		})
		return endpoint, method, headers, body, err

	case protocolGemini:
		endpoint = geminiEmbeddingsEndpoint(base, model, ":embedContent")
		method = http.MethodPost
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
		}
		body, err = json.Marshal(geminiEmbedContentRequest{
			Content: geminiEmbeddingContent{
				Parts: []geminiEmbeddingPart{{Text: "ping"}},
			},
		})
		return endpoint, method, headers, body, err

	default:
		return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("embedding does not support protocol %q", protocol))
	}
}

func buildDecisionProbeRequest(protocol, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte, err error) {
	headers = map[string]string{"Content-Type": "application/json"}
	base := strings.TrimRight(baseURL, "/")

	switch protocol {
	case protocolOpenAI:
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
		body, err = json.Marshal(openAIDecisionRequest{
			Model: model,
			Input: "ping",
			Questions: []openAIDecisionQuestion{
				{Type: "predicate", Name: "ok", Instructions: "Is this text non-empty?"},
			},
		})
		return endpoint, method, headers, body, err

	case protocolGemini:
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
		}
		body, err = json.Marshal(geminiDecisionRequest{
			Model: model,
			Input: "ping",
			Questions: map[string]any{
				"ok": map[string]any{"type": "noul", "instructions": "Is this text non-empty?"},
			},
		})
		return endpoint, method, headers, body, err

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
		body, err = json.Marshal(typeSafeDecisionRequest{
			Model: model,
			State: "ping",
			Questions: map[string]any{
				"ok": map[string]any{"type": "noul", "instructions": "Is this text non-empty?"},
			},
		})
		return endpoint, method, headers, body, err

	default:
		return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("decision does not support protocol %q", protocol))
	}
}

func buildRerankProbeRequest(protocol string, metadata map[string]any, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte, err error) {
	if protocol != protocolOpenAI {
		return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("rerank requires openai protocol, got %q", protocol))
	}
	headers = map[string]string{"Content-Type": "application/json"}
	if apiKey != "" {
		headers["Authorization"] = "Bearer " + apiKey
	}
	base := strings.TrimRight(baseURL, "/")
	wireFormat := strings.ToLower(strings.TrimSpace(metadataString(metadata, "rerank_wire_format")))

	switch wireFormat {
	case rerankWireCohereV2:
		endpoint = cohereV2RerankEndpoint(base)
		body, err = json.Marshal(cohereV2RerankRequest{
			Model:     model,
			Query:     "ping",
			Documents: []string{"ping"},
			TopN:      1,
		})
		return endpoint, http.MethodPost, headers, body, err

	case rerankWireVoyageV1:
		endpoint = openAIRerankEndpoint(base)
		body, err = json.Marshal(voyageV1RerankRequest{
			Model:     model,
			Query:     "ping",
			Documents: []string{"ping"},
			TopK:      1,
		})
		return endpoint, http.MethodPost, headers, body, err

	case rerankWireOpenAIV1:
		endpoint = openAIRerankEndpoint(base)
		body, err = json.Marshal(openAIV1RerankRequest{
			Model:     model,
			Query:     "ping",
			Documents: []string{"ping"},
			TopN:      1,
		})
		return endpoint, http.MethodPost, headers, body, err

	default:
		return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("rerank model requires valid metadata.rerank_wire_format, got %q", wireFormat))
	}
}

func buildImageProbeRequest(protocol string, metadata map[string]any, baseURL, apiKey, model string) (endpoint, method string, headers map[string]string, body []byte, err error) {
	headers = map[string]string{"Content-Type": "application/json"}
	base := strings.TrimRight(baseURL, "/")
	mode := strings.ToLower(strings.TrimSpace(metadataString(metadata, "image_api_mode")))

	switch protocol {
	case protocolOpenAI:
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		switch mode {
		case "", "openai_images":
			endpoint = openAIImageEndpoint(base, "/images/generations")
			body, err = json.Marshal(openAIImageGenerateRequest{
				Model:  model,
				Prompt: "ping",
				N:      1,
			})
			return endpoint, http.MethodPost, headers, body, err
		case "responses_tool":
			endpoint = openAIImageEndpoint(base, "/responses")
			body, err = json.Marshal(map[string]any{
				"model":       model,
				"input":       "ping",
				"tools":       []map[string]any{{"type": "image_generation"}},
				"tool_choice": map[string]any{"type": "image_generation"},
			})
			return endpoint, http.MethodPost, headers, body, err
		default:
			return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("unsupported image_api_mode %q for protocol %q", mode, protocol))
		}

	case protocolResponses:
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		switch mode {
		case "", "responses_tool":
			endpoint = openAIImageEndpoint(base, "/responses")
			body, err = json.Marshal(map[string]any{
				"model":       model,
				"input":       "ping",
				"tools":       []map[string]any{{"type": "image_generation"}},
				"tool_choice": map[string]any{"type": "image_generation"},
			})
			return endpoint, http.MethodPost, headers, body, err
		default:
			return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("unsupported image_api_mode %q for protocol %q", mode, protocol))
		}

	case protocolGemini, protocolGeminiInteractions:
		if apiKey != "" {
			headers["x-goog-api-key"] = apiKey
		}
		switch mode {
		case "", "gemini_content":
			endpoint = geminiImageEndpoint(base, model, ":generateContent")
			body, err = json.Marshal(map[string]any{
				"contents": []map[string]any{
					{"role": "user", "parts": []map[string]string{{"text": "ping"}}},
				},
				"generationConfig": map[string]any{
					"responseModalities": []string{"IMAGE"},
				},
			})
			return endpoint, http.MethodPost, headers, body, err
		case "gemini_predict":
			endpoint = geminiImageEndpoint(base, model, ":predict")
			body, err = json.Marshal(map[string]any{
				"instances":  []map[string]any{{"prompt": "ping"}},
				"parameters": map[string]any{"sampleCount": 1},
			})
			return endpoint, http.MethodPost, headers, body, err
		default:
			return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("unsupported image_api_mode %q for protocol %q", mode, protocol))
		}

	default:
		return "", "", nil, nil, probeValidationError(d.ErrCapability, fmt.Sprintf("image does not support protocol %q", protocol))
	}
}

func extractProbeErrorMessage(raw []byte, status int) string {
	msg := logger.SanitizeTransportErrorMessage(extractUpstreamErrorBodyMessage(raw, status))
	if msg == "" {
		msg = http.StatusText(status)
	}
	return fmt.Sprintf("HTTP %d: %s", status, msg)
}
