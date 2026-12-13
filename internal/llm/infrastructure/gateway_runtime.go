package infrastructure

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"

	"gorm.io/gorm"
)

// GatewayRuntimeRepository supplies trusted catalog metadata and persists call
// identities. It never reads Agent, Creator, or another business domain's tables.
type GatewayRuntimeRepository struct{ manager *uow.Manager }

func NewGatewayRuntimeRepository(manager *uow.Manager) (*GatewayRuntimeRepository, error) {
	if manager == nil {
		return nil, errors.New("llm gateway: database required")
	}
	return &GatewayRuntimeRepository{manager: manager}, nil
}

func (r *GatewayRuntimeRepository) Plan(ctx context.Context, req d.TextGenerationRequest) (d.GatewayPlan, error) {
	plan, err := r.PlanForInvocation(ctx, d.InvocationChat, req.TenantID, req.ModelID, req.PolicyVersionID, req.TaskKey, req.ExecutionKey)
	if err != nil {
		return plan, err
	}
	if req.MaxTokens < 0 {
		return plan, d.ErrCapability
	}
	if int64(req.MaxTokens) > plan.MaxOutputTokens {
		return plan, d.ErrOutputTokensExceeded
	}
	if req.HasVisionInput() && !plan.HasCapability(string(d.CapabilityVision)) {
		return plan, d.ErrVisionNotSupported
	}
	if len(req.Tools) > 0 && !plan.HasCapability("tools") {
		return plan, d.ErrCapability
	}
	if req.ResponseFormat != nil && strings.TrimSpace(req.ResponseFormat.Type) != "" && req.ResponseFormat.Type != d.ResponseFormatText && !plan.HasCapability("structured") {
		return plan, d.ErrCapability
	}
	if effort := strings.TrimSpace(req.ReasoningEffort); effort != "" && !plan.SupportsThinkingEffort(effort) {
		return plan, d.ErrCapability
	}
	return plan, nil
}

