package infrastructure

import (
	"context"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

type creatorPreferenceRow struct {
	DefinitionID    string    `gorm:"column:definition_id"`
	ModelID         *string   `gorm:"column:model_id"`
	ThinkingEnabled *bool     `gorm:"column:thinking_enabled"`
	ReasoningEffort string    `gorm:"column:reasoning_effort"`
	ServiceTier     string    `gorm:"column:service_tier"`
	Temperature     *float64  `gorm:"column:temperature"`
	UpdatedAt       time.Time `gorm:"column:updated_at"`
}

type creatorWorkspacePreferenceRow struct {
	ScopeKey           string    `gorm:"column:scope_key"`
	LeadModelID        *string   `gorm:"column:lead_model_id"`
	DecisionModelID    *string   `gorm:"column:decision_model_id"`
	ThinkingEnabled    *bool     `gorm:"column:thinking_enabled"`
	ReasoningEffort    string    `gorm:"column:reasoning_effort"`
	ServiceTier        string    `gorm:"column:service_tier"`
	Temperature        *float64  `gorm:"column:temperature"`
	ApprovalMode       string    `gorm:"column:approval_mode"`
	WebSearchEnabled   bool      `gorm:"column:web_search_enabled"`
	McpEnabled         bool      `gorm:"column:mcp_enabled"`
	MaxBudgetMicros    *int64    `gorm:"column:max_budget_micros"`
	ChapterMinWords    *int      `gorm:"column:chapter_min_words"`
	ChapterTargetWords *int      `gorm:"column:chapter_target_words"`
	ChapterMaxWords    *int      `gorm:"column:chapter_max_words"`
	UpdatedAt          time.Time `gorm:"column:updated_at"`
}

// ListCreatorAgentPreferences returns all stored agent default model/thinking preferences for one creator.
func (r *Repository) ListCreatorAgentPreferences(ctx context.Context, tenantID, ownerUserID string) ([]d.CreatorAgentPreference, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}

	var rows []creatorPreferenceRow
	if err := db.Raw(`
		SELECT p.definition_id::text AS definition_id, p.model_id::text AS model_id,
		       p.thinking_enabled, p.reasoning_effort, p.service_tier, p.temperature, p.updated_at
		FROM agent_creator_preferences p
		JOIN agent_definitions def ON def.tenant_id = p.tenant_id AND def.id = p.definition_id
		WHERE p.tenant_id = ? AND p.owner_user_id = ? AND def.deleted_at IS NULL
		ORDER BY p.updated_at DESC, p.definition_id ASC
	`, tenantID, ownerUserID).Scan(&rows).Error; err != nil {
		return nil, err
	}

	return mapCreatorPreferenceRows(rows), nil
}

// ReplaceCreatorAgentPreferences atomically replaces the creator's saved agent default preferences.
func (r *Repository) ReplaceCreatorAgentPreferences(ctx context.Context, tenantID, ownerUserID string, items []d.CreatorAgentPreference) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	if err := db.Exec(`
		DELETE FROM agent_creator_preferences
		WHERE tenant_id = ? AND owner_user_id = ?
	`, tenantID, ownerUserID).Error; err != nil {
		return err
	}

	now := time.Now().UTC()
	for _, item := range items {
		effort := strings.ToLower(strings.TrimSpace(item.ReasoningEffort))
		tier := strings.ToLower(strings.TrimSpace(item.ServiceTier))
		var modelID *string
		if item.ModelID != nil && strings.TrimSpace(*item.ModelID) != "" {
			v := strings.TrimSpace(*item.ModelID)
			modelID = &v
		}
		if modelID == nil && effort == "" && tier == "" && item.ThinkingEnabled == nil && item.Temperature == nil {
			continue
		}
		if err := db.Exec(`
			INSERT INTO agent_creator_preferences (
				id, tenant_id, owner_user_id, definition_id, model_id,
				thinking_enabled, reasoning_effort, service_tier, temperature, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (tenant_id, owner_user_id, definition_id) DO UPDATE SET
				model_id = EXCLUDED.model_id,
				thinking_enabled = EXCLUDED.thinking_enabled,
				reasoning_effort = EXCLUDED.reasoning_effort,
				service_tier = EXCLUDED.service_tier,
				temperature = EXCLUDED.temperature,
				updated_at = EXCLUDED.updated_at
		`, uuid.NewString(), tenantID, ownerUserID, item.DefinitionID, modelID, item.ThinkingEnabled, effort, tier, item.Temperature, now, now).Error; err != nil {
			return err
		}
	}
	return nil
}

