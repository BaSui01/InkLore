package application

import (
	"context"
	"encoding/json"
	"slices"

	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
)

type creatorModelView struct {
	ID                       string   `json:"id"`
	Revision                 int64    `json:"revision"`
	CreatedAt                string   `json:"created_at"`
	UpdatedAt                string   `json:"updated_at"`
	ProviderID               string   `json:"provider_id"`
	Vendor                   string   `json:"vendor"`
	UpstreamName             string   `json:"upstream_name"`
	Title                    string   `json:"title"`
	Description              string   `json:"description,omitempty"`
	Tags                     []string `json:"tags,omitempty"`
	ModelType                string   `json:"model_type"`
	Capabilities             []string `json:"capabilities"`
	SupportsVision           bool     `json:"supports_vision"`
	SupportedThinkingEfforts []string `json:"supported_thinking_efforts"`
	DefaultThinkingEffort    string   `json:"default_thinking_effort,omitempty"`
	SupportedServiceTiers    []string `json:"supported_service_tiers"`
	DefaultServiceTier       string   `json:"default_service_tier,omitempty"`
	ContextWindow            int64    `json:"context_window"`
	MaxOutputTokens          int64    `json:"max_output_tokens"`
	MaxInputTokens           int64    `json:"max_input_tokens"`
	EmbeddingDimensions      *int64   `json:"embedding_dimensions"`
	Enabled                  bool     `json:"enabled"`
}

func creatorModelProjection(raw json.RawMessage) (json.RawMessage, error) {
	// Project only creator-safe model capability and token budget fields;
	// routing, channel counts, pricing, metadata and credentials stay private.
	var model d.Model
	if err := json.Unmarshal(raw, &model); err != nil {
		return nil, err
	}
	maxInputTokens := model.MaxInputTokens
	if maxInputTokens <= 0 && model.ContextWindow > model.MaxOutputTokens {
		maxInputTokens = model.ContextWindow - model.MaxOutputTokens
	}
	capabilities := model.Capabilities
	if capabilities == nil {
		capabilities = []string{}
	}
	thinkingEfforts := model.SupportedThinkingEfforts
	if thinkingEfforts == nil {
		thinkingEfforts = []string{}
	}
	serviceTiers := model.SupportedServiceTiers
	if serviceTiers == nil {
		serviceTiers = []string{}
	}
	view := creatorModelView{
		ID:                       model.ID,
		Revision:                 model.Revision,
		CreatedAt:                model.CreatedAt,
		UpdatedAt:                model.UpdatedAt,
		ProviderID:               model.ProviderID,
		Vendor:                   model.Vendor,
		UpstreamName:             model.UpstreamName,
		Title:                    model.Title,
		Description:              model.Description,
		Tags:                     model.Tags,
		ModelType:                model.ModelType,
		Capabilities:             capabilities,
		SupportsVision:           slices.Contains(capabilities, "vision"),
		SupportedThinkingEfforts: thinkingEfforts,
		DefaultThinkingEffort:    model.DefaultThinkingEffort,
		SupportedServiceTiers:    serviceTiers,
		DefaultServiceTier:       model.DefaultServiceTier,
		ContextWindow:            model.ContextWindow,
		MaxOutputTokens:          model.MaxOutputTokens,
		MaxInputTokens:           maxInputTokens,
		EmbeddingDimensions:      model.EmbeddingDimensions,
		Enabled:                  model.Enabled,
	}
	return json.Marshal(view)
}

func (s *Catalog) ListCreatorPolicies(ctx context.Context, p identity.Principal, q d.CreatorPolicyQuery) ([]d.CreatorPolicy, error) {
	if p.Audience != "creator" {
		return nil, public(d.ErrInvalid)
	}
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return nil, err
	}
	if q.Limit < 1 || q.Limit > 101 || len(q.AllowedTaskKinds) == 0 || len(q.AllowedTaskKinds) > 16 || (q.AfterID != "" && !scope.ValidID(q.AfterID)) {
		return nil, invalid()
	}
	repo, ok := s.opts.Repository.(d.CreatorPolicyRepository)
	if !ok {
		return nil, public(d.ErrPolicy)
	}
	items, err := repo.ListCreatorPolicies(ctx, p.TenantID, q)
	return items, public(err)
}

// LockCreatorPolicy checks the selected version against the current enabled
// head inside CreateRun's transaction. Frozen legacy runs use ReadFrozenPolicy.
func (s *Catalog) LockCreatorPolicy(ctx context.Context, p identity.Principal, versionID, taskKind string) (d.CreatorPolicy, error) {
	if p.Audience != "creator" || !scope.ValidID(versionID) || taskKind == "" {
		return d.CreatorPolicy{}, public(d.ErrInvalid)
	}
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return d.CreatorPolicy{}, err
	}
	repo, ok := s.opts.Repository.(d.CreatorPolicyRepository)
	if !ok {
		return d.CreatorPolicy{}, public(d.ErrPolicy)
	}
	policy, err := repo.LockCreatorPolicy(ctx, p.TenantID, versionID, taskKind)
	return policy, public(err)
}
