package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"
)

// RouteSimulator evaluates live DB policy/model/channel/key bindings and breaker states without invoking upstreams.
type RouteSimulator struct {
	manager       *uow.Manager
	breakerSource func() []d.ChannelBreakerSnapshot
}

func NewRouteSimulator(manager *uow.Manager, breakerSource func() []d.ChannelBreakerSnapshot) *RouteSimulator {
	return &RouteSimulator{manager: manager, breakerSource: breakerSource}
}

func (s *RouteSimulator) SimulateRoute(ctx context.Context, tenantID string, input d.RouteSimulateInput) (d.RouteSimulateResult, error) {
	if s == nil || s.manager == nil || !scope.ValidID(tenantID) {
		return d.RouteSimulateResult{}, d.ErrInvalid
	}
	db, err := s.manager.DB(ctx)
	if err != nil {
		return d.RouteSimulateResult{}, err
	}

	result := d.RouteSimulateResult{
		TaskKey:              strings.TrimSpace(input.TaskKey),
		PolicyVersionID:      strings.TrimSpace(input.PolicyVersionID),
		RequiredCapabilities: slices.Clone(input.RequiredCapabilities),
		Candidates:           []d.RouteCandidateView{},
	}

	type modelTarget struct {
		id   string
		role string
	}
	var targets []modelTarget

	if result.PolicyVersionID != "" || result.TaskKey != "" {
		if result.PolicyVersionID != "" && !scope.ValidID(result.PolicyVersionID) {
			return result, d.ErrInvalid
		}
		var polRow struct {
			PolicyID         string
			VersionID        string
			TaskKey          string
			Enabled          bool
			PrimaryModelID   string
			FallbackJSON     string
			RequiredCapsJSON string
		}
		query := `SELECT p.id::text AS policy_id, v.id::text AS version_id, p.task_key, p.enabled,
				v.primary_model_id::text AS primary_model_id,
				COALESCE(array_to_json(v.fallback_model_ids), '[]'::json)::text AS fallback_json,
				COALESCE(array_to_json(v.required_capabilities), '[]'::json)::text AS required_caps_json
			FROM llm_task_policy_versions v
			JOIN llm_task_policies p ON p.tenant_id=v.tenant_id AND p.id=v.policy_id
			WHERE v.tenant_id=? AND p.deleted_at IS NULL`
		var args []any
		args = append(args, tenantID)
		if result.PolicyVersionID != "" {
			query += " AND v.id=?"
			args = append(args, result.PolicyVersionID)
		} else {
			query += " AND p.task_key=? AND v.id=p.current_version_id"
			args = append(args, result.TaskKey)
		}
		res := db.Raw(query, args...).Scan(&polRow)
		if res.Error != nil {
			return result, res.Error
		}
		if res.RowsAffected != 1 {
			return result, d.ErrNotFound
		}
		enabled := polRow.Enabled
		result.PolicyID = polRow.PolicyID
		result.PolicyVersionID = polRow.VersionID
		result.TaskKey = polRow.TaskKey
		result.PolicyEnabled = &enabled
		result.PrimaryModelID = polRow.PrimaryModelID

		var fallbacks []string
		_ = json.Unmarshal([]byte(polRow.FallbackJSON), &fallbacks)
		result.FallbackModelIDs = fallbacks

		var polCaps []string
		_ = json.Unmarshal([]byte(polRow.RequiredCapsJSON), &polCaps)
		if len(result.RequiredCapabilities) == 0 {
			result.RequiredCapabilities = polCaps
		} else {
			for _, c := range polCaps {
				if !slices.Contains(result.RequiredCapabilities, c) {
					result.RequiredCapabilities = append(result.RequiredCapabilities, c)
				}
			}
		}

		if !polRow.Enabled {
			result.Warnings = append(result.Warnings, "task policy is currently disabled")
		}
		if strings.TrimSpace(input.ModelID) != "" {
			if !scope.ValidID(input.ModelID) {
				return result, d.ErrInvalid
			}
			targets = append(targets, modelTarget{id: strings.TrimSpace(input.ModelID), role: "direct"})
		} else {
			targets = append(targets, modelTarget{id: polRow.PrimaryModelID, role: "primary"})
			for _, fb := range fallbacks {
				if strings.TrimSpace(fb) != "" {
					targets = append(targets, modelTarget{id: fb, role: "fallback"})
				}
			}
		}
	} else {
		mid := strings.TrimSpace(input.ModelID)
		if !scope.ValidID(mid) {
			return result, errors.New("llm route simulate: task_key, policy_version_id, or model_id required")
		}
		targets = append(targets, modelTarget{id: mid, role: "direct"})
	}

	openChannelBreakers := map[string]bool{}
	if s.breakerSource != nil {
		for _, snap := range s.breakerSource() {
			if snap.Keys > 0 && snap.OpenKeys >= snap.Keys {
				openChannelBreakers[snap.Channel] = true
			}
		}
	}

	for _, t := range targets {
		var mRow struct {
			ID          string
			Name        string
			Enabled     bool
			ProvEnabled bool
			CapsJSON    string
		}
		mRes := db.Raw(`SELECT m.id::text AS id, m.upstream_name AS name, m.enabled,
				pr.enabled AS prov_enabled,
				COALESCE(array_to_json(m.capabilities), '[]'::json)::text AS caps_json
			FROM llm_models m
			JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
			WHERE m.tenant_id=? AND m.id=? AND m.deleted_at IS NULL AND pr.deleted_at IS NULL`,
			tenantID, t.id).Scan(&mRow)
		if mRes.Error != nil {
			return result, mRes.Error
		}
		if mRes.RowsAffected != 1 {
			result.Warnings = append(result.Warnings, "model "+t.id+" not found")
			continue
		}
		var modelCaps []string
		_ = json.Unmarshal([]byte(mRow.CapsJSON), &modelCaps)
		missingCaps := hasAllCapabilities(modelCaps, result.RequiredCapabilities)

		var rows []struct {
			ChannelID     string
			ChannelName   string
			ChannelOn     bool
			BindingOn     bool
			Protocol      string
			UpstreamModel string
			Priority      int
			Weight        int
			ChannelRPM    int
			ChannelConc   int
			KeyID         *string
			KeyHealth     *string
			KeyWeight     *int
			KeyEnabled    *bool
			HasFP         bool
		}
		q := db.Raw(`SELECT c.id::text AS channel_id, c.title AS channel_name, c.enabled AS channel_on,
				cm.enabled AS binding_on, COALESCE(NULLIF(c.protocol,''), pr.protocol) AS protocol,
				COALESCE(NULLIF(btrim(cm.upstream_model),''), m.upstream_name) AS upstream_model,
				cm.priority, cm.weight, c.rpm AS channel_rpm, c.concurrency AS channel_conc,
				k.id::text AS key_id, k.health AS key_health, k.weight AS key_weight, k.enabled AS key_enabled,
				(k.fingerprint IS NOT NULL) AS has_fp
			FROM llm_channel_models cm
			JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
			JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
			JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
			LEFT JOIN llm_keys k ON k.tenant_id=c.tenant_id AND k.channel_id=c.id AND k.deleted_at IS NULL
			WHERE cm.tenant_id=? AND cm.model_id=? AND cm.deleted_at IS NULL AND c.deleted_at IS NULL
			ORDER BY cm.priority ASC, cm.weight DESC, COALESCE(k.weight, 0) DESC, c.id ASC`,
			tenantID, t.id).Scan(&rows)
		if q.Error != nil {
			return result, q.Error
		}
		if len(rows) == 0 {
			result.Warnings = append(result.Warnings, "model "+mRow.Name+" has no bound channels")
			continue
		}
		for _, r := range rows {
			cand := d.RouteCandidateView{
				ModelID:       mRow.ID,
				ModelName:     mRow.Name,
				Role:          t.role,
				ChannelID:     r.ChannelID,
				ChannelName:   r.ChannelName,
				Protocol:      strings.ToLower(strings.TrimSpace(r.Protocol)),
				UpstreamModel: r.UpstreamModel,
				Priority:      r.Priority,
				Weight:        r.Weight,
				RPM:           r.ChannelRPM,
				Concurrency:   r.ChannelConc,
				BreakerOpen:   openChannelBreakers[r.ChannelID],
			}
			if r.KeyID != nil {
				cand.KeyID = *r.KeyID
			}
			if r.KeyHealth != nil {
				cand.KeyHealth = *r.KeyHealth
			}
			if r.KeyWeight != nil {
				cand.KeyWeight = *r.KeyWeight
			}
			cand.SkipReason = evaluateRouteSkipReason(result.PolicyEnabled, mRow.Enabled, mRow.ProvEnabled, missingCaps, r.BindingOn, r.ChannelOn, cand.Protocol, r.KeyID != nil, r.KeyEnabled, cand.KeyHealth, r.HasFP, cand.BreakerOpen)
			cand.Eligible = cand.SkipReason == ""
			if cand.Eligible && result.SelectedRoute == nil {
				selected := cand
				result.SelectedRoute = &selected
			}
			result.Candidates = append(result.Candidates, cand)
		}
	}
	if result.SelectedRoute == nil {
		result.Warnings = append(result.Warnings, "no eligible route matched current policy and channel constraints")
	}
	return result, nil
}

func hasAllCapabilities(modelCaps, required []string) bool {
	for _, req := range required {
		if !slices.Contains(modelCaps, req) {
			return false
		}
	}
	return true
}

func evaluateRouteSkipReason(policyEnabled *bool, modelOn, provOn, hasCaps, bindingOn, channelOn bool, protocol string, hasKey bool, keyOn *bool, keyHealth string, hasFP, breakerOpen bool) string {
	switch {
	case policyEnabled != nil && !*policyEnabled:
		return "policy_disabled"
	case !provOn:
		return "provider_disabled"
	case !modelOn:
		return "model_disabled"
	case !hasCaps:
		return "missing_required_capabilities"
	case !bindingOn:
		return "channel_model_disabled"
	case !channelOn:
		return "channel_disabled"
	case !d.IsValidChannelProtocol(protocol):
		return "invalid_channel_protocol"
	case !hasKey:
		return "no_channel_key"
	case keyOn == nil || !*keyOn:
		return "key_disabled"
	case !hasFP:
		return "key_missing_fingerprint"
	case keyHealth == "invalid":
		return "key_invalid"
	case breakerOpen:
		return "channel_breaker_open"
	default:
		return ""
	}
}
