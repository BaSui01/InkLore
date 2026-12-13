package infrastructure

import (
	"context"
	"encoding/json"

	d "InkLore/internal/llm/domain"
)

// CurrentPolicyVersion is only for new work. A running Agent must use ReadFrozenPolicy.
func (s *Store) CurrentPolicyVersion(ctx context.Context, tenantID, taskKey string) (string, error) {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return "", err
	}
	var versionID string
	err = db.Raw(`SELECT current_version_id::text
		FROM llm_task_policies
		WHERE tenant_id=? AND task_key=? AND enabled=TRUE
		  AND deleted_at IS NULL AND current_version_id IS NOT NULL
		FOR SHARE`, tenantID, taskKey).Scan(&versionID).Error
	return versionID, err
}

// ReadFrozenPolicy reads the immutable version, independent of which version is current.
func (s *Store) ReadFrozenPolicy(ctx context.Context, tenantID, versionID string) (d.FrozenPolicy, error) {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return d.FrozenPolicy{}, err
	}
	var policy d.FrozenPolicy
	result := db.Raw(`SELECT v.id::text AS version_id, p.task_key,
		       m.id::text AS model_id, m.upstream_name AS model_name,
		       v.max_output_tokens, m.context_window, m.max_input_tokens, v.temperature
		FROM llm_task_policy_versions v
		JOIN llm_task_policies p ON p.tenant_id=v.tenant_id AND p.id=v.policy_id
		JOIN llm_models m ON m.tenant_id=v.tenant_id AND m.id=v.primary_model_id
		JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
		WHERE v.tenant_id=? AND v.id=? AND m.enabled=TRUE AND m.deleted_at IS NULL
		  AND pr.enabled=TRUE AND pr.deleted_at IS NULL`, tenantID, versionID).Scan(&policy)
	if result.Error != nil {
		return d.FrozenPolicy{}, result.Error
	}
	if result.RowsAffected != 1 || policy.VersionID == "" {
		return d.FrozenPolicy{}, d.ErrNotFound
	}
	return policy, nil
}

type enabledModelRow struct {
	ID               string
	Name             string
	ModelType        string
	Protocol         string
	CapabilitiesJSON string
	MetadataJSON     string
	ContextWindow    int64
	MaxInputTokens   int64
	MaxOutputTokens  int64
	SupportsVision   bool
}

func mapEnabledModelRow(row enabledModelRow) (d.EnabledModel, error) {
	capabilities, err := parseStringArrayJSON(row.CapabilitiesJSON)
	if err != nil {
		return d.EnabledModel{}, err
	}
	var metadata map[string]any
	if row.MetadataJSON != "" && row.MetadataJSON != "{}" {
		if err := json.Unmarshal([]byte(row.MetadataJSON), &metadata); err != nil {
			return d.EnabledModel{}, err
		}
	}
	return d.EnabledModel{
		ID:              row.ID,
		Name:            row.Name,
		ModelType:       row.ModelType,
		Protocol:        row.Protocol,
		Capabilities:    capabilities,
		Metadata:        metadata,
		ContextWindow:   row.ContextWindow,
		MaxOutputTokens: row.MaxOutputTokens,
		MaxInputTokens:  row.MaxInputTokens,
		SupportsVision:  row.SupportsVision,
	}, nil
}

// ResolveEnabledModel checks explicit Creator model selections within the same tenant.
func (s *Store) ResolveEnabledModel(ctx context.Context, tenantID, model string) (d.EnabledModel, error) {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return d.EnabledModel{}, err
	}
	var rows []enabledModelRow
	err = db.Raw(`SELECT m.id::text AS id, m.upstream_name AS name, m.model_type AS model_type,
		       pr.protocol AS protocol,
		       COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS capabilities_json,
		       COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json,
		       m.context_window AS context_window,
		       m.max_input_tokens AS max_input_tokens,
		       m.max_output_tokens AS max_output_tokens,
		       ('vision' = ANY(m.capabilities)) AS supports_vision
		FROM llm_models m
		JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
		WHERE m.tenant_id=? AND (m.id::text=? OR m.upstream_name=?)
		  AND m.enabled=TRUE AND m.deleted_at IS NULL
		  AND pr.enabled=TRUE AND pr.deleted_at IS NULL
		ORDER BY m.id LIMIT 2`, tenantID, model, model).Scan(&rows).Error
	if err != nil {
		return d.EnabledModel{}, err
	}
	if len(rows) != 1 {
		return d.EnabledModel{}, d.ErrNotFound
	}
	return mapEnabledModelRow(rows[0])
}

