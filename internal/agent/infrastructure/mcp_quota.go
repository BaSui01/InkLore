package infrastructure

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"

	d "InkLore/internal/agent/domain"
)

// AcquireMCPTool serializes only admission, never the network request. The
// endpoint and remote method identify the quota even if admins use aliases.
func (r *Repository) AcquireMCPTool(ctx context.Context, srv *d.MCPServer, name string, timeoutSeconds int, limits d.MCPToolLimits) (string, error) {
	if srv == nil || limits.MaxConcurrent < 1 || limits.PerMinute < 1 || timeoutSeconds < 1 || timeoutSeconds > 120 {
		return "", errors.New("invalid MCP quota")
	}
	digest := sha256.Sum256([]byte(srv.TenantID + "\x00" + srv.Endpoint + "\x00" + name))
	key := hex.EncodeToString(digest[:])
	var lease string
	err := r.manager.Within(ctx, func(tx context.Context) error {
		db, err := r.db(tx, true)
		if err != nil {
			return err
		}
		if err := db.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`, key).Error; err != nil {
			return err
		}
		// Check the exact server revision again after taking the quota lock.
		var id string
		check := db.Raw(`SELECT id FROM agent_mcp_servers
			WHERE tenant_id=? AND id=? AND revision=? AND endpoint=? AND enabled
			AND credential_bound AND deleted_at IS NULL FOR SHARE`, srv.TenantID, srv.ID, srv.Revision, srv.Endpoint).Scan(&id)
		if check.Error != nil {
			return check.Error
		}
		if check.RowsAffected != 1 {
			return errors.New("MCP target binding revoked")
		}
		if err := db.Exec(`DELETE FROM agent_mcp_tool_admissions
			WHERE tenant_id=? AND target_hash=? AND started_at <= clock_timestamp() - interval '1 minute'
			AND lease_until <= clock_timestamp()`, srv.TenantID, key).Error; err != nil {
			return err
		}
		result := db.Raw(`INSERT INTO agent_mcp_tool_admissions(tenant_id,target_hash,lease_until)
			SELECT ?, ?, clock_timestamp() + ? * interval '1 second'
			FROM agent_mcp_tool_admissions WHERE tenant_id=? AND target_hash=?
			HAVING COUNT(*) FILTER (WHERE lease_until > clock_timestamp()) < ?
			AND COUNT(*) FILTER (WHERE started_at > clock_timestamp() - interval '1 minute') < ?
			RETURNING id`, srv.TenantID, key, timeoutSeconds, srv.TenantID, key, limits.MaxConcurrent, limits.PerMinute).Scan(&lease)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errors.New("MCP tool admission limit reached")
		}
		return nil
	})
	return lease, err
}

func (r *Repository) ReleaseMCPTool(ctx context.Context, tenantID, leaseID string) error {
	db, err := r.db(ctx, false)
	if err != nil {
		return err
	}
	return db.Exec(`UPDATE agent_mcp_tool_admissions SET lease_until=clock_timestamp()
		WHERE tenant_id=? AND id=?`, tenantID, leaseID).Error
}