func (r *GatewayRuntimeRepository) PlanForInvocation(ctx context.Context, kind d.InvocationKind, tenantID, modelID, policyVersionID, taskKey, executionKey string) (d.GatewayPlan, error) {
	var plan d.GatewayPlan
	expectedModelType, ok := kind.ExpectedModelType()
	if !ok {
		return plan, d.ErrInvalid
	}
	if !scope.ValidID(tenantID) || !scope.ValidID(modelID) || strings.TrimSpace(executionKey) == "" || len(executionKey) > 256 {
		return plan, d.ErrInvalid
	}
	if policyVersionID != "" && !scope.ValidID(policyVersionID) {
		return plan, d.ErrInvalid
	}
	db, err := r.manager.DB(ctx)
	if err != nil {
		return plan, err
	}
	var row struct {
		TimeoutSeconds      int
		MaxRetries          int
		MaxOutputTokens     int64
		Temperature         float64
		PrimaryModelID      string
		ModelName           string
		FallbackModelsJSON  string
		ModelType           string
		ProviderProtocol    string
		ContextWindow       int64
		MaxInputTokens      int64
		EmbeddingDimensions *int64
		CapabilitiesJSON    string
		MetadataJSON        string
		ThinkingEffortsJSON string
	}
	if policyVersionID != "" {
		q := db.Raw(`SELECT v.timeout_seconds,
			v.max_retries,
			LEAST(v.max_output_tokens, m.max_output_tokens) AS max_output_tokens,
			v.temperature,
			v.primary_model_id::text AS primary_model_id, m.upstream_name AS model_name,
			COALESCE(array_to_json(v.fallback_model_ids), '[]'::json)::text AS fallback_models_json,
			m.model_type,
			COALESCE(NULLIF(pr.protocol, ''), '') AS provider_protocol,
			m.context_window,
			m.max_input_tokens,
			m.embedding_dimensions,
			COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS capabilities_json,
			COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json,
			COALESCE(array_to_json(m.supported_thinking_efforts), '[]'::json)::text AS thinking_efforts_json
			FROM llm_task_policy_versions v
			JOIN llm_task_policies p ON p.tenant_id=v.tenant_id AND p.id=v.policy_id
			JOIN llm_models m ON m.tenant_id=v.tenant_id
			JOIN llm_models base ON base.tenant_id=v.tenant_id AND base.id=v.primary_model_id
			JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
			WHERE v.tenant_id=? AND v.id=? AND m.id=? AND p.task_key=?
			AND p.enabled AND p.deleted_at IS NULL AND m.enabled AND m.deleted_at IS NULL
			AND pr.enabled AND pr.deleted_at IS NULL AND v.required_capabilities <@ m.capabilities
			AND (base.metadata->'agent_data_boundary') IS NOT DISTINCT FROM (m.metadata->'agent_data_boundary')`,
			tenantID, policyVersionID, modelID, taskKey).Scan(&row)
		if q.Error != nil {
			return plan, q.Error
		}
		if q.RowsAffected != 1 {
			return plan, d.ErrPolicy
		}
	} else {
		q := db.Raw(`SELECT 180 AS timeout_seconds,
			0 AS max_retries,
			m.max_output_tokens,
			0::float8 AS temperature,
			'' AS primary_model_id, m.upstream_name AS model_name,
			'[]' AS fallback_models_json,
			m.model_type,
			COALESCE(NULLIF(pr.protocol, ''), '') AS provider_protocol,
			m.context_window,
			m.max_input_tokens,
			m.embedding_dimensions,
			COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS capabilities_json,
			COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json,
			COALESCE(array_to_json(m.supported_thinking_efforts), '[]'::json)::text AS thinking_efforts_json
			FROM llm_models m
			JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
			WHERE m.tenant_id=? AND m.id=?
			AND m.enabled AND m.deleted_at IS NULL
			AND pr.enabled AND pr.deleted_at IS NULL`,
			tenantID, modelID).Scan(&row)
		if q.Error != nil {
			return plan, q.Error
		}
		if q.RowsAffected != 1 {
			return plan, d.ErrPolicy
		}
	}
	if strings.TrimSpace(row.ModelType) != expectedModelType {
		return plan, d.ErrCapability
	}
	capabilities, err := parseStringArrayJSON(row.CapabilitiesJSON)
	if err != nil {
		return plan, d.ErrPolicy
	}
	thinkingEfforts, err := parseStringArrayJSON(row.ThinkingEffortsJSON)
	if err != nil {
		return plan, d.ErrPolicy
	}
	metadata, err := parseMetadataJSON(row.MetadataJSON)
	if err != nil {
		return plan, d.ErrPolicy
	}
	var fallbackIDs []string
	if strings.TrimSpace(row.FallbackModelsJSON) != "" {
		if err := json.Unmarshal([]byte(row.FallbackModelsJSON), &fallbackIDs); err != nil {
			return plan, d.ErrPolicy
		}
	}
	boundary, boundaryOK := metadata["agent_data_boundary"].(string)
	if _, configured := metadata["agent_data_boundary"]; configured && (!boundaryOK || strings.TrimSpace(boundary) == "") {
		return plan, d.ErrPolicy
	}
	routeClass, _ := metadata["agent_route_class"].(string)

	var candidates []struct {
		d.Selection
		SecretVersion string
	}
	q := db.Raw(`SELECT c.id AS channel_id,k.id AS key_id,cm.priority AS channel_priority,cm.weight AS channel_weight,
		k.weight AS key_weight,c.rpm AS channel_rpm,k.rpm AS key_rpm,c.concurrency AS channel_concurrency,k.concurrency AS key_concurrency,k.secret_version,
		COALESCE(NULLIF(cm.protocol,''), NULLIF(c.protocol,''), pr.protocol) AS protocol,
		c.base_url AS base_url
		FROM llm_channel_models cm
		JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
		JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
		JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
		JOIN llm_keys k ON k.tenant_id=c.tenant_id AND k.channel_id=c.id
		WHERE cm.tenant_id=? AND cm.model_id=? AND cm.enabled AND cm.deleted_at IS NULL
		AND (btrim(cm.upstream_model)<>'' OR btrim(m.upstream_name)<>'')
		AND c.enabled AND c.deleted_at IS NULL AND pr.enabled AND pr.deleted_at IS NULL
		AND k.enabled AND k.deleted_at IS NULL AND k.health<>'invalid' AND k.fingerprint IS NOT NULL
		AND EXISTS (
			SELECT 1 FROM llm_key_protocols kp
			WHERE kp.tenant_id=k.tenant_id AND kp.key_id=k.id AND kp.protocol = COALESCE(NULLIF(cm.protocol,''), NULLIF(c.protocol,''), pr.protocol)
		)
		AND (
			EXISTS (
				SELECT 1 FROM llm_key_models km
				WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id
			)
			OR (
				NOT EXISTS (
					SELECT 1 FROM llm_key_models km
					WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id
				)
				AND NOT EXISTS (
					SELECT 1 FROM llm_keys k2
					JOIN llm_key_models km2 ON km2.tenant_id=k2.tenant_id AND km2.key_id=k2.id
					WHERE k2.tenant_id=k.tenant_id AND k2.channel_id=k.channel_id
					  AND EXISTS (
						SELECT 1 FROM llm_key_protocols kp2
						WHERE kp2.tenant_id=k2.tenant_id AND kp2.key_id=k2.id AND kp2.protocol = COALESCE(NULLIF(cm.protocol,''), c.protocol)
					  )
					  AND km2.model_id=cm.model_id
					  AND k2.enabled AND k2.deleted_at IS NULL AND k2.health<>'invalid' AND k2.fingerprint IS NOT NULL
				)
			)
		)
		ORDER BY cm.priority,cm.weight DESC,c.id,k.id LIMIT 1001`, tenantID, modelID).Scan(&candidates)
	if q.Error != nil {
		return plan, q.Error
	}
	if len(candidates) > 1000 {
		return plan, d.ErrPolicy
	}

	dominantProtocol := strings.ToLower(strings.TrimSpace(row.ProviderProtocol))
	dominantChannelID := ""
	if len(candidates) > 0 {
		dominantChannelID = candidates[0].ChannelID
		if candidateProto := strings.ToLower(strings.TrimSpace(candidates[0].Protocol)); candidateProto != "" {
			dominantProtocol = candidateProto
		}
	}

	var embeddingDims *int64
	if row.EmbeddingDimensions != nil {
		dim := *row.EmbeddingDimensions
		embeddingDims = &dim
	}

	perImageFixedPricing := false
	if kind == d.InvocationImage {
		var exprSource string
		var pq *gorm.DB
		if dominantChannelID != "" {
			pq = db.Raw(`SELECT expr_source FROM llm_pricing_revisions
				WHERE tenant_id=? AND model_id=? AND effective_at<=clock_timestamp()
				  AND ((channel_id=?::uuid AND protocol=?) OR (channel_id=?::uuid AND protocol IS NULL) OR (channel_id IS NULL AND protocol=?) OR (channel_id IS NULL AND protocol IS NULL))
				ORDER BY CASE
					WHEN channel_id=?::uuid AND protocol=? THEN 0
					WHEN channel_id=?::uuid AND protocol IS NULL THEN 1
					WHEN channel_id IS NULL AND protocol=? THEN 2
					ELSE 3
				END ASC, version DESC LIMIT 1`,
				tenantID, modelID,
				dominantChannelID, dominantProtocol,
				dominantChannelID,
				dominantProtocol,
				dominantChannelID, dominantProtocol,
				dominantChannelID,
				dominantProtocol).Scan(&exprSource)
		} else {
			pq = db.Raw(`SELECT expr_source FROM llm_pricing_revisions
				WHERE tenant_id=? AND model_id=? AND effective_at<=clock_timestamp()
				  AND channel_id IS NULL AND (protocol=? OR protocol IS NULL)
				ORDER BY (protocol=?) DESC, version DESC LIMIT 1`, tenantID, modelID, dominantProtocol, dominantProtocol).Scan(&exprSource)
		}
		if pq.Error != nil {
			return plan, pq.Error
		}
		if pq.RowsAffected == 1 && strings.TrimSpace(exprSource) != "" {
			if compiled, cErr := billingexpr.Compile(exprSource); cErr == nil {
				refs := compiled.ReferencedVars()
				hasTokenVar := refs.P || refs.C || refs.Cr || refs.Cc || refs.Cc1h || refs.Cc12h ||
					refs.Img || refs.ImgCr || refs.Ai || refs.ImgO || refs.Ao
				perImageFixedPricing = !hasTokenVar
			}
		}
	}

	plan = d.GatewayPlan{
		ModelName:                row.ModelName,
		DataBoundary:             boundary,
		RouteClass:               routeClass,
		InvocationKind:           kind,
		ModelType:                strings.TrimSpace(row.ModelType),
		Protocol:                 dominantProtocol,
		Capabilities:             capabilities,
		Metadata:                 metadata,
		ContextWindow:            row.ContextWindow,
		MaxInputTokens:           row.MaxInputTokens,
		MaxOutputTokens:          row.MaxOutputTokens,
		EmbeddingDimensions:      embeddingDims,
		SupportedThinkingEfforts: thinkingEfforts,
		PerImageFixedPricing:     perImageFixedPricing,
		TimeoutSeconds:           row.TimeoutSeconds,
		MaxRetries:               row.MaxRetries,
		Temperature:              row.Temperature,
		PolicyPrimaryModelID:     strings.TrimSpace(row.PrimaryModelID),
		FallbackModelIDs:         fallbackIDs,
		KeyVersions:              make(map[string]string, len(candidates)),
		KeyProtocols:             make(map[string]string, len(candidates)),
	}
	plan.SupportsVision = plan.HasCapability(string(d.CapabilityVision))
	for _, candidate := range candidates {
		candidate.Selection.Protocol = strings.ToLower(strings.TrimSpace(candidate.Protocol))
		candidate.Selection.BaseURL = d.NormalizeBreakerBaseURL(candidate.Selection.BaseURL)
		plan.Candidates = append(plan.Candidates, candidate.Selection)
		plan.KeyVersions[candidate.KeyID] = candidate.SecretVersion
		plan.KeyProtocols[candidate.KeyID] = candidate.Selection.Protocol
	}
	return plan, nil
}

