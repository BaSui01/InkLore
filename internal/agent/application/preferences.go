package application

import (
	"context"
	"strings"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"
)

// ListCreatorAgentPreferences returns the authenticated creator's saved per-agent model and thinking defaults.
func (s *RunService) ListCreatorAgentPreferences(ctx context.Context, p identity.Principal) ([]d.CreatorAgentPreference, error) {
	if !uow.InTransaction(ctx) {
		var items []d.CreatorAgentPreference
		err := s.manager.WithinReadSnapshot(ctx, func(tx context.Context) (err error) {
			items, err = s.ListCreatorAgentPreferences(tx, p)
			return err
		})
		return items, err
	}
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}
	if s.prefsRepo == nil {
		return []d.CreatorAgentPreference{}, nil
	}
	return s.prefsRepo.ListCreatorAgentPreferences(ctx, p.TenantID, p.UserID)
}

// SaveCreatorAgentPreferences validates and persists per-agent model and thinking defaults for the authenticated creator.
func (s *RunService) SaveCreatorAgentPreferences(ctx context.Context, p identity.Principal, items []d.CreatorAgentPreference) ([]d.CreatorAgentPreference, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}
	if s.prefsRepo == nil || s.govRepo == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "creator preferences repository is unavailable"})
	}
	if len(items) > 64 {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "too many preference items"})
	}

	normalized := make([]d.CreatorAgentPreference, 0, len(items))
	seenDefs := make(map[string]struct{}, len(items))
	for _, raw := range items {
		defID := strings.TrimSpace(raw.DefinitionID)
		if !scope.ValidID(defID) {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid definition_id"})
		}
		if _, dup := seenDefs[defID]; dup {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "duplicate definition_id"})
		}
		seenDefs[defID] = struct{}{}

		if !d.IsValidReasoningEffort(raw.ReasoningEffort) {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid reasoning_effort"})
		}
		if !d.IsValidServiceTier(raw.ServiceTier) {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid service_tier"})
		}
		var modelPtr *string
		if raw.ModelID != nil && strings.TrimSpace(*raw.ModelID) != "" {
			mid := strings.TrimSpace(*raw.ModelID)
			if !scope.ValidID(mid) {
				return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid model_id"})
			}
			modelPtr = &mid
		}
		effort := strings.ToLower(strings.TrimSpace(raw.ReasoningEffort))
		tier := strings.ToLower(strings.TrimSpace(raw.ServiceTier))
		thinking := raw.ThinkingEnabled
		if effort == "off" {
			f := false
			thinking = &f
		} else if effort != "" && thinking == nil {
			tr := true
			thinking = &tr
		}
		normalized = append(normalized, d.CreatorAgentPreference{
			DefinitionID:    defID,
			ModelID:         modelPtr,
			ThinkingEnabled: thinking,
			ReasoningEffort: effort,
			ServiceTier:     tier,
		})
	}

	var saved []d.CreatorAgentPreference
	if err := s.manager.Within(ctx, func(tx context.Context) error {
		for _, item := range normalized {
			def, _, err := s.govRepo.GetDefinition(tx, p.TenantID, item.DefinitionID)
			if err != nil {
				return err
			}
			if def == nil || def.DeletedAt != nil || !def.Enabled {
				return d.ErrInvalidConfiguration(map[string]any{"reason": "definition is not enabled"})
			}
		}
		if err := s.prefsRepo.ReplaceCreatorAgentPreferences(tx, p.TenantID, p.UserID, normalized); err != nil {
			return err
		}
		var err error
		saved, err = s.prefsRepo.ListCreatorAgentPreferences(tx, p.TenantID, p.UserID)
		return err
	}); err != nil {
		return nil, err
	}
	return saved, nil
}

