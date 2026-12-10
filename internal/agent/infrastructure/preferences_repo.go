package infrastructure

import (
	d "InkLore/internal/agent/domain"
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
)

type creatorPreferenceRow struct {
	DefinitionID    string    `gorm:"column:definition_id"`
	ModelID         *string   `gorm:"column:model_id"`
	ThinkingEnabled *bool     `gorm:"column:thinking_enabled"`
	ReasoningEffort string    `gorm:"column:reasoning_effort"`
	ServiceTier     string    `gorm:"column:service_tier"`
	UpdatedAt       time.Time `gorm:"column:updated_at"`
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
		       p.thinking_enabled, p.reasoning_effort, p.service_tier, p.updated_at
		FROM agent_creator_preferences p
		JOIN agent_definitions def ON def.tenant_id = p.tenant_id AND def.id = p.definition_id
		WHERE p.tenant_id = ? AND p.owner_user_id = ? AND def.deleted_at IS NULL
		ORDER BY p.updated_at DESC, p.definition_id ASC
	`, tenantID, ownerUserID).Scan(&rows).Error; err != nil {
		return nil, err
	}

	items := make([]d.CreatorAgentPreference, 0, len(rows))
	for _, row := range rows {
		items = append(items, d.CreatorAgentPreference{
			DefinitionID:    row.DefinitionID,
			ModelID:         row.ModelID,
			ThinkingEnabled: row.ThinkingEnabled,
			ReasoningEffort: row.ReasoningEffort,
			ServiceTier:     row.ServiceTier,
			UpdatedAt:       row.UpdatedAt,
		})
	}
	return items, nil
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
		if modelID == nil && effort == "" && tier == "" && item.ThinkingEnabled == nil {
			continue
		}
		if err := db.Exec(`
			INSERT INTO agent_creator_preferences (
				id, tenant_id, owner_user_id, definition_id, model_id,
				thinking_enabled, reasoning_effort, service_tier, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (tenant_id, owner_user_id, definition_id) DO UPDATE SET
				model_id = EXCLUDED.model_id,
				thinking_enabled = EXCLUDED.thinking_enabled,
				reasoning_effort = EXCLUDED.reasoning_effort,
				service_tier = EXCLUDED.service_tier,
				updated_at = EXCLUDED.updated_at
		`, uuid.NewString(), tenantID, ownerUserID, item.DefinitionID, modelID, item.ThinkingEnabled, effort, tier, now, now).Error; err != nil {
			return err
		}
	}
	return nil
}
