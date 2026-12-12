package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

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
	var keyTitle string
	var keySource string
	if apiKey != "" {
		keySource = "input_key"
	}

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
			chBaseURL := strings.TrimRight(strings.TrimSpace(chRow.BaseURL), "/")
			baseURLOverridden := baseURL != "" && chBaseURL != "" &&
				!strings.EqualFold(d.NormalizeBreakerBaseURL(baseURL), d.NormalizeBreakerBaseURL(chBaseURL))
			if baseURL == "" {
				baseURL = chBaseURL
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
						WHERE m.tenant_id=?
						  AND (btrim(m.upstream_name)=? OR m.id::text=?)
						  AND m.deleted_at IS NULL
						ORDER BY (m.provider_id=?) DESC, m.enabled DESC, m.updated_at DESC LIMIT 1`,
						tenantID, testModel, testModel, chRow.ProviderID).Scan(&bound)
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
						WHERE m.tenant_id=? AND btrim(m.upstream_name)=? AND m.deleted_at IS NULL
						ORDER BY (m.provider_id=?) DESC, m.enabled DESC, m.updated_at DESC LIMIT 1`,
						tenantID, testModel, chRow.ProviderID).Scan(&bound)
					if q2.Error != nil {
						return d.ChannelTestResult{}, q2.Error
					}
				}
			}

			if protocol == "" && bound.Protocol != "" {
				protocol = normalizeProtocol(bound.Protocol)
			}
			if protocol == "" {
				protocol = normalizeProtocol(chRow.Protocol)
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
				if baseURLOverridden {
					return d.ChannelTestResult{}, probeValidationError(d.ErrInvalid, "stored channel API key cannot be used when overriding base_url; provide an explicit api_key")
				}
				var keyRow struct {
					Title           string
					SecretKind      string
					SecretLocator   string
					SecretVersion   string
					EncryptedSecret string
				}
				targetModelID := strings.TrimSpace(bound.ModelID)
				kq := db.Raw(`SELECT COALESCE(k.title, '') AS title, k.secret_kind, k.secret_locator, k.secret_version, k.encrypted_secret
					FROM llm_keys k
					WHERE k.tenant_id=? AND k.channel_id=? AND k.deleted_at IS NULL
					  AND k.enabled=true AND k.health<>'invalid' AND k.fingerprint IS NOT NULL
					  AND EXISTS (
						SELECT 1 FROM llm_key_protocols kp
						WHERE kp.tenant_id=k.tenant_id AND kp.key_id=k.id AND kp.protocol = ?
					  )
					  AND (
						NOT EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id)
						OR (? <> '' AND EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=NULLIF(?, '')::uuid))
					  )
					ORDER BY
					  (? <> '' AND EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=NULLIF(?, '')::uuid)) DESC,
					  k.enabled DESC, k.weight DESC, k.created_at DESC
					LIMIT 1`, tenantID, channelID, protocol, targetModelID, targetModelID, targetModelID, targetModelID).Scan(&keyRow)
				if kq.Error != nil {
					return d.ChannelTestResult{}, kq.Error
				}
				if kq.RowsAffected == 1 {
					keyTitle = strings.TrimSpace(keyRow.Title)
					if keyRow.SecretKind == "secret_store" {
						keySource = "stored_key"
						if strings.TrimSpace(keyRow.EncryptedSecret) == "" {
							ep, meth := resolveProbeTargetPreview(protocol, modelType, metadata, baseURL, testModel)
							return d.ChannelTestResult{
								OK:             false,
								Endpoint:       ep,
								Method:         meth,
								Model:          testModel,
								ModelType:      modelType,
								Protocol:       protocol,
								KeyTitle:       keyTitle,
								KeySource:      keySource,
								Message:        "matched API key secret is empty",
								DiagnosticHint: "已匹配的数据库密钥密文为空，请在「安全凭据与 API Key」中重新保存该密钥",
							}, nil
						}
						dec, decErr := DecryptKeySecret(keyRow.EncryptedSecret)
						if decErr != nil {
							ep, meth := resolveProbeTargetPreview(protocol, modelType, metadata, baseURL, testModel)
							return d.ChannelTestResult{
								OK:             false,
								Endpoint:       ep,
								Method:         meth,
								Model:          testModel,
								ModelType:      modelType,
								Protocol:       protocol,
								KeyTitle:       keyTitle,
								KeySource:      keySource,
								Message:        "matched API key could not be decrypted",
								DiagnosticHint: "已匹配密钥解密失败，请在「安全凭据与 API Key」中重新保存该密钥或检查主密钥配置",
							}, nil
						}
						apiKey = string(dec)
						clear(dec)
					} else if keyRow.SecretKind == "env" {
						keySource = "env_secret"
						dec, decErr := resolveDeploymentSecret(SecretBinding{
							ProviderID: chRow.ProviderID,
							Ref: d.SecretRef{
								Kind:    keyRow.SecretKind,
								Locator: keyRow.SecretLocator,
								Version: keyRow.SecretVersion,
							},
						})
						if decErr != nil {
							ep, meth := resolveProbeTargetPreview(protocol, modelType, metadata, baseURL, testModel)
							return d.ChannelTestResult{
								OK:             false,
								Endpoint:       ep,
								Method:         meth,
								Model:          testModel,
								ModelType:      modelType,
								Protocol:       protocol,
								KeyTitle:       keyTitle,
								KeySource:      keySource,
								Message:        "matched environment secret could not be resolved",
								DiagnosticHint: "环境变量引用的凭据未注入或版本不匹配，请在「安全凭据与 API Key」中检查凭据配置",
							}, nil
						}
						apiKey = string(dec)
						clear(dec)
					}
				} else {
					keySource = "none"
					var availProtos []string
					if err := db.Raw(`SELECT DISTINCT kp.protocol
						FROM llm_keys k
						JOIN llm_key_protocols kp ON kp.tenant_id=k.tenant_id AND kp.key_id=k.id
						WHERE k.tenant_id=? AND k.channel_id=? AND k.deleted_at IS NULL AND k.enabled=true
						ORDER BY 1`, tenantID, channelID).Scan(&availProtos).Error; err == nil && len(availProtos) > 0 {
						ep, meth := resolveProbeTargetPreview(protocol, modelType, metadata, baseURL, testModel)
						return d.ChannelTestResult{
							OK:             false,
							Endpoint:       ep,
							Method:         meth,
							Model:          testModel,
							ModelType:      modelType,
							Protocol:       protocol,
							KeySource:      keySource,
							Message:        fmt.Sprintf("no enabled API key matched protocol %q and model %q", protocol, testModel),
							DiagnosticHint: fmt.Sprintf("该渠道当前已启用密钥仅覆盖协议 [%s]，请在「安全凭据与 API Key」中为协议 %q 添加或修改密钥，并确认模型作用域包含 %q", strings.Join(availProtos, ", "), protocol, testModel),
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
	if !d.ValidateChannelModelType(protocol, modelType) {
		return d.ChannelTestResult{}, probeValidationError(d.ErrCapability, fmt.Sprintf("protocol %q does not support model_type %q", protocol, modelType))
	}

	if apiKey == "" && keySource == "" {
		keySource = "none"
	}

	endpoint, method, headers, body, err := buildProbeRequest(protocol, modelType, metadata, baseURL, apiKey, testModel)
	if err != nil {
		return d.ChannelTestResult{}, err
	}

	parsedURL, err := url.Parse(endpoint)
	if err != nil || parsedURL.Host == "" {
		return d.ChannelTestResult{
			OK:             false,
			Endpoint:       endpoint,
			Method:         method,
			Model:          testModel,
			ModelType:      modelType,
			Protocol:       protocol,
			KeyTitle:       keyTitle,
			KeySource:      keySource,
			Message:        "invalid endpoint URL",
			DiagnosticHint: "网关 Base URL 或生成后的探测端点格式无效，请检查协议与 URL 前缀",
		}, nil
	}

	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var client *http.Client
	if isLoopbackProbeHost(parsedURL.Host) && parsedURL.Scheme == "http" {
		client = &http.Client{
			Timeout:       15 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
		}
	} else {
		policy := httpguard.Policy{
			Timeout:          15 * time.Second,
			MaxResponseBytes: 1 << 20,
			DisableProxy:     true,
			RequireHTTPS:     true,
			AllowFakeIP:      isDevFakeIPAllowed(),
		}
		if _, valErr := httpguard.ValidateURL(reqCtx, endpoint, policy); valErr != nil {
			detail := sanitizeProbeSnippet(valErr.Error(), 240)
			return d.ChannelTestResult{
				OK:             false,
				Endpoint:       endpoint,
				Method:         method,
				Model:          testModel,
				ModelType:      modelType,
				Protocol:       protocol,
				KeyTitle:       keyTitle,
				KeySource:      keySource,
				ErrorDetail:    detail,
				Message:        "endpoint blocked by SSRF/HTTPS guard",
				DiagnosticHint: "外网端点须使用 HTTPS 且不能解析到内网或保留 IP；如为本机调试端点请使用 http://127.0.0.1 或 http://localhost",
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
			OK:          false,
			Endpoint:    endpoint,
			Method:      method,
			Model:       testModel,
			ModelType:   modelType,
			Protocol:    protocol,
			KeyTitle:    keyTitle,
			KeySource:   keySource,
			ErrorDetail: sanitizeProbeSnippet(err.Error(), 240),
			Message:     "failed to construct probe request",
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
	if err == nil &&
		resp.StatusCode == http.StatusUnauthorized &&
		protocol == protocolGemini &&
		modelType == d.ModelTypeDecision &&
		apiKey != "" &&
		!isOfficialGoogleBaseURL(endpoint) {
		_ = resp.Body.Close()
		var retryBody io.Reader
		if len(body) > 0 {
			retryBody = bytes.NewReader(body)
		}
		if retryReq, rErr := http.NewRequestWithContext(reqCtx, method, endpoint, retryBody); rErr == nil {
			retryReq.Header.Set("Accept", "application/json")
			retryReq.Header.Set("User-Agent", "InkLore-ChannelProbe/1.0")
			for k, v := range headers {
				retryReq.Header.Set(k, v)
			}
			retryReq.Header.Set("Authorization", "Bearer "+apiKey)
			resp, err = client.Do(retryReq)
			latency = time.Since(started).Milliseconds()
		}
	}
	if err != nil {
		detail := sanitizeProbeSnippet(err.Error(), 240)
		return d.ChannelTestResult{
			OK:             false,
			LatencyMS:      latency,
			Endpoint:       endpoint,
			Method:         method,
			Model:          testModel,
			ModelType:      modelType,
			Protocol:       protocol,
			KeyTitle:       keyTitle,
			KeySource:      keySource,
			ErrorDetail:    detail,
			DiagnosticHint: buildTransportDiagnosticHint(detail),
			Message:        "upstream connection failed",
		}, nil
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024))
	return buildProbeHTTPResult(resp, rawResp, latency, endpoint, method, testModel, modelType, protocol, keyTitle, keySource), nil
}

func buildProbeHTTPResult(
	resp *http.Response,
	rawResp []byte,
	latency int64,
	endpoint, method, testModel, modelType, protocol, keyTitle, keySource string,
) d.ChannelTestResult {
	reqID := extractUpstreamRequestID(resp.Header)
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
		trimmedResp := bytes.TrimSpace(rawResp)
		if strings.Contains(ct, "text/html") || len(trimmedResp) == 0 || trimmedResp[0] == '<' || !json.Valid(trimmedResp) {
			return d.ChannelTestResult{
				OK:                false,
				StatusCode:        resp.StatusCode,
				LatencyMS:         latency,
				Endpoint:          endpoint,
				Method:            method,
				Model:             testModel,
				ModelType:         modelType,
				Protocol:          protocol,
				KeyTitle:          keyTitle,
				KeySource:         keySource,
				ResponsePreview:   sanitizeProbeSnippet(string(trimmedResp), 240),
				UpstreamRequestID: reqID,
				ErrorDetail:       "upstream returned non-JSON response",
				DiagnosticHint:    "上游返回了 HTML 或非 JSON 内容，请检查 Base URL 路径前缀与协议是否匹配",
				Message:           fmt.Sprintf("HTTP %d returned non-JSON response (%d ms)", resp.StatusCode, latency),
			}
		}
		respModel, preview, usage := extractProbeSuccessDetails(protocol, modelType, rawResp)
		return d.ChannelTestResult{
			OK:                true,
			StatusCode:        resp.StatusCode,
			LatencyMS:         latency,
			Endpoint:          endpoint,
			Method:            method,
			Model:             testModel,
			ModelType:         modelType,
			Protocol:          protocol,
			KeyTitle:          keyTitle,
			KeySource:         keySource,
			ResponseModel:     respModel,
			ResponsePreview:   preview,
			UpstreamRequestID: reqID,
			Usage:             usage,
			Message:           fmt.Sprintf("HTTP %d OK (%d ms)", resp.StatusCode, latency),
		}
	}

	errMsg := extractProbeErrorMessage(rawResp, resp.StatusCode)
	errDetail := sanitizeProbeSnippet(extractUpstreamErrorBodyMessage(rawResp, resp.StatusCode), 320)
	if errDetail == "" && len(rawResp) > 0 {
		errDetail = sanitizeProbeSnippet(string(rawResp), 320)
	}
	return d.ChannelTestResult{
		OK:                false,
		StatusCode:        resp.StatusCode,
		LatencyMS:         latency,
		Endpoint:          endpoint,
		Method:            method,
		Model:             testModel,
		ModelType:         modelType,
		Protocol:          protocol,
		KeyTitle:          keyTitle,
		KeySource:         keySource,
		UpstreamRequestID: reqID,
		ErrorDetail:       errDetail,
		DiagnosticHint:    buildHTTPStatusDiagnosticHint(resp.StatusCode, protocol, modelType, testModel, keySource),
		Message:           errMsg,
	}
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
		endpoint = openAIAPIEndpoint(base, "/chat/completions")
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
		endpoint = openAIAPIEndpoint(base, "/responses")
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
		if strings.HasSuffix(base, "/messages") {
			endpoint = base
		} else {
			endpoint = base + "/messages"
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
				"ok": map[string]any{"type": "noul", "question": "Is this text non-empty?"},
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

func resolveProbeTargetPreview(protocol, modelType string, metadata map[string]any, baseURL, testModel string) (string, string) {
	if baseURL == "" || protocol == "" || modelType == "" || testModel == "" {
		return baseURL, ""
	}
	endpoint, method, _, _, err := buildProbeRequest(protocol, modelType, metadata, baseURL, "", testModel)
	if err != nil || endpoint == "" {
		return baseURL, ""
	}
	return endpoint, method
}

func extractUpstreamRequestID(headers http.Header) string {
	if len(headers) == 0 {
		return ""
	}
	for _, key := range []string{
		"x-request-id",
		"request-id",
		"openai-request-id",
		"anthropic-request-id",
		"x-amzn-requestid",
		"cf-ray",
	} {
		if val := strings.TrimSpace(headers.Get(key)); val != "" {
			return sanitizeProbeSnippet(val, 96)
		}
	}
	return ""
}

func extractProbeSuccessDetails(protocol, modelType string, raw []byte) (responseModel, preview string, usage *d.ChannelTestUsage) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return "", "", nil
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return "", sanitizeProbeSnippet(trimmed, 240), nil
	}

	for _, key := range []string{"model", "modelVersion"} {
		if val, ok := payload[key].(string); ok && strings.TrimSpace(val) != "" {
			responseModel = sanitizeProbeSnippet(val, 96)
			break
		}
	}
	usage = extractProbeUsage(payload)

	switch modelType {
	case d.ModelTypeLLM:
		preview = extractLLMProbePreview(protocol, payload)
	case d.ModelTypeDecision:
		preview = extractDecisionProbePreview(payload)
	case d.ModelTypeEmbedding:
		preview = extractEmbeddingProbePreview(payload)
	case d.ModelTypeRerank:
		preview = extractRerankProbePreview(payload)
	case d.ModelTypeImage:
		preview = extractImageProbePreview(payload)
	}

	if preview == "" {
		preview = fallbackProbeJSONPreview(payload)
	}
	return responseModel, sanitizeProbeSnippet(preview, 240), usage
}

func extractProbeUsage(payload map[string]any) *d.ChannelTestUsage {
	if usageMap, ok := payload["usage"].(map[string]any); ok {
		in := anyToInt64(usageMap["prompt_tokens"])
		if in == 0 {
			in = anyToInt64(usageMap["input_tokens"])
		}
		out := anyToInt64(usageMap["completion_tokens"])
		if out == 0 {
			out = anyToInt64(usageMap["output_tokens"])
		}
		total := anyToInt64(usageMap["total_tokens"])
		if total == 0 && (in > 0 || out > 0) {
			total = in + out
		}
		if in > 0 || out > 0 || total > 0 {
			return &d.ChannelTestUsage{InputTokens: in, OutputTokens: out, TotalTokens: total}
		}
	}
	if metaMap, ok := payload["usageMetadata"].(map[string]any); ok {
		in := anyToInt64(metaMap["promptTokenCount"])
		out := anyToInt64(metaMap["candidatesTokenCount"])
		total := anyToInt64(metaMap["totalTokenCount"])
		if total == 0 && (in > 0 || out > 0) {
			total = in + out
		}
		if in > 0 || out > 0 || total > 0 {
			return &d.ChannelTestUsage{InputTokens: in, OutputTokens: out, TotalTokens: total}
		}
	}
	return nil
}

func extractLLMProbePreview(protocol string, payload map[string]any) string {
	switch protocol {
	case protocolResponses:
		if text, ok := payload["output_text"].(string); ok && strings.TrimSpace(text) != "" {
			return text
		}
		if outList, ok := payload["output"].([]any); ok {
			for _, item := range outList {
				obj, _ := item.(map[string]any)
				if contentList, ok := obj["content"].([]any); ok {
					for _, c := range contentList {
						cObj, _ := c.(map[string]any)
						if txt, ok := cObj["text"].(string); ok && strings.TrimSpace(txt) != "" {
							return txt
						}
					}
				}
			}
		}
	case protocolAnthropic:
		if contentList, ok := payload["content"].([]any); ok {
			for _, c := range contentList {
				cObj, _ := c.(map[string]any)
				if txt, ok := cObj["text"].(string); ok && strings.TrimSpace(txt) != "" {
					return txt
				}
			}
		}
	case protocolGemini:
		if candidates, ok := payload["candidates"].([]any); ok && len(candidates) > 0 {
			first, _ := candidates[0].(map[string]any)
			if content, ok := first["content"].(map[string]any); ok {
				if parts, ok := content["parts"].([]any); ok {
					for _, part := range parts {
						pObj, _ := part.(map[string]any)
						if txt, ok := pObj["text"].(string); ok && strings.TrimSpace(txt) != "" {
							return txt
						}
					}
				}
			}
		}
	case protocolGeminiInteractions:
		if steps, ok := payload["steps"].([]any); ok {
			for _, st := range steps {
				sObj, _ := st.(map[string]any)
				if contents, ok := sObj["content"].([]any); ok {
					for _, c := range contents {
						cObj, _ := c.(map[string]any)
						if txt, ok := cObj["text"].(string); ok && strings.TrimSpace(txt) != "" {
							return txt
						}
					}
				}
			}
		}
		if outputs, ok := payload["outputs"].([]any); ok {
			for _, out := range outputs {
				oObj, _ := out.(map[string]any)
				if txt, ok := oObj["text"].(string); ok && strings.TrimSpace(txt) != "" {
					return txt
				}
			}
		}
	}

	if choices, ok := payload["choices"].([]any); ok && len(choices) > 0 {
		first, _ := choices[0].(map[string]any)
		if msg, ok := first["message"].(map[string]any); ok {
			if txt, ok := msg["content"].(string); ok && strings.TrimSpace(txt) != "" {
				return txt
			}
			if rc, ok := msg["reasoning_content"].(string); ok && strings.TrimSpace(rc) != "" {
				return rc
			}
		}
		if txt, ok := first["text"].(string); ok && strings.TrimSpace(txt) != "" {
			return txt
		}
	}
	return ""
}

func extractDecisionProbePreview(payload map[string]any) string {
	for _, key := range []string{"decisions", "answers", "results", "scores", "outputs", "result"} {
		if val, exists := payload[key]; exists && val != nil {
			if encoded, err := json.Marshal(map[string]any{key: val}); err == nil {
				return string(encoded)
			}
		}
	}
	if val, exists := payload["ok"]; exists && val != nil {
		return fmt.Sprintf("ok=%v", val)
	}
	return ""
}

func extractEmbeddingProbePreview(payload map[string]any) string {
	if data, ok := payload["data"].([]any); ok && len(data) > 0 {
		dim := 0
		if first, ok := data[0].(map[string]any); ok {
			if vec, ok := first["embedding"].([]any); ok {
				dim = len(vec)
			}
		}
		if dim > 0 {
			return fmt.Sprintf("vectors=%d, dim=%d", len(data), dim)
		}
		return fmt.Sprintf("vectors=%d", len(data))
	}
	if emb, ok := payload["embedding"].(map[string]any); ok {
		if vals, ok := emb["values"].([]any); ok {
			return fmt.Sprintf("dim=%d", len(vals))
		}
	}
	return ""
}

func extractRerankProbePreview(payload map[string]any) string {
	for _, key := range []string{"results", "data"} {
		if list, ok := payload[key].([]any); ok && len(list) > 0 {
			if first, ok := list[0].(map[string]any); ok {
				if score, exists := first["relevance_score"]; exists {
					return fmt.Sprintf("results=%d, top_score=%v", len(list), score)
				}
				if score, exists := first["score"]; exists {
					return fmt.Sprintf("results=%d, top_score=%v", len(list), score)
				}
			}
			return fmt.Sprintf("results=%d", len(list))
		}
	}
	return ""
}

func extractImageProbePreview(payload map[string]any) string {
	for _, key := range []string{"data", "predictions", "candidates", "output"} {
		if list, ok := payload[key].([]any); ok && len(list) > 0 {
			return fmt.Sprintf("images=%d", len(list))
		}
	}
	return ""
}

func fallbackProbeJSONPreview(payload map[string]any) string {
	if len(payload) == 0 {
		return ""
	}
	filtered := make(map[string]any, len(payload))
	for k, v := range payload {
		lower := strings.ToLower(k)
		if lower == "b64_json" || lower == "bytesbase64encoded" || lower == "image_base64" {
			continue
		}
		filtered[k] = v
	}
	if encoded, err := json.Marshal(filtered); err == nil && len(encoded) > 0 {
		return string(encoded)
	}
	return ""
}

func anyToInt64(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	default:
		return 0
	}
}

func sanitizeProbeSnippet(raw string, maxRunes int) string {
	clean := logger.SanitizeTransportErrorMessage(raw)
	if clean == "" {
		return ""
	}
	fields := strings.Fields(clean)
	if len(fields) == 0 {
		return ""
	}
	joined := strings.Join(fields, " ")
	if maxRunes <= 0 || utf8.RuneCountInString(joined) <= maxRunes {
		return joined
	}
	runes := []rune(joined)
	return string(runes[:maxRunes]) + "…"
}

func buildTransportDiagnosticHint(detail string) string {
	lower := strings.ToLower(detail)
	switch {
	case strings.Contains(lower, "timeout") || strings.Contains(lower, "超时"):
		return "请求上游超时（15s），请确认网关网络连通性、代理链路或上游服务负载情况"
	case strings.Contains(lower, "dns") || strings.Contains(lower, "no such host") || strings.Contains(lower, "地址解析失败"):
		return "无法解析上游网关域名，请检查网关 Base URL 拼写与本地 DNS 解析"
	case strings.Contains(lower, "connection refused") || strings.Contains(lower, "拒绝连接"):
		return "目标端口拒绝连接，请确认上游服务是否已启动且端口与 Base URL 一致"
	case strings.Contains(lower, "ssl") || strings.Contains(lower, "tls") || strings.Contains(lower, "x509") || strings.Contains(lower, "证书"):
		return "TLS 握手或证书校验失败，请检查上游 HTTPS 证书链及域名匹配情况"
	case strings.Contains(lower, "eof") || strings.Contains(lower, "reset") || strings.Contains(lower, "异常断开") || strings.Contains(lower, "连接重置"):
		return "上游连接在响应完成前被断开，请检查反向代理超时、HTTPS 配置或上游网关稳定性"
	default:
		return "上游网络连接失败，请检查网关 Base URL、服务端网络出口及上游可用性"
	}
}

func buildHTTPStatusDiagnosticHint(status int, protocol, modelType, testModel, keySource string) string {
	switch status {
	case http.StatusUnauthorized:
		if keySource == "none" {
			return "当前未匹配到可用密钥，请在「安全凭据与 API Key」中添加密钥或填写临时测试密钥"
		}
		return fmt.Sprintf("上游鉴权失败，请检查所选密钥是否有效、未过期，以及与协议 %q 的鉴权头是否匹配", protocol)
	case http.StatusPaymentRequired:
		return "上游账户余额不足或配额耗尽，请检查供应商计费与额度状态"
	case http.StatusForbidden:
		return "上游拒绝访问，请检查密钥权限范围、模型访问授权或 IP 白名单限制"
	case http.StatusNotFound:
		return fmt.Sprintf("上游未找到目标路径或模型 %q，请核对网关 Base URL 路径前缀及上游模型标识拼写", testModel)
	case http.StatusMethodNotAllowed:
		return fmt.Sprintf("上游端点不支持当前 HTTP 方法，请确认接口协议 (%s) 与端点路径是否匹配", protocol)
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return fmt.Sprintf("上游拒绝了探测请求参数，请确认模型类型 (%s) 与接口协议 (%s) 配置正确", modelType, protocol)
	case http.StatusTooManyRequests:
		return "上游触发频率或并发限制，请稍后重试或调低渠道 RPM / 并发上限"
	default:
		if status >= 500 && status <= 599 {
			return "上游网关或模型服务返回 5xx 错误，建议稍后重试或检查上游服务健康状态"
		}
		return ""
	}
}

func isLoopbackProbeHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if sh, _, err := net.SplitHostPort(h); err == nil {
		h = sh
	}
	h = strings.TrimSuffix(strings.TrimPrefix(h, "["), "]")
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}