// ListCreatorNovelAgentPreferences returns novel-scoped agent overrides for one creator.
func (r *Repository) ListCreatorNovelAgentPreferences(ctx context.Context, tenantID, ownerUserID, novelID string) ([]d.CreatorAgentPreference, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var rows []creatorPreferenceRow
	if err := db.Raw(`
		SELECT p.definition_id::text AS definition_id, p.model_id::text AS model_id,
		       p.thinking_enabled, p.reasoning_effort, p.service_tier, p.temperature, p.updated_at
		FROM agent_creator_novel_agent_prefs p
		JOIN agent_definitions def ON def.tenant_id = p.tenant_id AND def.id = p.definition_id
		WHERE p.tenant_id = ? AND p.owner_user_id = ? AND p.novel_id = ? AND def.deleted_at IS NULL
		ORDER BY p.updated_at DESC, p.definition_id ASC
	`, tenantID, ownerUserID, novelID).Scan(&rows).Error; err != nil {
		return nil, err
	}
	return mapCreatorPreferenceRows(rows), nil
}

// ReplaceCreatorNovelAgentPreferences replaces novel-scoped agent overrides for one creator.
func (r *Repository) ReplaceCreatorNovelAgentPreferences(ctx context.Context, tenantID, ownerUserID, novelID string, items []d.CreatorAgentPreference) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	if err := db.Exec(`
		DELETE FROM agent_creator_novel_agent_prefs
		WHERE tenant_id = ? AND owner_user_id = ? AND novel_id = ?
	`, tenantID, ownerUserID, novelID).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, item := range items {
		effort := strings.ToLower(strings.TrimSpace(item.ReasoningEffort))
		tier := strings.ToLower(strings.TrimSpace(item.ServiceTier))
		var modelID *string
		if item.ModelID != nil && strings.TrimSpace(*item.ModelID) != "" {
			v := strings.TrimSpace(*item.ModelID)
			modelID = &v
		}
		if modelID == nil && effort == "" && tier == "" && item.ThinkingEnabled == nil && item.Temperature == nil {
			continue
		}
		if err := db.Exec(`
			INSERT INTO agent_creator_novel_agent_prefs (
				id, tenant_id, owner_user_id, novel_id, definition_id, model_id,
				thinking_enabled, reasoning_effort, service_tier, temperature, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (tenant_id, owner_user_id, novel_id, definition_id) DO UPDATE SET
				model_id = EXCLUDED.model_id,
				thinking_enabled = EXCLUDED.thinking_enabled,
				reasoning_effort = EXCLUDED.reasoning_effort,
				service_tier = EXCLUDED.service_tier,
				temperature = EXCLUDED.temperature,
				updated_at = EXCLUDED.updated_at
		`, uuid.NewString(), tenantID, ownerUserID, novelID, item.DefinitionID, modelID, item.ThinkingEnabled, effort, tier, item.Temperature, now).Error; err != nil {
			return err
		}
	}
	return nil
}

