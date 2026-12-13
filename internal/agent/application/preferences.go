package application

import (
	"context"
	"strings"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"
)

func workspaceScopeKey(novelID string) string {
	nid := strings.TrimSpace(novelID)
	if nid == "" {
		return "global"
	}
	return "novel:" + nid
}

// ListCreatorAgentPreferences returns the authenticated creator's saved global per-agent defaults.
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

// GetCreatorPreferencesBundle returns both scope-specific and inherited global+novel creator preferences.
func (s *RunService) GetCreatorPreferencesBundle(ctx context.Context, p identity.Principal, novelID string) (d.CreatorPreferencesBundle, error) {
	nid := strings.TrimSpace(novelID)
	if nid != "" && !scope.ValidID(nid) {
		return d.CreatorPreferencesBundle{}, d.ErrValidationFailed(map[string]any{"reason": "invalid novel_id"})
	}
	if !uow.InTransaction(ctx) {
		var out d.CreatorPreferencesBundle
		err := s.manager.WithinReadSnapshot(ctx, func(tx context.Context) (err error) {
			out, err = s.GetCreatorPreferencesBundle(tx, p, nid)
			return err
		})
		return out, err
	}
	if err := s.AuthorizeCreator(p); err != nil {
		return d.CreatorPreferencesBundle{}, err
	}

	bundle := d.CreatorPreferencesBundle{
		NovelID:   nid,
		Items:     []d.CreatorAgentPreference{},
		Workspace: defaultWorkspacePrefs("global"),
	}
	if s.prefsRepo == nil {
		bundle.EffectiveItems = bundle.Items
		bundle.EffectiveWorkspace = bundle.Workspace
		return bundle, nil
	}

	globalItems, err := s.prefsRepo.ListCreatorAgentPreferences(ctx, p.TenantID, p.UserID)
	if err != nil {
		return d.CreatorPreferencesBundle{}, err
	}
	wsRepo, hasWS := s.prefsRepo.(d.CreatorWorkspacePreferenceRepository)
	if !hasWS {
		bundle.Items = globalItems
		bundle.EffectiveItems = globalItems
		bundle.EffectiveWorkspace = bundle.Workspace
		return bundle, nil
	}

	globalWS, err := wsRepo.GetCreatorWorkspacePreferences(ctx, p.TenantID, p.UserID, "global")
	if err != nil {
		return d.CreatorPreferencesBundle{}, err
	}
	effWS := mergeWorkspacePrefs(defaultWorkspacePrefs("global"), globalWS, nil)
	if nid == "" {
		if globalWS != nil {
			bundle.Workspace = *globalWS
		}
		bundle.Items = globalItems
		bundle.EffectiveItems = globalItems
		bundle.EffectiveWorkspace = effWS
		return bundle, nil
	}

	novelItems, err := wsRepo.ListCreatorNovelAgentPreferences(ctx, p.TenantID, p.UserID, nid)
	if err != nil {
		return d.CreatorPreferencesBundle{}, err
	}
	novelWS, err := wsRepo.GetCreatorWorkspacePreferences(ctx, p.TenantID, p.UserID, workspaceScopeKey(nid))
	if err != nil {
		return d.CreatorPreferencesBundle{}, err
	}
	if novelWS != nil {
		bundle.Workspace = *novelWS
	} else {
		bundle.Workspace = d.CreatorWorkspacePreferences{ScopeKey: workspaceScopeKey(nid)}
	}
	bundle.Items = novelItems
	bundle.EffectiveItems = mergeAgentPrefSlices(globalItems, novelItems)
	bundle.EffectiveWorkspace = mergeWorkspacePrefs(effWS, nil, novelWS)
	bundle.EffectiveWorkspace.ScopeKey = workspaceScopeKey(nid)
	return bundle, nil
}

// SaveCreatorAgentPreferences validates and persists per-agent global model/thinking defaults.
func (s *RunService) SaveCreatorAgentPreferences(ctx context.Context, p identity.Principal, items []d.CreatorAgentPreference) ([]d.CreatorAgentPreference, error) {
	bundle, err := s.SaveCreatorPreferencesBundle(ctx, p, "", items, nil)
	if err != nil {
		return nil, err
	}
	return bundle.Items, nil
}