// ResolveFirstEnabledModelByType returns the highest-priority enabled model of the requested type within the tenant.
func (s *Store) ResolveFirstEnabledModelByType(ctx context.Context, tenantID, modelType string) (d.EnabledModel, error) {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return d.EnabledModel{}, err
	}
	var rows []enabledModelRow
	err = db.Raw(`SELECT m.id::text AS id, m.upstream_name AS name, m.model_type AS model_type,
		       pr.protocol AS protocol,
		       COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS capabilities_json,
		       COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json,
		       m.context_window AS context_window,
		       m.max_input_tokens AS max_input_tokens,
		       m.max_output_tokens AS max_output_tokens,
		       ('vision' = ANY(m.capabilities)) AS supports_vision
		FROM llm_models m
		JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
		WHERE m.tenant_id=? AND m.model_type=?
		  AND m.enabled=TRUE AND m.deleted_at IS NULL
		  AND pr.enabled=TRUE AND pr.deleted_at IS NULL
		ORDER BY EXISTS (
			SELECT 1 FROM llm_pricing_revisions r
			WHERE r.tenant_id = m.tenant_id AND r.model_id = m.id AND r.effective_at <= NOW()
		) DESC, m.created_at ASC, m.id ASC LIMIT 1`, tenantID, modelType).Scan(&rows).Error
	if err != nil {
		return d.EnabledModel{}, err
	}
	if len(rows) == 0 {
		return d.EnabledModel{}, d.ErrNotFound
	}
	return mapEnabledModelRow(rows[0])
}

// RecordPolicyVersionReference pins a frozen policy version on behalf of an
// agent-owned entity inside the caller's transaction, keeping deletion
// refusal inside the LLM domain instead of querying Agent tables.
func (s *Store) RecordPolicyVersionReference(ctx context.Context, tenantID, versionID, referenceKind, referenceID string) error {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return err
	}
	result := db.Exec(`INSERT INTO llm_policy_version_references
		(tenant_id, policy_version_id, reference_kind, reference_id)
		VALUES (?::uuid, ?::uuid, ?, ?::uuid)
		ON CONFLICT DO NOTHING`, tenantID, versionID, referenceKind, referenceID)
	if result.Error != nil {
		return dbError(result.Error)
	}
	return nil
}

// ReleasePolicyVersionReferences drops ledger pins for entities that no
// longer exist, keeping frozen-version deletion refusal accurate.
func (s *Store) ReleasePolicyVersionReferences(ctx context.Context, tenantID, referenceKind string, referenceIDs []string) error {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return err
	}
	result := db.Exec("DELETE FROM llm_policy_version_references WHERE tenant_id=? AND reference_kind=? AND reference_id IN ?",
		tenantID, referenceKind, referenceIDs)
	if result.Error != nil {
		return dbError(result.Error)
	}
	return nil
}

// CurrentPolicySnapshot provides one coherent policy version for new novel guides.
func (s *Store) CurrentPolicySnapshot(ctx context.Context, tenantID, taskKey string) (d.FrozenPolicy, error) {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return d.FrozenPolicy{}, err
	}
	var policy d.FrozenPolicy
	result := db.Raw(`SELECT v.id::text AS version_id, p.task_key,
		       m.id::text AS model_id, m.upstream_name AS model_name,
		       v.max_output_tokens, m.context_window, m.max_input_tokens, v.temperature
		FROM llm_task_policies p
		JOIN llm_task_policy_versions v ON v.tenant_id=p.tenant_id AND v.id=p.current_version_id
		JOIN llm_models m ON m.tenant_id=v.tenant_id AND m.id=v.primary_model_id
		JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
		WHERE p.tenant_id=? AND p.task_key=? AND p.enabled=TRUE AND p.deleted_at IS NULL
		  AND m.enabled=TRUE AND m.deleted_at IS NULL AND pr.enabled=TRUE
		  AND pr.deleted_at IS NULL`, tenantID, taskKey).Scan(&policy)
	if result.Error != nil {
		return d.FrozenPolicy{}, result.Error
	}
	if result.RowsAffected != 1 || policy.VersionID == "" {
		return d.FrozenPolicy{}, d.ErrNotFound
	}
	return policy, nil
}