// GetCreatorWorkspacePreferences returns global or novel-scoped workspace preferences for one creator.
func (r *Repository) GetCreatorWorkspacePreferences(ctx context.Context, tenantID, ownerUserID, scopeKey string) (*d.CreatorWorkspacePreferences, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, err
	}
	var row creatorWorkspacePreferenceRow
	q := db.Raw(`
		SELECT scope_key, lead_model_id::text AS lead_model_id, decision_model_id::text AS decision_model_id,
		       thinking_enabled, reasoning_effort, service_tier, temperature, approval_mode,
		       web_search_enabled, mcp_enabled, max_budget_micros,
		       chapter_min_words, chapter_target_words, chapter_max_words, updated_at
		FROM agent_creator_workspace_prefs
		WHERE tenant_id = ? AND owner_user_id = ? AND scope_key = ?
	`, tenantID, ownerUserID, scopeKey).Scan(&row)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected != 1 {
		return nil, nil
	}
	web := row.WebSearchEnabled
	mcp := row.McpEnabled
	return &d.CreatorWorkspacePreferences{
		ScopeKey:           row.ScopeKey,
		LeadModelID:        row.LeadModelID,
		DecisionModelID:    row.DecisionModelID,
		ThinkingEnabled:    row.ThinkingEnabled,
		ReasoningEffort:    row.ReasoningEffort,
		ServiceTier:        row.ServiceTier,
		Temperature:        row.Temperature,
		ApprovalMode:       row.ApprovalMode,
		WebSearchEnabled:   &web,
		McpEnabled:         &mcp,
		MaxBudgetMicros:    row.MaxBudgetMicros,
		ChapterMinWords:    row.ChapterMinWords,
		ChapterTargetWords: row.ChapterTargetWords,
		ChapterMaxWords:    row.ChapterMaxWords,
		UpdatedAt:          row.UpdatedAt,
	}, nil
}

// SaveCreatorWorkspacePreferences upserts global or novel-scoped workspace preferences.
func (r *Repository) SaveCreatorWorkspacePreferences(ctx context.Context, tenantID, ownerUserID string, prefs d.CreatorWorkspacePreferences) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}
	web := true
	if prefs.WebSearchEnabled != nil {
		web = *prefs.WebSearchEnabled
	}
	mcp := true
	if prefs.McpEnabled != nil {
		mcp = *prefs.McpEnabled
	}
	now := time.Now().UTC()
	return db.Exec(`
		INSERT INTO agent_creator_workspace_prefs (
			tenant_id, owner_user_id, scope_key, lead_model_id, decision_model_id,
			thinking_enabled, reasoning_effort, service_tier, temperature, approval_mode,
			web_search_enabled, mcp_enabled, max_budget_micros,
			chapter_min_words, chapter_target_words, chapter_max_words, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (tenant_id, owner_user_id, scope_key) DO UPDATE SET
			lead_model_id = EXCLUDED.lead_model_id,
			decision_model_id = EXCLUDED.decision_model_id,
			thinking_enabled = EXCLUDED.thinking_enabled,
			reasoning_effort = EXCLUDED.reasoning_effort,
			service_tier = EXCLUDED.service_tier,
			temperature = EXCLUDED.temperature,
			approval_mode = EXCLUDED.approval_mode,
			web_search_enabled = EXCLUDED.web_search_enabled,
			mcp_enabled = EXCLUDED.mcp_enabled,
			max_budget_micros = EXCLUDED.max_budget_micros,
			chapter_min_words = EXCLUDED.chapter_min_words,
			chapter_target_words = EXCLUDED.chapter_target_words,
			chapter_max_words = EXCLUDED.chapter_max_words,
			updated_at = EXCLUDED.updated_at
	`, tenantID, ownerUserID, prefs.ScopeKey, prefs.LeadModelID, prefs.DecisionModelID,
		prefs.ThinkingEnabled, prefs.ReasoningEffort, prefs.ServiceTier, prefs.Temperature,
		prefs.ApprovalMode, web, mcp, prefs.MaxBudgetMicros,
		prefs.ChapterMinWords, prefs.ChapterTargetWords, prefs.ChapterMaxWords, now).Error
}

func mapCreatorPreferenceRows(rows []creatorPreferenceRow) []d.CreatorAgentPreference {
	items := make([]d.CreatorAgentPreference, 0, len(rows))
	for _, row := range rows {
		items = append(items, d.CreatorAgentPreference{
			DefinitionID:    row.DefinitionID,
			ModelID:         row.ModelID,
			ThinkingEnabled: row.ThinkingEnabled,
			ReasoningEffort: row.ReasoningEffort,
			ServiceTier:     row.ServiceTier,
			Temperature:     row.Temperature,
			UpdatedAt:       row.UpdatedAt,
		})
	}
	return items
}