func (r *GatewayRuntimeRepository) BindInvocation(ctx context.Context, req d.TextGenerationRequest) (d.GatewayInvocation, error) {
	// Include trusted fields explicitly: they are deliberately absent from the
	// provider JSON payload, but must be part of replay identity.
	payload := struct {
		Tenant, Policy, Model string
		Request               d.TextGenerationRequest
	}{req.TenantID, req.PolicyVersionID, req.ModelID, req}
	out, err := r.bindInvocation(ctx, req.TenantID, req.ExecutionKey, payload)
	if err != nil {
		return out, err
	}
	if len(out.RawResponse) > 0 {
		var response d.TextGenerationResponse
		if err = json.Unmarshal(out.RawResponse, &response); err != nil {
			return d.GatewayInvocation{}, err
		}
		response.Receipt = out.Receipt
		response.Thinking = ""
		out.Response = &response
	}
	return out, nil
}

func (r *GatewayRuntimeRepository) BindOperation(ctx context.Context, tenantID, policyVersionID, modelID, executionKey string, requestPayload any) (d.GatewayInvocation, error) {
	payload := struct {
		Tenant, Policy, Model string
		Request               any
	}{tenantID, policyVersionID, modelID, requestPayload}
	return r.bindInvocation(ctx, tenantID, executionKey, payload)
}

