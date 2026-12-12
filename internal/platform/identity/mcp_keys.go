package identity

import (
	"context"
	"strings"
	"time"

	apperrors "InkLore/internal/platform/errors"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type mcpKeyRow struct {
	ID            string     `gorm:"column:id"`
	TenantID      string     `gorm:"column:tenant_id"`
	UserID        string     `gorm:"column:user_id"`
	Name          string     `gorm:"column:name"`
	KeyPrefix     string     `gorm:"column:key_prefix"`
	ReadOnly      bool       `gorm:"column:read_only"`
	ExpiresAt     *time.Time `gorm:"column:expires_at"`
	LastUsedAt    *time.Time `gorm:"column:last_used_at"`
	RevokedAt     *time.Time `gorm:"column:revoked_at"`
	CreatedAt     time.Time  `gorm:"column:created_at"`
	CreatedByName string     `gorm:"column:created_by_name"`
}

func (s *Service) liveMCPKey(ctx context.Context, p Principal, exclusive bool) (Principal, sessionRow, error) {
	var empty sessionRow
	if !scope.ValidID(p.MCPKeyID) || p.Audience != "admin" {
		return Principal{}, empty, unauthenticated()
	}
	current, _, err := s.member(ctx, p)
	if err != nil {
		return Principal{}, empty, err
	}
	db, err := s.manager.DB(ctx)
	if err != nil {
		return Principal{}, empty, err
	}
	suffix := ""
	if uow.InTransaction(ctx) && !uow.ReadSnapshot(ctx) {
		suffix = " FOR SHARE"
		if exclusive {
			suffix = " FOR UPDATE"
		}
	}
	var row struct {
		ID        string     `gorm:"column:id"`
		ReadOnly  bool       `gorm:"column:read_only"`
		ExpiresAt *time.Time `gorm:"column:expires_at"`
		RevokedAt *time.Time `gorm:"column:revoked_at"`
	}
	q := db.Raw("SELECT id, read_only, expires_at, revoked_at FROM platform_mcp_api_keys WHERE id=? AND tenant_id=? AND user_id=?"+suffix, p.MCPKeyID, p.TenantID, p.UserID).Scan(&row)
	if q.Error != nil {
		return Principal{}, empty, q.Error
	}
	if q.RowsAffected != 1 || row.RevokedAt != nil || (row.ExpiresAt != nil && !row.ExpiresAt.After(time.Now())) {
		return Principal{}, empty, unauthenticated()
	}
	current.Audience = "admin"
	current.MCPKeyID = row.ID
	current.SessionID = row.ID
	if row.ReadOnly {
		current.Roles = []string{"auditor"}
		current.GlobalRoles = []string{}
	}
	return current, empty, nil
}

// AuthenticateMCPKey 校验管理端长期 MCP API Key（ink_mcp_...），并解析当前有效的租户管理员身份。
func (s *Service) AuthenticateMCPKey(ctx context.Context, rawKey string) (Principal, error) {
	trimmed := strings.TrimSpace(rawKey)
	if !strings.HasPrefix(trimmed, MCPKeyPrefix) {
		return Principal{}, unauthenticated()
	}
	suffix := strings.TrimPrefix(trimmed, MCPKeyPrefix)
	if !validToken(suffix) {
		return Principal{}, unauthenticated()
	}
	digest := tokenHash(trimmed)
	var row struct {
		ID       string `gorm:"column:id"`
		TenantID string `gorm:"column:tenant_id"`
		UserID   string `gorm:"column:user_id"`
	}
	var out Principal
	err := s.manager.WithinReadSnapshot(ctx, func(txctx context.Context) error {
		db, err := s.manager.Require(txctx)
		if err != nil {
			return err
		}
		q := db.Raw("SELECT id, tenant_id, user_id FROM platform_mcp_api_keys WHERE key_hash=?", digest).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return unauthenticated()
		}
		current, _, err := s.liveMCPKey(txctx, Principal{
			UserID:    row.UserID,
			TenantID:  row.TenantID,
			Audience:  "admin",
			SessionID: row.ID,
			MCPKeyID:  row.ID,
		}, false)
		if err != nil {
			return err
		}
		if !hasAdminRole(current) {
			return forbidden()
		}
		out = current
		return nil
	})
	if err != nil {
		return Principal{}, err
	}
	if db, dbErr := s.manager.DB(ctx); dbErr == nil {
		_ = db.Exec(`
			UPDATE platform_mcp_api_keys
			SET last_used_at = clock_timestamp()
			WHERE id = ? AND (last_used_at IS NULL OR last_used_at < clock_timestamp() - interval '60 seconds')`,
			row.ID,
		).Error
	}
	return out, nil
}

