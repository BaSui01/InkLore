package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/uow"
)

// SearchProviderRepository persists tenant-scoped encrypted web search provider configurations.
type SearchProviderRepository struct {
	manager *uow.Manager
}

// NewSearchProviderRepository creates a repository backed by the platform UoW manager.
func NewSearchProviderRepository(manager *uow.Manager) *SearchProviderRepository {
	return &SearchProviderRepository{manager: manager}
}

type searchProviderRow struct {
	ID               string     `gorm:"column:id"`
	TenantID         string     `gorm:"column:tenant_id"`
	ProviderType     string     `gorm:"column:provider_type"`
	Title            string     `gorm:"column:title"`
	BaseURL          string     `gorm:"column:base_url"`
	EncryptedAPIKeys string     `gorm:"column:encrypted_api_keys"`
	KeyCount         int        `gorm:"column:key_count"`
	KeyPreviews      string     `gorm:"column:key_previews"`
	Priority         int        `gorm:"column:priority"`
	Enabled          bool       `gorm:"column:enabled"`
	Revision         int64      `gorm:"column:revision"`
	CreatedAt        time.Time  `gorm:"column:created_at"`
	UpdatedAt        time.Time  `gorm:"column:updated_at"`
	DeletedAt        *time.Time `gorm:"column:deleted_at"`
}

func rowToSearchProvider(row searchProviderRow) d.WebSearchProvider {
	var previews []string
	if strings.TrimSpace(row.KeyPreviews) != "" {
		_ = json.Unmarshal([]byte(row.KeyPreviews), &previews)
	}
	if previews == nil {
		previews = []string{}
	}
	return d.WebSearchProvider{
		ID:               row.ID,
		TenantID:         row.TenantID,
		CreatedAt:        row.CreatedAt,
		UpdatedAt:        row.UpdatedAt,
		Revision:         row.Revision,
		ProviderType:     row.ProviderType,
		Title:            row.Title,
		BaseURL:          row.BaseURL,
		EncryptedAPIKeys: row.EncryptedAPIKeys,
		KeyCount:         row.KeyCount,
		KeyPreviews:      previews,
		Priority:         row.Priority,
		Enabled:          row.Enabled,
		DeletedAt:        row.DeletedAt,
	}
}

func (r *SearchProviderRepository) ListSearchProviders(ctx context.Context, tenantID string) ([]d.WebSearchProvider, error) {
	db, err := r.manager.DB(ctx)
	if err != nil {
		return nil, err
	}
	var rows []searchProviderRow
	sql := `
		SELECT id, tenant_id, provider_type, title, base_url, encrypted_api_keys, key_count,
		       key_previews::text AS key_previews, priority, enabled, revision, created_at, updated_at, deleted_at
		FROM agent_web_search_providers
		WHERE tenant_id = ? AND deleted_at IS NULL
		ORDER BY priority ASC, created_at ASC, id ASC
	`
	if err := db.Raw(sql, tenantID).Scan(&rows).Error; err != nil {
		return nil, err
	}
	items := make([]d.WebSearchProvider, len(rows))
	for i, row := range rows {
		items[i] = rowToSearchProvider(row)
	}
	return items, nil
}

func (r *SearchProviderRepository) ListEnabledSearchProviders(ctx context.Context, tenantID string) ([]d.WebSearchProvider, error) {
	db, err := r.manager.DB(ctx)
	if err != nil {
		return nil, err
	}
	var rows []searchProviderRow
	sql := `
		SELECT id, tenant_id, provider_type, title, base_url, encrypted_api_keys, key_count,
		       key_previews::text AS key_previews, priority, enabled, revision, created_at, updated_at, deleted_at
		FROM agent_web_search_providers
		WHERE tenant_id = ? AND enabled = true AND deleted_at IS NULL
		ORDER BY priority ASC, created_at ASC, id ASC
	`
	if err := db.Raw(sql, tenantID).Scan(&rows).Error; err != nil {
		return nil, err
	}
	items := make([]d.WebSearchProvider, len(rows))
	for i, row := range rows {
		items[i] = rowToSearchProvider(row)
	}
	return items, nil
}

func (r *SearchProviderRepository) GetSearchProvider(ctx context.Context, tenantID, id string) (*d.WebSearchProvider, error) {
	db, err := r.manager.DB(ctx)
	if err != nil {
		return nil, err
	}
	var row searchProviderRow
	sql := `
		SELECT id, tenant_id, provider_type, title, base_url, encrypted_api_keys, key_count,
		       key_previews::text AS key_previews, priority, enabled, revision, created_at, updated_at, deleted_at
		FROM agent_web_search_providers
		WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL
	`
	if err := db.Raw(sql, tenantID, id).Take(&row).Error; err != nil {
		return nil, handleNotFound(err)
	}
	item := rowToSearchProvider(row)
	return &item, nil
}

