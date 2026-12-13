package application

import (
	"context"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"

	"github.com/google/uuid"
)

// SearchProviderInput creates a tenant-scoped web search provider with multi-key encryption.
type SearchProviderInput struct {
	ProviderType string   `json:"provider_type"`
	Title        string   `json:"title"`
	BaseURL      string   `json:"base_url"`
	APIKeys      []string `json:"api_keys"`
	Priority     int      `json:"priority"`
	Enabled      bool     `json:"enabled"`
}

// SearchProviderUpdate updates an existing search provider using CAS revision.
type SearchProviderUpdate struct {
	ProviderType     string   `json:"provider_type"`
	Title            string   `json:"title"`
	BaseURL          string   `json:"base_url"`
	APIKeys          []string `json:"api_keys"`
	Priority         int      `json:"priority"`
	Enabled          bool     `json:"enabled"`
	ExpectedRevision int64    `json:"expected_revision"`
}

// SearchProviderPage wraps tenant web search provider views.
type SearchProviderPage struct {
	Items []d.WebSearchProviderView `json:"items"`
}

// SearchProviderTestInput configures a live search probe from Admin Console.
type SearchProviderTestInput struct {
	ProviderID string `json:"provider_id,omitempty"`
	Query      string `json:"query"`
	MaxResults int    `json:"max_results,omitempty"`
}

func (s *GovernanceService) SetSearchProviderRepository(repo d.SearchProviderRepository) {
	s.searchRepo = repo
}

func (s *GovernanceService) SetSearchKeySealer(sealer d.WebSearchKeySealerPort) {
	s.searchSealer = sealer
}

func (s *GovernanceService) SetWebSearchTester(tester d.WebSearchTesterPort) {
	s.searchTester = tester
}

func searchProviderToView(srv *d.WebSearchProvider) d.WebSearchProviderView {
	previews := srv.KeyPreviews
	if previews == nil {
		previews = []string{}
	}
	return d.WebSearchProviderView{
		ID:           srv.ID,
		Revision:     srv.Revision,
		CreatedAt:    srv.CreatedAt,
		UpdatedAt:    srv.UpdatedAt,
		ProviderType: srv.ProviderType,
		Title:        srv.Title,
		BaseURL:      srv.BaseURL,
		KeyCount:     srv.KeyCount,
		KeyPreviews:  previews,
		HasKeys:      srv.KeyCount > 0 && strings.TrimSpace(srv.EncryptedAPIKeys) != "",
		Priority:     srv.Priority,
		Enabled:      srv.Enabled,
	}
}

// ListSearchProviders returns all configured search providers for the admin's tenant without plaintext secrets.
func (s *GovernanceService) ListSearchProviders(ctx context.Context, p identity.Principal) (*SearchProviderPage, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	if s.searchRepo == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "search provider repository unavailable"})
	}
	items, err := s.searchRepo.ListSearchProviders(ctx, p.TenantID)
	if err != nil {
		return nil, err
	}
	views := make([]d.WebSearchProviderView, 0, len(items))
	for i := range items {
		views = append(views, searchProviderToView(&items[i]))
	}
	return &SearchProviderPage{Items: views}, nil
}

// CreateSearchProvider validates and encrypts API keys for a new search provider.
func (s *GovernanceService) CreateSearchProvider(ctx context.Context, p identity.Principal, input SearchProviderInput) (*d.WebSearchProviderView, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if s.searchRepo == nil || s.searchSealer == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "search provider persistence or sealer unavailable"})
	}
	cipher, count, previews, err := s.searchSealer.SealKeys(p.TenantID, input.APIKeys)
	if err != nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "failed to seal search API keys", "error": err.Error()})
	}
	providerType := strings.ToLower(strings.TrimSpace(input.ProviderType))
	title := strings.TrimSpace(input.Title)
	baseURL := strings.TrimSpace(input.BaseURL)
	if err := d.ValidateWebSearchProvider(providerType, title, baseURL, input.Priority, count > 0); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	srv := &d.WebSearchProvider{
		ID:               uuid.NewString(),
		TenantID:         p.TenantID,
		CreatedAt:        now,
		UpdatedAt:        now,
		Revision:         1,
		ProviderType:     providerType,
		Title:            title,
		BaseURL:          baseURL,
		EncryptedAPIKeys: cipher,
		KeyCount:         count,
		KeyPreviews:      previews,
		Priority:         input.Priority,
		Enabled:          input.Enabled,
	}
	if err := s.manager.Within(ctx, func(txctx context.Context) error {
		return s.searchRepo.CreateSearchProvider(txctx, p.TenantID, srv)
	}); err != nil {
		return nil, err
	}
	view := searchProviderToView(srv)
	return &view, nil
}