func hasAdminRole(p Principal) bool {
	if hasGlobalRole(p, "super_admin") {
		return true
	}
	for _, r := range p.Roles {
		if r == "operator" || r == "auditor" {
			return true
		}
	}
	return false
}

// ListMCPKeys 列出当前租户的管理端 MCP API Keys（仅返回脱敏前缀，绝不返回明文与哈希）。
func (s *Service) ListMCPKeys(ctx context.Context, p Principal) ([]MCPAPIKeyView, error) {
	current, err := s.Authorize(ctx, p, "operator", "auditor")
	if err != nil {
		return nil, err
	}
	if current.Audience != "admin" {
		return nil, forbidden()
	}
	db, err := s.manager.DB(ctx)
	if err != nil {
		return nil, err
	}
	var rows []mcpKeyRow
	q := db.Raw(`
		SELECT k.id, k.tenant_id, k.user_id, k.name, k.key_prefix, k.read_only,
		       k.expires_at, k.last_used_at, k.revoked_at, k.created_at,
		       COALESCE(u.display_name, '') AS created_by_name
		FROM platform_mcp_api_keys k
		LEFT JOIN platform_users u ON u.id = k.created_by
		WHERE k.tenant_id = ?
		ORDER BY k.created_at DESC`, current.TenantID).Scan(&rows)
	if q.Error != nil {
		return nil, q.Error
	}
	out := make([]MCPAPIKeyView, 0, len(rows))
	for _, r := range rows {
		out = append(out, MCPAPIKeyView{
			ID:            r.ID,
			Name:          r.Name,
			KeyPrefix:     r.KeyPrefix,
			ReadOnly:      r.ReadOnly,
			UserID:        r.UserID,
			CreatedByName: r.CreatedByName,
			ExpiresAt:     r.ExpiresAt,
			LastUsedAt:    r.LastUsedAt,
			RevokedAt:     r.RevokedAt,
			CreatedAt:     r.CreatedAt,
		})
	}
	return out, nil
}

// CreateMCPKey 为当前管理员生成新的持久化 MCP API Key，明文仅本次返回。
func (s *Service) CreateMCPKey(ctx context.Context, p Principal, in CreateMCPAPIKeyInput) (CreatedMCPAPIKey, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" || len([]rune(name)) > 80 || strings.ContainsAny(name, "\x00\r\n") || in.ExpiresInDays < 0 || in.ExpiresInDays > 3650 {
		return CreatedMCPAPIKey{}, invalid()
	}
	var out CreatedMCPAPIKey
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		current, err := s.Authorize(txctx, p, "operator")
		if err != nil {
			return err
		}
		if current.Audience != "admin" {
			return forbidden()
		}
		db, err := s.manager.Require(txctx)
		if err != nil {
			return err
		}
		created, err := insertMCPKey(db, current.TenantID, current.UserID, current.DisplayName, name, in.ReadOnly, in.ExpiresInDays)
		if err != nil {
			return err
		}
		out = created
		return nil
	})
	if err != nil {
		return CreatedMCPAPIKey{}, err
	}
	return out, nil
}