func (r *GatewayRuntimeRepository) bindInvocation(ctx context.Context, tenantID, executionKey string, payload any) (d.GatewayInvocation, error) {
	var out d.GatewayInvocation
	raw, err := json.Marshal(payload)
	if err != nil {
		return out, d.ErrInvalid
	}
	digest := sha256.Sum256(raw)
	hash := hex.EncodeToString(digest[:])
	err = r.manager.Within(ctx, func(tx context.Context) error {
		db, err := r.manager.Require(tx)
		if err != nil {
			return err
		}
		if err = db.Exec(`INSERT INTO llm_generation_invocations(tenant_id,operation_key,request_hash)
			VALUES(?,?,?) ON CONFLICT(tenant_id,operation_key) DO NOTHING`, tenantID, executionKey, hash).Error; err != nil {
			return err
		}
		var row struct {
			ID, RequestHash string
			RawResponse     []byte
			UsageRecordID   *string
		}
		q := db.Raw(`SELECT id,request_hash,response::text AS raw_response,usage_record_id FROM llm_generation_invocations
			WHERE tenant_id=? AND operation_key=? FOR UPDATE`, tenantID, executionKey).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return d.ErrNotFound
		}
		if row.RequestHash != hash {
			return d.ErrConflict
		}
		out.ID = row.ID
		if len(row.RawResponse) > 0 {
			out.RawResponse = append(json.RawMessage(nil), row.RawResponse...)
			var usage string
			q = db.Raw(`SELECT row_to_json(u)::text FROM llm_usage_records u WHERE tenant_id=? AND id=? AND invocation_id=?`, tenantID, row.UsageRecordID, row.ID).Scan(&usage)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return d.ErrBudgetState
			}
			if err = json.Unmarshal([]byte(usage), &out.Receipt); err != nil {
				return err
			}
		} else {
			// Recovery can settle an interrupted dispatch without a reusable model
			// response. Return its durable accounting receipt without dispatching
			// the operation again or treating its absent result as success.
			var usage string
			q = db.Raw(`SELECT row_to_json(u)::text FROM llm_usage_records u WHERE tenant_id=? AND invocation_id=? ORDER BY attempt DESC LIMIT 1`, tenantID, row.ID).Scan(&usage)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected == 1 {
				if err = json.Unmarshal([]byte(usage), &out.Receipt); err != nil {
					return err
				}
			}
		}
		return nil
	})
	return out, err
}