// UpdateSearchProvider updates metadata and optionally rotates encrypted API keys with CAS revision.
func (s *GovernanceService) UpdateSearchProvider(ctx context.Context, p identity.Principal, id string, input SearchProviderUpdate) (*d.WebSearchProviderView, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid provider_id"})
	}
	if input.ExpectedRevision < 1 {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "expected_revision must be >= 1"})
	}
	if s.searchRepo == nil || s.searchSealer == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "search provider persistence or sealer unavailable"})
	}

	var updatedView *d.WebSearchProviderView
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		cur, err := s.searchRepo.GetSearchProvider(txctx, p.TenantID, id)
		if err != nil {
			return err
		}
		if cur.Revision != input.ExpectedRevision {
			return d.ErrVersionConflict(map[string]any{"expected": input.ExpectedRevision, "actual": cur.Revision})
		}

		cipher := cur.EncryptedAPIKeys
		count := cur.KeyCount
		previews := cur.KeyPreviews
		if len(input.APIKeys) > 0 {
			var sealErr error
			cipher, count, previews, sealErr = s.searchSealer.SealKeys(p.TenantID, input.APIKeys)
			if sealErr != nil {
				return d.ErrInvalidConfiguration(map[string]any{"reason": "failed to seal search API keys", "error": sealErr.Error()})
			}
		}

		providerType := strings.ToLower(strings.TrimSpace(input.ProviderType))
		title := strings.TrimSpace(input.Title)
		baseURL := strings.TrimSpace(input.BaseURL)
		if err := d.ValidateWebSearchProvider(providerType, title, baseURL, input.Priority, count > 0); err != nil {
			return err
		}

		cur.ProviderType = providerType
		cur.Title = title
		cur.BaseURL = baseURL
		cur.EncryptedAPIKeys = cipher
		cur.KeyCount = count
		cur.KeyPreviews = previews
		cur.Priority = input.Priority
		cur.Enabled = input.Enabled
		cur.UpdatedAt = time.Now().UTC()

		if err := s.searchRepo.UpdateSearchProvider(txctx, p.TenantID, cur, input.ExpectedRevision); err != nil {
			return err
		}
		cur.Revision++
		v := searchProviderToView(cur)
		updatedView = &v
		return nil
	})
	if err != nil {
		return nil, err
	}
	return updatedView, nil
}

// DeleteSearchProvider soft-deletes a search provider with CAS revision.
func (s *GovernanceService) DeleteSearchProvider(ctx context.Context, p identity.Principal, id string, expectedRevision int64) (*d.Deleted, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid provider_id"})
	}
	if expectedRevision < 1 {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "expected_revision must be >= 1"})
	}
	if s.searchRepo == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "search provider repository unavailable"})
	}
	if err := s.manager.Within(ctx, func(txctx context.Context) error {
		return s.searchRepo.DeleteSearchProvider(txctx, p.TenantID, id, expectedRevision)
	}); err != nil {
		return nil, err
	}
	return &d.Deleted{
		ID:       id,
		Revision: expectedRevision + 1,
		Deleted:  true,
	}, nil
}

// TestWebSearch executes a live web search probe against a specific provider or the full failover chain.
func (s *GovernanceService) TestWebSearch(ctx context.Context, p identity.Principal, input SearchProviderTestInput) (*d.WebSearchTestResult, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if s.searchTester == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "web search tester unavailable"})
	}
	if pid := strings.TrimSpace(input.ProviderID); pid != "" && !scope.ValidID(pid) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid provider_id"})
	}
	return s.searchTester.TestWebSearch(ctx, p.TenantID, input.ProviderID, input.Query, input.MaxResults)
}
