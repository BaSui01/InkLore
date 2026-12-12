package domain

import (
	"context"
	"net"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"InkLore/internal/platform/httpguard"
)

const (
	SearchProviderBocha     = "bocha"
	SearchProviderTavily    = "tavily"
	SearchProviderExa       = "exa"
	SearchProviderAnySearch = "anysearch"
	SearchProviderJina      = "jina"
	SearchProviderSerper    = "serper"
	SearchProviderBrave     = "brave"
	SearchProviderFirecrawl = "firecrawl"
	SearchProviderSearXNG   = "searxng"
)

var validSearchProviderTypes = map[string]bool{
	SearchProviderBocha:     true,
	SearchProviderTavily:    true,
	SearchProviderExa:       true,
	SearchProviderAnySearch: true,
	SearchProviderJina:      true,
	SearchProviderSerper:    true,
	SearchProviderBrave:     true,
	SearchProviderFirecrawl: true,
	SearchProviderSearXNG:   true,
}

// IsValidSearchProviderType checks whether providerType is a supported web search backend.
func IsValidSearchProviderType(providerType string) bool {
	return validSearchProviderTypes[strings.ToLower(strings.TrimSpace(providerType))]
}

// WebSearchProvider is the tenant-scoped persisted search engine configuration.
type WebSearchProvider struct {
	ID               string     `json:"id"`
	TenantID         string     `json:"tenant_id"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
	Revision         int64      `json:"revision"`
	ProviderType     string     `json:"provider_type"`
	Title            string     `json:"title"`
	BaseURL          string     `json:"base_url"`
	EncryptedAPIKeys string     `json:"-"`
	KeyCount         int        `json:"key_count"`
	KeyPreviews      []string   `json:"key_previews"`
	Priority         int        `json:"priority"`
	Enabled          bool       `json:"enabled"`
	DeletedAt        *time.Time `json:"deleted_at,omitempty"`
}

// WebSearchProviderView is the sanitized API representation without secret material.
type WebSearchProviderView struct {
	ID           string    `json:"id"`
	Revision     int64     `json:"revision"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
	ProviderType string    `json:"provider_type"`
	Title        string    `json:"title"`
	BaseURL      string    `json:"base_url"`
	KeyCount     int       `json:"key_count"`
	KeyPreviews  []string  `json:"key_previews"`
	HasKeys      bool      `json:"has_keys"`
	Priority     int       `json:"priority"`
	Enabled      bool      `json:"enabled"`
}

// WebSearchResultItem captures a single search result entry.
type WebSearchResultItem struct {
	Title   string `json:"title"`
	Snippet string `json:"snippet"`
	URL     string `json:"url"`
}

// WebSearchTestAttempt records an individual engine/key probe outcome during a search test.
type WebSearchTestAttempt struct {
	ProviderType string `json:"provider_type"`
	Title        string `json:"title"`
	OK           bool   `json:"ok"`
	ResultCount  int    `json:"result_count"`
	Error        string `json:"error,omitempty"`
}

// WebSearchTestResult captures end-to-end live search test diagnostics.
type WebSearchTestResult struct {
	OK        bool                   `json:"ok"`
	Query     string                 `json:"query"`
	Provider  string                 `json:"provider"`
	LatencyMS int64                  `json:"latency_ms"`
	Results   []WebSearchResultItem  `json:"results"`
	Attempts  []WebSearchTestAttempt `json:"attempts"`
	Error     string                 `json:"error,omitempty"`
}

// SearchProviderRepository persists tenant-scoped encrypted web search provider configurations.
type SearchProviderRepository interface {
	ListSearchProviders(ctx context.Context, tenantID string) ([]WebSearchProvider, error)
	ListEnabledSearchProviders(ctx context.Context, tenantID string) ([]WebSearchProvider, error)
	GetSearchProvider(ctx context.Context, tenantID, id string) (*WebSearchProvider, error)
	CreateSearchProvider(ctx context.Context, tenantID string, srv *WebSearchProvider) error
	UpdateSearchProvider(ctx context.Context, tenantID string, srv *WebSearchProvider, expectedRev int64) error
	DeleteSearchProvider(ctx context.Context, tenantID, id string, expectedRev int64) error
}

// WebSearchKeySealerPort seals multi-key search credentials using AES-256-GCM.
type WebSearchKeySealerPort interface {
	SealKeys(tenantID string, keys []string) (ciphertext string, count int, previews []string, err error)
}

// WebSearchTesterPort runs live search probes for Admin Console diagnostics.
type WebSearchTesterPort interface {
	TestWebSearch(ctx context.Context, tenantID, providerID, query string, maxResults int) (*WebSearchTestResult, error)
}

// ValidateWebSearchProvider validates provider metadata, URL shape, priority bounds, and credential requirement.
func ValidateWebSearchProvider(providerType, title, baseURL string, priority int, hasKeys bool) error {
	pt := strings.ToLower(strings.TrimSpace(providerType))
	if !validSearchProviderTypes[pt] {
		return ErrInvalidConfiguration(map[string]any{"reason": "invalid provider_type", "provider_type": providerType})
	}
	trimmedTitle := strings.TrimSpace(title)
	if rc := utf8.RuneCountInString(trimmedTitle); rc < 1 || rc > 120 {
		return ErrInvalidConfiguration(map[string]any{"reason": "title must be between 1 and 120 characters"})
	}
	if priority < 0 || priority > 10000 {
		return ErrInvalidConfiguration(map[string]any{"reason": "priority must be between 0 and 10000"})
	}
	trimmedURL := strings.TrimSpace(baseURL)
	if pt == SearchProviderSearXNG && trimmedURL == "" {
		return ErrInvalidConfiguration(map[string]any{"reason": "base_url is required for searxng"})
	}
	if trimmedURL != "" {
		if len(trimmedURL) > 2048 {
			return ErrInvalidConfiguration(map[string]any{"reason": "base_url exceeds 2048 characters"})
		}
		u, err := url.Parse(trimmedURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.Fragment != "" {
			return ErrInvalidConfiguration(map[string]any{"reason": "base_url must be a valid HTTP/HTTPS URL without credentials or fragments"})
		}
		host := strings.ToLower(strings.TrimSpace(strings.Trim(u.Hostname(), "[]")))
		if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") {
			return ErrInvalidConfiguration(map[string]any{"reason": "base_url must not target localhost"})
		}
		if ip := net.ParseIP(host); ip != nil && httpguard.IsBlockedIP(ip) {
			return ErrInvalidConfiguration(map[string]any{"reason": "base_url must not target private, loopback, or reserved IP addresses"})
		}
	}
	if pt != SearchProviderSearXNG && !hasKeys {
		return ErrInvalidConfiguration(map[string]any{"reason": "at least one API key is required for this provider"})
	}
	return nil
}