// SaveCreatorPreferencesBundle validates and persists global or novel-scoped workspace and per-agent preferences.
func (s *RunService) SaveCreatorPreferencesBundle(
	ctx context.Context,
	p identity.Principal,
	novelID string,
	items []d.CreatorAgentPreference,
	workspace *d.CreatorWorkspacePreferences,
) (d.CreatorPreferencesBundle, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return d.CreatorPreferencesBundle{}, err
	}
	nid := strings.TrimSpace(novelID)
	if nid != "" && !scope.ValidID(nid) {
		return d.CreatorPreferencesBundle{}, d.ErrValidationFailed(map[string]any{"reason": "invalid novel_id"})
	}
	if s.prefsRepo == nil || s.govRepo == nil {
		return d.CreatorPreferencesBundle{}, d.ErrInvalidConfiguration(map[string]any{"reason": "creator preferences repository is unavailable"})
	}
	if len(items) > 64 {
		return d.CreatorPreferencesBundle{}, d.ErrValidationFailed(map[string]any{"reason": "too many preference items"})
	}

	normalized, err := s.normalizeAndValidateAgentPrefs(ctx, p.TenantID, items)
	if err != nil {
		return d.CreatorPreferencesBundle{}, err
	}

	var normalizedWS *d.CreatorWorkspacePreferences
	if workspace != nil {
		ws, wsErr := s.normalizeAndValidateWorkspacePrefs(ctx, p.TenantID, nid, *workspace)
		if wsErr != nil {
			return d.CreatorPreferencesBundle{}, wsErr
		}
		normalizedWS = &ws
	}

	if err := s.manager.Within(ctx, func(tx context.Context) error {
		for _, item := range normalized {
			def, _, gErr := s.govRepo.GetDefinition(tx, p.TenantID, item.DefinitionID)
			if gErr != nil {
				return gErr
			}
			if def == nil || def.DeletedAt != nil || !def.Enabled {
				return d.ErrInvalidConfiguration(map[string]any{"reason": "definition is not enabled"})
			}
		}
		wsRepo, hasWS := s.prefsRepo.(d.CreatorWorkspacePreferenceRepository)
		if nid == "" {
			if err := s.prefsRepo.ReplaceCreatorAgentPreferences(tx, p.TenantID, p.UserID, normalized); err != nil {
				return err
			}
		} else if hasWS {
			if err := wsRepo.ReplaceCreatorNovelAgentPreferences(tx, p.TenantID, p.UserID, nid, normalized); err != nil {
				return err
			}
		}
		if normalizedWS != nil && hasWS {
			if err := wsRepo.SaveCreatorWorkspacePreferences(tx, p.TenantID, p.UserID, *normalizedWS); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return d.CreatorPreferencesBundle{}, err
	}

	return s.GetCreatorPreferencesBundle(ctx, p, nid)
}

func (s *RunService) normalizeAndValidateAgentPrefs(ctx context.Context, tenantID string, items []d.CreatorAgentPreference) ([]d.CreatorAgentPreference, error) {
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
		if raw.Temperature != nil && (*raw.Temperature < 0 || *raw.Temperature > 2) {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "temperature must be between 0 and 2"})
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
		if s.modelValidator != nil && modelPtr != nil {
			if err := s.modelValidator.ValidateModelPreference(ctx, tenantID, *modelPtr, "llm", effort, tier); err != nil {
				return nil, err
			}
		}
		normalized = append(normalized, d.CreatorAgentPreference{
			DefinitionID:    defID,
			ModelID:         modelPtr,
			ThinkingEnabled: thinking,
			ReasoningEffort: effort,
			ServiceTier:     tier,
			Temperature:     raw.Temperature,
		})
	}
	return normalized, nil
}