func marshalKeyPreviews(previews []string) ([]byte, error) {
	if previews == nil {
		previews = []string{}
	}
	return json.Marshal(previews)
}

func (r *SearchProviderRepository) CreateSearchProvider(ctx context.Context, tenantID string, srv *d.WebSearchProvider) error {
	db, err := r.manager.Require(ctx)
	if err != nil {
		return err
	}
	previewsJSON, err := marshalKeyPreviews(srv.KeyPreviews)
	if err != nil {
		return err
	}
	sql := `
		INSERT INTO agent_web_search_providers
			(id, tenant_id, provider_type, title, base_url, encrypted_api_keys, key_count, key_previews, priority, enabled, revision, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?)
	`
	return db.Exec(sql,
		srv.ID, tenantID, srv.ProviderType, srv.Title, srv.BaseURL,
		srv.EncryptedAPIKeys, srv.KeyCount, string(previewsJSON),
		srv.Priority, srv.Enabled, srv.Revision, srv.CreatedAt, srv.UpdatedAt,
	).Error
}

func (r *SearchProviderRepository) UpdateSearchProvider(ctx context.Context, tenantID string, srv *d.WebSearchProvider, expectedRev int64) error {
	db, err := r.manager.Require(ctx)
	if err != nil {
		return err
	}
	previewsJSON, err := marshalKeyPreviews(srv.KeyPreviews)
	if err != nil {
		return err
	}
	sql := `
		UPDATE agent_web_search_providers
		SET provider_type = ?, title = ?, base_url = ?, encrypted_api_keys = ?, key_count = ?,
		    key_previews = ?::jsonb, priority = ?, enabled = ?, updated_at = ?, revision = revision + 1
		WHERE tenant_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL
	`
	res := db.Exec(sql,
		srv.ProviderType, srv.Title, srv.BaseURL, srv.EncryptedAPIKeys, srv.KeyCount,
		string(previewsJSON), srv.Priority, srv.Enabled, srv.UpdatedAt,
		tenantID, srv.ID, expectedRev,
	)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"reason": "search provider modified or deleted"})
	}
	return nil
}

func (r *SearchProviderRepository) DeleteSearchProvider(ctx context.Context, tenantID, id string, expectedRev int64) error {
	db, err := r.manager.Require(ctx)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	sql := `
		UPDATE agent_web_search_providers
		SET deleted_at = ?, updated_at = ?, revision = revision + 1
		WHERE tenant_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL
	`
	res := db.Exec(sql, now, now, tenantID, id, expectedRev)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"reason": "search provider modified or deleted"})
	}
	return nil
}

// WebSearchKeySealer seals multi-key search credentials using AES-256-GCM.
type WebSearchKeySealer struct{}

// SealKeys normalizes, masks, and encrypts API keys for a tenant search provider.
func (WebSearchKeySealer) SealKeys(tenantID string, keys []string) (string, int, []string, error) {
	return SealSearchAPIKeys(tenantID, keys)
}

// SealSearchAPIKeys normalizes, masks, and encrypts up to 32 API keys for tenant storage.
func SealSearchAPIKeys(tenantID string, rawKeys []string) (string, int, []string, error) {
	seen := make(map[string]bool)
	cleaned := make([]string, 0, len(rawKeys))
	previews := make([]string, 0, len(rawKeys))
	for _, k := range rawKeys {
		trimmed := strings.TrimSpace(k)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		cleaned = append(cleaned, trimmed)
		previews = append(previews, maskSearchAPIKey(trimmed))
		if len(cleaned) >= 32 {
			break
		}
	}
	if len(cleaned) == 0 {
		return "", 0, []string{}, nil
	}
	payload, err := json.Marshal(cleaned)
	if err != nil {
		return "", 0, nil, err
	}
	ciphertext, _, err := sealAgentSecret([]byte("tenant:"+strings.TrimSpace(tenantID)), string(payload))
	if err != nil {
		return "", 0, nil, err
	}
	return ciphertext, len(cleaned), previews, nil
}

// UnsealSearchAPIKeys decrypts stored multi-key JSON ciphertext for runtime dispatch.
func UnsealSearchAPIKeys(tenantID, ciphertext string) ([]string, error) {
	if strings.TrimSpace(ciphertext) == "" {
		return nil, nil
	}
	plain, err := openAgentSecret([]byte("tenant:"+strings.TrimSpace(tenantID)), ciphertext)
	if err != nil {
		return nil, err
	}
	var keys []string
	if err := json.Unmarshal([]byte(plain), &keys); err != nil {
		return nil, errors.New("search provider: invalid decrypted key payload")
	}
	return keys, nil
}

func maskSearchAPIKey(k string) string {
	n := len(k)
	if n <= 8 {
		return "****"
	}
	return k[:4] + "****" + k[n-4:]
}