func (r *GatewayRuntimeRepository) SaveResult(ctx context.Context, tenant, invocation string, response d.TextGenerationResponse) error {
	if response.Receipt == nil || response.Receipt.InvocationID != invocation {
		return d.ErrInvalid
	}
	// Upstream reasoning is private and is never a replayable model result.
	response.Thinking = ""
	raw, err := json.Marshal(response)
	if err != nil {
		return err
	}
	return r.SaveRawResult(ctx, tenant, invocation, response.Receipt.ID, raw)
}

func (r *GatewayRuntimeRepository) SaveRawResult(ctx context.Context, tenantID, invocationID, usageRecordID string, responseJSON json.RawMessage) error {
	if strings.TrimSpace(tenantID) == "" || strings.TrimSpace(invocationID) == "" || strings.TrimSpace(usageRecordID) == "" || len(responseJSON) == 0 {
		return d.ErrInvalid
	}
	db, err := r.manager.Require(ctx)
	if err != nil {
		return err
	}
	q := db.Exec(`UPDATE llm_generation_invocations SET response=?::jsonb,usage_record_id=?,updated_at=clock_timestamp()
		WHERE tenant_id=? AND id=? AND response IS NULL`, string(responseJSON), usageRecordID, tenantID, invocationID)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return d.ErrConflict
	}
	return nil
}

func (r *GatewayRuntimeRepository) AdmissionRecovery(ctx context.Context, tenant string) (d.RecoverySnapshot, error) {
	var snapshot d.RecoverySnapshot
	db, err := r.manager.DB(ctx)
	if err != nil {
		return snapshot, err
	}
	var row struct{ Deadline *time.Time }
	// A lost Redis instance has also lost its 60-second RPM window. Completed
	// calls still participate in recovery until that window has elapsed.
	err = db.Raw(`SELECT max(GREATEST(dispatched_at+interval '60 seconds',
		CASE WHEN status='dispatched' THEN lease_until ELSE dispatched_at END)) AS deadline
		FROM llm_reservations WHERE tenant_id=? AND dispatched_at IS NOT NULL
		AND ((status='dispatched' AND lease_until>clock_timestamp()) OR dispatched_at+interval '60 seconds'>clock_timestamp())`, tenant).Scan(&row).Error
	if err != nil {
		return snapshot, err
	}
	if row.Deadline != nil {
		snapshot.Inflight = true
		snapshot.LatestDeadline = *row.Deadline
	}
	return snapshot, nil
}

func (r *GatewayRuntimeRepository) InvalidateCredential(ctx context.Context, tenant, key, version string) error {
	return r.manager.Within(ctx, func(tx context.Context) error {
		db, err := r.manager.Require(tx)
		if err != nil {
			return err
		}
		return db.Exec(`UPDATE llm_keys SET health='invalid',revision=revision+1,updated_at=clock_timestamp()
			WHERE tenant_id=? AND id=? AND secret_version=? AND health<>'invalid' AND deleted_at IS NULL`, tenant, key, version).Error
	})
}