func (s *RunService) normalizeAndValidateWorkspacePrefs(ctx context.Context, tenantID, novelID string, raw d.CreatorWorkspacePreferences) (d.CreatorWorkspacePreferences, error) {
	if !d.IsValidReasoningEffort(raw.ReasoningEffort) {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "invalid reasoning_effort"})
	}
	if !d.IsValidServiceTier(raw.ServiceTier) {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "invalid service_tier"})
	}
	if raw.Temperature != nil && (*raw.Temperature < 0 || *raw.Temperature > 2) {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "temperature must be between 0 and 2"})
	}
	if raw.MaxBudgetMicros != nil && *raw.MaxBudgetMicros < 0 {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "max_budget_micros must be non-negative"})
	}
	if raw.ChapterMinWords != nil && (*raw.ChapterMinWords < 200 || *raw.ChapterMinWords > 50000) {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "chapter_min_words must be between 200 and 50000"})
	}
	if raw.ChapterTargetWords != nil && (*raw.ChapterTargetWords < 300 || *raw.ChapterTargetWords > 80000) {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "chapter_target_words must be between 300 and 80000"})
	}
	if raw.ChapterMaxWords != nil && (*raw.ChapterMaxWords < 500 || *raw.ChapterMaxWords > 100000) {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "chapter_max_words must be between 500 and 100000"})
	}
	if raw.ChapterMinWords != nil && raw.ChapterMaxWords != nil && *raw.ChapterMinWords > *raw.ChapterMaxWords {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "chapter_min_words must be <= chapter_max_words"})
	}
	if raw.ChapterMinWords != nil && raw.ChapterTargetWords != nil && *raw.ChapterMinWords > *raw.ChapterTargetWords {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "chapter_min_words must be <= chapter_target_words"})
	}
	if raw.ChapterTargetWords != nil && raw.ChapterMaxWords != nil && *raw.ChapterTargetWords > *raw.ChapterMaxWords {
		return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "chapter_target_words must be <= chapter_max_words"})
	}
	if strings.TrimSpace(raw.ApprovalMode) != "" {
		if _, ok := d.NormalizeApprovalMode(strings.TrimSpace(raw.ApprovalMode)); !ok {
			return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "invalid approval_mode"})
		}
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

	var leadPtr, decPtr *string
	if raw.LeadModelID != nil && strings.TrimSpace(*raw.LeadModelID) != "" {
		mid := strings.TrimSpace(*raw.LeadModelID)
		if !scope.ValidID(mid) {
			return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "invalid lead_model_id"})
		}
		if s.modelValidator != nil {
			if err := s.modelValidator.ValidateModelPreference(ctx, tenantID, mid, "llm", effort, tier); err != nil {
				return d.CreatorWorkspacePreferences{}, err
			}
		}
		leadPtr = &mid
	}
	if raw.DecisionModelID != nil && strings.TrimSpace(*raw.DecisionModelID) != "" {
		mid := strings.TrimSpace(*raw.DecisionModelID)
		if !scope.ValidID(mid) {
			return d.CreatorWorkspacePreferences{}, d.ErrValidationFailed(map[string]any{"reason": "invalid decision_model_id"})
		}
		if s.modelValidator != nil {
			if err := s.modelValidator.ValidateModelPreference(ctx, tenantID, mid, "decision", "", ""); err != nil {
				// Allow general LLM models as fallback AI reviewers when no dedicated decision model is selected.
				if llmErr := s.modelValidator.ValidateModelPreference(ctx, tenantID, mid, "llm", "", ""); llmErr != nil {
					return d.CreatorWorkspacePreferences{}, err
				}
			}
		}
		decPtr = &mid
	}

	return d.CreatorWorkspacePreferences{
		ScopeKey:           workspaceScopeKey(novelID),
		LeadModelID:        leadPtr,
		DecisionModelID:    decPtr,
		ThinkingEnabled:    thinking,
		ReasoningEffort:    effort,
		ServiceTier:        tier,
		Temperature:        raw.Temperature,
		ApprovalMode:       strings.TrimSpace(raw.ApprovalMode),
		WebSearchEnabled:   raw.WebSearchEnabled,
		McpEnabled:         raw.McpEnabled,
		MaxBudgetMicros:    raw.MaxBudgetMicros,
		ChapterMinWords:    raw.ChapterMinWords,
		ChapterTargetWords: raw.ChapterTargetWords,
		ChapterMaxWords:    raw.ChapterMaxWords,
	}, nil
}

func defaultWorkspacePrefs(scopeKey string) d.CreatorWorkspacePreferences {
	tr := true
	minW := d.DefaultChapterMinWords
	targetW := d.DefaultChapterTargetWords
	maxW := d.DefaultChapterMaxWords
	return d.CreatorWorkspacePreferences{
		ScopeKey:           scopeKey,
		ApprovalMode:       string(d.ApprovalModeDecisionAuto),
		WebSearchEnabled:   &tr,
		McpEnabled:         &tr,
		ChapterMinWords:    &minW,
		ChapterTargetWords: &targetW,
		ChapterMaxWords:    &maxW,
	}
}