// IssueMCPKeyDirect 供受控运维 CLI（cmd/admin）在已校验管理员成员身份的事务内签发 MCP API Key。
func IssueMCPKeyDirect(ctx context.Context, manager *uow.Manager, tenantID, userID string, in CreateMCPAPIKeyInput) (CreatedMCPAPIKey, error) {
	name := strings.TrimSpace(in.Name)
	if !scope.ValidID(tenantID) || !scope.ValidID(userID) || name == "" || len([]rune(name)) > 80 || strings.ContainsAny(name, "\x00\r\n") || in.ExpiresInDays < 0 || in.ExpiresInDays > 3650 {
		return CreatedMCPAPIKey{}, invalid()
	}
	var out CreatedMCPAPIKey
	err := manager.Within(ctx, func(txctx context.Context) error {
		db, err := manager.Require(txctx)
		if err != nil {
			return err
		}
		var displayName string
		if q := db.Raw("SELECT display_name FROM platform_users WHERE id=? AND status='active'", userID).Scan(&displayName); q.Error != nil {
			return q.Error
		} else if q.RowsAffected != 1 {
			return unauthenticated()
		}
		created, err := insertMCPKey(db, tenantID, userID, displayName, name, in.ReadOnly, in.ExpiresInDays)
		if err != nil {
			return err
		}
		out = created
		return nil
	})
	if err != nil {
		return CreatedMCPAPIKey{}, err
	}
	return out, nil
}

func insertMCPKey(db *gorm.DB, tenantID, userID, displayName, name string, readOnly bool, expiresInDays int) (CreatedMCPAPIKey, error) {
	tok, err := randomToken()
	if err != nil {
		return CreatedMCPAPIKey{}, err
	}
	rawKey := MCPKeyPrefix + tok
	prefix := rawKey
	if len(prefix) > 16 {
		prefix = prefix[:16] + "..."
	}
	digest := tokenHash(rawKey)
	id := uuid.NewString()
	var expiresAt *time.Time
	if expiresInDays > 0 {
		ts := time.Now().UTC().Add(time.Duration(expiresInDays) * 24 * time.Hour)
		expiresAt = &ts
	}
	now := time.Now().UTC()
	if err := db.Exec(`
		INSERT INTO platform_mcp_api_keys
		  (id, tenant_id, user_id, name, key_prefix, key_hash, read_only, expires_at, created_by, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, tenantID, userID, name, prefix, digest, readOnly, expiresAt, userID, now,
	).Error; err != nil {
		return CreatedMCPAPIKey{}, err
	}
	return CreatedMCPAPIKey{
		Key: MCPAPIKeyView{
			ID:            id,
			Name:          name,
			KeyPrefix:     prefix,
			ReadOnly:      readOnly,
			UserID:        userID,
			CreatedByName: displayName,
			ExpiresAt:     expiresAt,
			CreatedAt:     now,
		},
		APIKey: rawKey,
	}, nil
}

// RevokeMCPKey 吊销当前租户下指定的 MCP API Key。
func (s *Service) RevokeMCPKey(ctx context.Context, p Principal, keyID string) (bool, error) {
	if !scope.ValidID(keyID) {
		return false, invalid()
	}
	var revoked bool
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		current, err := s.Authorize(txctx, p, "operator")
		if err != nil {
			return err
		}
		if current.Audience != "admin" {
			return forbidden()
		}
		db, err := s.manager.Require(txctx)
		if err != nil {
			return err
		}
		res := db.Exec(`
			UPDATE platform_mcp_api_keys
			SET revoked_at = clock_timestamp(), revoked_by = ?
			WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL`,
			current.UserID, keyID, current.TenantID,
		)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return apperrors.Contract(404, "platform.resource_not_found", nil)
		}
		revoked = true
		return nil
	})
	if err != nil {
		return false, err
	}
	return revoked, nil
}