// ResolveDispatch cannot pick another channel/key or fall back to process
// credentials. Both the PG dispatch and current secret version must match.
func (r *GatewayRuntimeRepository) ResolveDispatch(ctx context.Context, req d.TextGenerationRequest) (TenantChannelTarget, error) {
	dispatch := req.Dispatch
	if dispatch == nil {
		if ctxDispatch := d.GatewayDispatchFromContext(ctx); ctxDispatch != nil {
			dispatch = ctxDispatch
		}
	}
	if dispatch == nil {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	l := dispatch.Lease
	tenantID := req.TenantID
	if tenantID == "" {
		tenantID = l.TenantID
	}
	modelID := req.ModelID
	if modelID == "" {
		modelID = l.ModelID
	}
	db, err := r.manager.DB(ctx)
	if err != nil {
		return TenantChannelTarget{}, err
	}
	var row tenantChannelRow
	query := `SELECT c.id::text AS channel_id, k.id::text AS key_id, r.model_id::text AS model_id,
		c.base_url, c.provider_id, cm.upstream_model, m.upstream_name AS model_name,
		COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol) AS protocol,
		m.model_type,
		COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS capabilities_json,
		COALESCE(m.metadata, '{}'::jsonb)::text AS metadata_json,
		m.embedding_dimensions,
		COALESCE(array_to_json(m.supported_thinking_efforts), '[]'::json)::text AS thinking_efforts_json,
		k.secret_kind, k.secret_locator, k.secret_version, k.encrypted_secret
		FROM llm_reservations r
		JOIN llm_channels c ON c.tenant_id=r.tenant_id AND c.id=r.channel_id
		JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
		JOIN llm_keys k ON k.tenant_id=r.tenant_id AND k.id=r.key_id AND k.channel_id=c.id
		JOIN llm_channel_models cm ON cm.tenant_id=r.tenant_id AND cm.channel_id=r.channel_id AND cm.model_id=r.model_id
			AND (NULLIF(r.protocol, '') IS NULL OR COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol) = r.protocol)
		JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
		WHERE r.tenant_id=? AND r.id=? AND r.invocation_id=? AND r.model_id=?`
	args := []any{tenantID, dispatch.ReservationID, l.InvocationID, modelID}
	if strings.TrimSpace(req.PolicyVersionID) != "" {
		query += ` AND r.policy_version_id=?`
		args = append(args, req.PolicyVersionID)
	} else {
		query += ` AND r.policy_version_id IS NULL`
	}
	query += ` AND r.status='dispatched' AND r.lease_until>clock_timestamp() AND r.channel_id=? AND r.key_id=? AND k.secret_version=?
		AND EXISTS (
			SELECT 1 FROM llm_key_protocols kp
			WHERE kp.tenant_id=k.tenant_id AND kp.key_id=k.id AND kp.protocol = COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol)
		)
		AND (NOT EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id)
			OR EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id))
		AND cm.enabled AND cm.deleted_at IS NULL AND c.enabled AND c.deleted_at IS NULL
		AND m.enabled AND m.deleted_at IS NULL AND pr.enabled AND pr.deleted_at IS NULL
		AND k.enabled AND k.deleted_at IS NULL AND k.health<>'invalid'
		ORDER BY cm.priority ASC, COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol) ASC LIMIT 1`
	args = append(args, l.ChannelID, l.KeyID, l.KeyVersion)
	q := db.Raw(query, args...).Scan(&row)
	if q.Error != nil {
		return TenantChannelTarget{}, q.Error
	}
	if q.RowsAffected != 1 {
		return TenantChannelTarget{}, d.ErrPolicy
	}
	resolved, err := resolveTenantChannelRow(row)
	if err != nil {
		return TenantChannelTarget{}, err
	}
	resolved.TenantID = tenantID
	return resolved, nil
}

var _ d.GatewayRuntimeRepository = (*GatewayRuntimeRepository)(nil)
var _ d.RecoveryProbePort = (*GatewayRuntimeRepository)(nil)
var _ d.KeyHealthPort = (*GatewayRuntimeRepository)(nil)