func mergeWorkspacePrefs(base d.CreatorWorkspacePreferences, global, novel *d.CreatorWorkspacePreferences) d.CreatorWorkspacePreferences {
	out := base
	apply := func(src *d.CreatorWorkspacePreferences) {
		if src == nil {
			return
		}
		if src.LeadModelID != nil {
			v := *src.LeadModelID
			out.LeadModelID = &v
		}
		if src.DecisionModelID != nil {
			v := *src.DecisionModelID
			out.DecisionModelID = &v
		}
		if src.ThinkingEnabled != nil {
			v := *src.ThinkingEnabled
			out.ThinkingEnabled = &v
		}
		if strings.TrimSpace(src.ReasoningEffort) != "" {
			out.ReasoningEffort = src.ReasoningEffort
		}
		if strings.TrimSpace(src.ServiceTier) != "" {
			out.ServiceTier = src.ServiceTier
		}
		if src.Temperature != nil {
			v := *src.Temperature
			out.Temperature = &v
		}
		if strings.TrimSpace(src.ApprovalMode) != "" {
			out.ApprovalMode = src.ApprovalMode
		}
		if src.WebSearchEnabled != nil {
			v := *src.WebSearchEnabled
			out.WebSearchEnabled = &v
		}
		if src.McpEnabled != nil {
			v := *src.McpEnabled
			out.McpEnabled = &v
		}
		if src.MaxBudgetMicros != nil {
			v := *src.MaxBudgetMicros
			out.MaxBudgetMicros = &v
		}
		if src.ChapterMinWords != nil {
			v := *src.ChapterMinWords
			out.ChapterMinWords = &v
		}
		if src.ChapterTargetWords != nil {
			v := *src.ChapterTargetWords
			out.ChapterTargetWords = &v
		}
		if src.ChapterMaxWords != nil {
			v := *src.ChapterMaxWords
			out.ChapterMaxWords = &v
		}
		if !src.UpdatedAt.IsZero() {
			out.UpdatedAt = src.UpdatedAt
		}
	}
	apply(global)
	apply(novel)
	if out.ChapterMinWords != nil && out.ChapterMaxWords != nil && *out.ChapterMinWords > *out.ChapterMaxWords {
		v := *out.ChapterMinWords
		out.ChapterMaxWords = &v
	}
	if out.ChapterTargetWords != nil {
		if out.ChapterMinWords != nil && *out.ChapterTargetWords < *out.ChapterMinWords {
			v := *out.ChapterMinWords
			out.ChapterTargetWords = &v
		}
		if out.ChapterMaxWords != nil && *out.ChapterTargetWords > *out.ChapterMaxWords {
			v := *out.ChapterMaxWords
			out.ChapterTargetWords = &v
		}
	}
	return out
}

func mergeAgentPrefSlices(global, novel []d.CreatorAgentPreference) []d.CreatorAgentPreference {
	byDef := make(map[string]d.CreatorAgentPreference, len(global)+len(novel))
	order := make([]string, 0, len(global)+len(novel))
	for _, g := range global {
		byDef[g.DefinitionID] = g
		order = append(order, g.DefinitionID)
	}
	for _, n := range novel {
		if _, ok := byDef[n.DefinitionID]; !ok {
			order = append(order, n.DefinitionID)
		}
		byDef[n.DefinitionID] = n
	}
	out := make([]d.CreatorAgentPreference, 0, len(order))
	for _, id := range order {
		out = append(out, byDef[id])
	}
	return out
}

func (s *RunService) loadCreatorPreferencesMap(ctx context.Context, tenantID, ownerUserID string, novelID ...string) map[string]d.CreatorAgentPreference {
	out := make(map[string]d.CreatorAgentPreference)
	if s == nil || s.prefsRepo == nil || strings.TrimSpace(ownerUserID) == "" {
		return out
	}
	items, err := s.prefsRepo.ListCreatorAgentPreferences(ctx, tenantID, ownerUserID)
	if err == nil {
		for _, item := range items {
			out[item.DefinitionID] = item
		}
	}
	if len(novelID) > 0 && scope.ValidID(strings.TrimSpace(novelID[0])) {
		if wsRepo, ok := s.prefsRepo.(d.CreatorWorkspacePreferenceRepository); ok {
			if novelItems, nErr := wsRepo.ListCreatorNovelAgentPreferences(ctx, tenantID, ownerUserID, strings.TrimSpace(novelID[0])); nErr == nil {
				for _, item := range novelItems {
					out[item.DefinitionID] = item
				}
			}
		}
	}
	return out
}

func (s *RunService) loadEffectiveWorkspacePreferences(ctx context.Context, tenantID, ownerUserID, novelID string) d.CreatorWorkspacePreferences {
	eff := defaultWorkspacePrefs("global")
	if s == nil || s.prefsRepo == nil || strings.TrimSpace(ownerUserID) == "" {
		return eff
	}
	wsRepo, ok := s.prefsRepo.(d.CreatorWorkspacePreferenceRepository)
	if !ok {
		return eff
	}
	globalWS, err := wsRepo.GetCreatorWorkspacePreferences(ctx, tenantID, ownerUserID, "global")
	if err == nil {
		eff = mergeWorkspacePrefs(eff, globalWS, nil)
	}
	if nid := strings.TrimSpace(novelID); scope.ValidID(nid) {
		novelWS, nErr := wsRepo.GetCreatorWorkspacePreferences(ctx, tenantID, ownerUserID, workspaceScopeKey(nid))
		if nErr == nil {
			eff = mergeWorkspacePrefs(eff, nil, novelWS)
		}
	}
	return eff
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

	// 4. Temperature resolution: per-run override > saved creator preference > run default
	switch {
	case override != nil && override.Temperature != nil:
		t := *override.Temperature
		cp.Temperature = &t
	case saved != nil && saved.Temperature != nil:
		t := *saved.Temperature
		cp.Temperature = &t
	case in.Temperature != nil:
		t := *in.Temperature
		cp.Temperature = &t
	}

	return cp
}
