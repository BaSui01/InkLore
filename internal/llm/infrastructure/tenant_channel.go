package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"

	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/uow"
)

// TenantChannelTarget is the resolved route for one authorized tenant/model pair.
type TenantChannelTarget struct {
	TenantID                 string
	BaseURL                  string
	APIKey                   string
	UpstreamModel            string
	Protocol                 string
	Capabilities             []string
	ModelType                string
	Metadata                 map[string]any
	EmbeddingDimensions      *int64
	SupportedThinkingEfforts []string
	ChannelID                string
	KeyID                    string
	ModelID                  string
}

type TenantChannelResolver func(context.Context, string, string) (TenantChannelTarget, error)

// NewTenantChannelResolver only reads channels bound to the exact tenant and model.
// No environment-default or other-tenant fallback is permitted for this path.
func NewTenantChannelResolver(manager *uow.Manager) (TenantChannelResolver, error) {
	if manager == nil {
		return nil, errors.New("llm tenant channel: database required")
	}
	return func(ctx context.Context, tenantID, modelID string) (TenantChannelTarget, error) {
		if strings.TrimSpace(tenantID) == "" || strings.TrimSpace(modelID) == "" {
			return TenantChannelTarget{}, errors.New("llm tenant channel: tenant and model required")
		}
		db, err := manager.DB(ctx)
		if err != nil {
			return TenantChannelTarget{}, err
		}
		var row tenantChannelRow
		result := db.Raw(`SELECT c.id::text AS channel_id, k.id::text AS key_id, cm.model_id::text AS model_id,
				c.base_url, c.provider_id, cm.upstream_model, m.upstream_name AS model_name,
				COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol) AS protocol,
				m.model_type,
				COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS capabilities_json,
				COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json,
				m.embedding_dimensions,
				COALESCE(array_to_json(m.supported_thinking_efforts), '[]'::json)::text AS thinking_efforts_json,
				k.secret_kind, k.secret_locator, k.secret_version, k.encrypted_secret
			FROM llm_channel_models cm
			JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
			JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
			JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
			JOIN llm_keys k ON k.tenant_id=c.tenant_id AND k.channel_id=c.id
			WHERE cm.tenant_id=? AND cm.model_id=?
			  AND (btrim(cm.upstream_model)<>'' OR btrim(m.upstream_name)<>'')
			  AND EXISTS (
				SELECT 1 FROM llm_key_protocols kp
				WHERE kp.tenant_id=k.tenant_id AND kp.key_id=k.id AND kp.protocol = COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol)
			  )
			  AND (
				EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id)
				OR NOT EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id)
			  )
			  AND cm.enabled=TRUE AND cm.deleted_at IS NULL
			  AND c.enabled=TRUE AND c.deleted_at IS NULL
			  AND m.enabled=TRUE AND m.deleted_at IS NULL
			  AND pr.enabled=TRUE AND pr.deleted_at IS NULL
			  AND k.enabled=TRUE AND k.deleted_at IS NULL AND k.health<>'invalid'
			ORDER BY cm.priority,
			         EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id) DESC,
			         cm.weight DESC, k.weight DESC, k.created_at DESC
			LIMIT 1`, tenantID, modelID).Scan(&row)
		if result.Error != nil {
			return TenantChannelTarget{}, result.Error
		}
		if result.RowsAffected != 1 {
			return TenantChannelTarget{}, errors.New("llm tenant channel: no enabled route")
		}
		resolved, err := resolveTenantChannelRow(row)
		if err != nil {
			return TenantChannelTarget{}, err
		}
		resolved.TenantID = tenantID
		return resolved, nil
	}, nil
}

type tenantChannelRow struct {
	ChannelID           string
	KeyID               string
	ModelID             string
	BaseURL             string
	ProviderID          string
	UpstreamModel       string
	ModelName           string
	Protocol            string
	ModelType           string
	CapabilitiesJSON    string
	MetadataJSON        string
	EmbeddingDimensions *int64
	ThinkingEffortsJSON string
	SecretKind          string
	SecretLocator       string
	SecretVersion       string
	EncryptedSecret     string
}

func resolveTenantChannelRow(row tenantChannelRow) (TenantChannelTarget, error) {
	protocol := strings.ToLower(strings.TrimSpace(row.Protocol))
	if !d.IsValidChannelProtocol(protocol) {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	endpoint := strings.TrimRight(strings.TrimSpace(row.BaseURL), "/")
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" ||
		(parsed.Scheme != "https" && !(parsed.Scheme == "http" && isLoopbackProbeHost(parsed.Host))) {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	modelName := strings.TrimSpace(row.UpstreamModel)
	if modelName == "" {
		modelName = strings.TrimSpace(row.ModelName)
	}
	if modelName == "" {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	capabilities, err := parseStringArrayJSON(row.CapabilitiesJSON)
	if err != nil {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	thinkingEfforts, err := parseStringArrayJSON(row.ThinkingEffortsJSON)
	if err != nil {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	metadata, err := parseMetadataJSON(row.MetadataJSON)
	if err != nil {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	var embeddingDims *int64
	if row.EmbeddingDimensions != nil {
		dim := *row.EmbeddingDimensions
		embeddingDims = &dim
	}
	var secret []byte
	if row.SecretKind == "secret_store" && strings.TrimSpace(row.EncryptedSecret) != "" {
		secret, err = DecryptKeySecret(row.EncryptedSecret)
	} else {
		secret, err = resolveDeploymentSecret(SecretBinding{ProviderID: row.ProviderID, Ref: d.SecretRef{Kind: row.SecretKind, Locator: row.SecretLocator, Version: row.SecretVersion}})
	}
	if err != nil || len(secret) == 0 {
		return TenantChannelTarget{}, d.ErrSecret
	}
	defer clear(secret)
	return TenantChannelTarget{
		BaseURL:                  endpoint,
		APIKey:                   string(secret),
		UpstreamModel:            modelName,
		Protocol:                 protocol,
		Capabilities:             capabilities,
		ModelType:                strings.TrimSpace(row.ModelType),
		Metadata:                 metadata,
		EmbeddingDimensions:      embeddingDims,
		SupportedThinkingEfforts: thinkingEfforts,
		ChannelID:                strings.TrimSpace(row.ChannelID),
		KeyID:                    strings.TrimSpace(row.KeyID),
		ModelID:                  strings.TrimSpace(row.ModelID),
	}, nil
}

func parseStringArrayJSON(raw string) ([]string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var out []string
	if err := json.Unmarshal([]byte(trimmed), &out); err != nil {
		return nil, err
	}
	return out, nil
}

func parseMetadataJSON(raw string) (map[string]any, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return map[string]any{}, nil
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(trimmed), &out); err != nil {
		return nil, err
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}
