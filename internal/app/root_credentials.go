package app

import (
	"context"
	"net/mail"
	"strings"

	"InkLore/internal/platform/audit"
	platformerr "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"
)

// SetRootCredentials binds the reserved Admin username to an existing operator email.
func SetRootCredentials(ctx context.Context, manager *uow.Manager, email, password string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email || len(email) > 254 {
		return platformerr.Contract(400, "platform.validation_failed", nil)
	}
	hash, err := identity.HashPassword(password)
	if err != nil {
		return err
	}
	return manager.Within(ctx, func(txctx context.Context) error {
		db, err := manager.Require(txctx)
		if err != nil {
			return err
		}
		var userID string
		query := db.Raw("SELECT id FROM platform_users WHERE lower(email)=? AND status='active' FOR UPDATE", email).Scan(&userID)
		if query.Error != nil {
			return query.Error
		}
		if query.RowsAffected != 1 {
			return platformerr.Contract(404, "platform.resource_not_found", nil)
		}
		var isOperator bool
		if err = db.Raw("SELECT EXISTS(SELECT 1 FROM platform_memberships WHERE user_id=? AND status='active' AND 'operator'=ANY(roles))", userID).Scan(&isOperator).Error; err != nil {
			return err
		}
		if !isOperator {
			return platformerr.Contract(403, "auth.forbidden", nil)
		}
		if err = db.Exec("UPDATE platform_users SET username=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE lower(username)='root' AND id<>?", userID).Error; err != nil {
			return err
		}
		if err = db.Exec("UPDATE platform_users SET username='root',global_roles=ARRAY['super_admin']::text[],password_hash=?,revision=revision+1,updated_at=clock_timestamp() WHERE id=?", hash, userID).Error; err != nil {
			return err
		}
		if err = db.Exec(`INSERT INTO platform_memberships
			(id,tenant_id,user_id,roles,status,revision,created_at,updated_at)
			SELECT gen_random_uuid(),t.id,?,ARRAY['creator','operator','auditor']::text[],'active',1,clock_timestamp(),clock_timestamp()
			FROM platform_tenants t WHERE t.status='active'
			ON CONFLICT (tenant_id,user_id) DO UPDATE SET roles=EXCLUDED.roles,status='active',revision=platform_memberships.revision+1,updated_at=clock_timestamp()`, userID).Error; err != nil {
			return err
		}
		if err = db.Exec("UPDATE platform_sessions SET revoked_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE user_id=? AND revoked_at IS NULL", userID).Error; err != nil {
			return err
		}
		if err = db.Exec("UPDATE platform_mcp_api_keys SET revoked_at=clock_timestamp(),revoked_by=? WHERE user_id=? AND revoked_at IS NULL", userID, userID).Error; err != nil {
			return err
		}
		var tenantIDs []string
		if err = db.Raw("SELECT id FROM platform_tenants WHERE status='active' ORDER BY created_at,id").Scan(&tenantIDs).Error; err != nil {
			return err
		}
		for _, tenantID := range tenantIDs {
			requestID, traceID := correlation(txctx)
			if _, err = audit.New(manager).Append(txctx, audit.Record{TenantID: tenantID, ActorID: &userID, Audience: "system", Action: "auth.password_changed", ResourceID: &userID, Outcome: "succeeded", RequestID: requestID, TraceID: traceID}); err != nil {
				return err
			}
		}
		return nil
	})
}

// CreateOperatorMCPKey creates a persistent HTTP MCP API Key for an active operator/super_admin user.
func CreateOperatorMCPKey(ctx context.Context, manager *uow.Manager, email, username, tenantID, name string, readOnly bool, expiresInDays int) (identity.CreatedMCPAPIKey, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	username = strings.ToLower(strings.TrimSpace(username))
	tenantID = strings.TrimSpace(tenantID)
	name = strings.TrimSpace(name)
	if email != "" && username != "" {
		return identity.CreatedMCPAPIKey{}, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if tenantID != "" && !scope.ValidID(tenantID) {
		return identity.CreatedMCPAPIKey{}, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if name == "" {
		name = "Antigravity 本地运维"
	}
	var created identity.CreatedMCPAPIKey
	err := manager.Within(ctx, func(txctx context.Context) error {
		db, err := manager.Require(txctx)
		if err != nil {
			return err
		}
		var userID string
		switch {
		case email != "":
			q := db.Raw("SELECT id FROM platform_users WHERE lower(email)=? AND status='active'", email).Scan(&userID)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return platformerr.Contract(404, "platform.resource_not_found", nil)
			}
		case username != "":
			q := db.Raw("SELECT id FROM platform_users WHERE lower(username)=? AND status='active'", username).Scan(&userID)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return platformerr.Contract(404, "platform.resource_not_found", nil)
			}
		default:
			q := db.Raw("SELECT id FROM platform_users WHERE status='active' AND ('super_admin'=ANY(global_roles) OR username='root') ORDER BY created_at ASC LIMIT 1").Scan(&userID)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return platformerr.Contract(404, "platform.resource_not_found", nil)
			}
		}
		targetTenant := tenantID
		if targetTenant == "" {
			q := db.Raw(`
				SELECT m.tenant_id
				FROM platform_memberships m
				JOIN platform_tenants t ON t.id = m.tenant_id
				WHERE m.user_id = ? AND m.status = 'active' AND t.status = 'active'
				  AND ('operator'=ANY(m.roles) OR 'auditor'=ANY(m.roles))
				ORDER BY t.created_at ASC, m.created_at ASC LIMIT 1`, userID).Scan(&targetTenant)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
		}
		var isOperator bool
		if err := db.Raw(`
			SELECT EXISTS(
				SELECT 1 FROM platform_memberships m
				JOIN platform_tenants t ON t.id = m.tenant_id
				JOIN platform_users u ON u.id = m.user_id
				WHERE m.tenant_id=? AND m.user_id=? AND m.status='active' AND t.status='active' AND u.status='active'
				  AND ('operator'=ANY(m.roles) OR 'super_admin'=ANY(u.global_roles))
			)`, targetTenant, userID).Scan(&isOperator).Error; err != nil {
			return err
		}
		if !isOperator {
			return platformerr.Contract(403, "auth.forbidden", nil)
		}
		res, err := identity.IssueMCPKeyDirect(txctx, manager, targetTenant, userID, identity.CreateMCPAPIKeyInput{
			Name:          name,
			ReadOnly:      readOnly,
			ExpiresInDays: expiresInDays,
		})
		if err != nil {
			return err
		}
		keyName := res.Key.Name
		roStr := "false"
		if res.Key.ReadOnly {
			roStr = "true"
		}
		requestID, traceID := correlation(txctx)
		if _, err := audit.New(manager).Append(txctx, audit.Record{
			TenantID:   targetTenant,
			ActorID:    &userID,
			Audience:   "admin",
			Action:     audit.ActionMCPKeyCreated,
			Outcome:    "succeeded",
			ResourceID: &res.Key.ID,
			RequestID:  requestID,
			TraceID:    traceID,
			SafeChanges: []audit.SafeChange{
				{Field: "mcp_server", After: &keyName},
				{Field: "read_only", After: &roStr},
			},
		}); err != nil {
			return err
		}
		created = res
		return nil
	})
	return created, err
}