func (s *RunService) loadCreatorPreferencesMap(ctx context.Context, tenantID, ownerUserID string) map[string]d.CreatorAgentPreference {
	out := make(map[string]d.CreatorAgentPreference)
	if s == nil || s.prefsRepo == nil || strings.TrimSpace(ownerUserID) == "" {
		return out
	}
	items, err := s.prefsRepo.ListCreatorAgentPreferences(ctx, tenantID, ownerUserID)
	if err != nil {
		return out
	}
	for _, item := range items {
		out[item.DefinitionID] = item
	}
	return out
}

func resolveNodeCheckpointConfig(
	defID string,
	defKey string,
	nodeKey string,
	in d.CreateRunInput,
	savedPrefs map[string]d.CreatorAgentPreference,
) nodeCheckpoint {
	cp := nodeCheckpoint{
		DefinitionID:  defID,
		DefinitionKey: defKey,
	}

	var override *d.AgentModelOverride
	for _, candidateKey := range []string{defID, defKey, nodeKey} {
		if candidateKey == "" {
			continue
		}
		if ov, ok := in.AgentOverrides[candidateKey]; ok {
			copyOv := ov
			override = &copyOv
			break
		}
	}

	var saved *d.CreatorAgentPreference
	if defID != "" {
		if pref, ok := savedPrefs[defID]; ok {
			copyPref := pref
			saved = &copyPref
		}
	}

	// 1. Model resolution: per-run agent_overrides > saved creator preference > run default model
	if override != nil && override.ModelID != nil && strings.TrimSpace(*override.ModelID) != "" {
		cp.UserModel = strings.TrimSpace(*override.ModelID)
	} else if saved != nil && saved.ModelID != nil && strings.TrimSpace(*saved.ModelID) != "" {
		cp.UserModel = strings.TrimSpace(*saved.ModelID)
	} else if in.ModelID != nil && strings.TrimSpace(*in.ModelID) != "" {
		cp.UserModel = strings.TrimSpace(*in.ModelID)
	} else if in.ModelKey != nil && strings.TrimSpace(*in.ModelKey) != "" {
		cp.UserModel = strings.TrimSpace(*in.ModelKey)
	}

	// 2. Thinking resolution: per-run agent_overrides > saved creator preference > run default
	switch {
	case override != nil && (strings.TrimSpace(override.ReasoningEffort) != "" || override.ThinkingEnabled != nil):
		cp.ReasoningEffort = strings.ToLower(strings.TrimSpace(override.ReasoningEffort))
		cp.ThinkingEnabled = override.ThinkingEnabled
	case saved != nil && (strings.TrimSpace(saved.ReasoningEffort) != "" || saved.ThinkingEnabled != nil):
		cp.ReasoningEffort = strings.ToLower(strings.TrimSpace(saved.ReasoningEffort))
		cp.ThinkingEnabled = saved.ThinkingEnabled
	default:
		cp.ReasoningEffort = strings.ToLower(strings.TrimSpace(in.ReasoningEffort))
		cp.ThinkingEnabled = in.ThinkingEnabled
	}
	if cp.ReasoningEffort == "off" {
		f := false
		cp.ThinkingEnabled = &f
	} else if cp.ReasoningEffort != "" && cp.ThinkingEnabled == nil {
		tr := true
		cp.ThinkingEnabled = &tr
	}

	// 3. Service tier & fast mode resolution
	var tier string
	var fastSpecified *bool
	switch {
	case override != nil && (strings.TrimSpace(override.ServiceTier) != "" || override.FastMode != nil):
		tier = strings.ToLower(strings.TrimSpace(override.ServiceTier))
		fastSpecified = override.FastMode
	case saved != nil && strings.TrimSpace(saved.ServiceTier) != "":
		tier = strings.ToLower(strings.TrimSpace(saved.ServiceTier))
	default:
		tier = strings.ToLower(strings.TrimSpace(in.ServiceTier))
		if in.FastMode {
			tr := true
			fastSpecified = &tr
		}
	}
	cp.ServiceTier = tier
	if fastSpecified != nil {
		cp.FastMode = *fastSpecified
	} else {
		cp.FastMode = tier == "fast" || tier == "ultrafast"
	}

	return cp
}
