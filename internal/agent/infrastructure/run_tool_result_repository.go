package infrastructure

import (
	d "InkLore/internal/agent/domain"
	"context"
)

func (r *RunRepositoryPostgres) SaveToolResult(ctx context.Context, run *d.AgentRun, nodeID, versionID, body string) (string, error) {
	db, err := r.db(ctx, true)
	if err != nil {
		return "", err
	}
	var id string
	q := db.Raw(`INSERT INTO agent_tool_results(tenant_id,run_id,node_id,tool_version_id,novel_id,body,digest)
 SELECT tenant_id,id,?,?,novel_id,?,? FROM agent_runs
 WHERE tenant_id=? AND id=? AND owner_user_id=? AND deleted_at IS NULL AND status='running'
 RETURNING id`, nodeID, versionID, body, d.ContentDigest(body), run.TenantID, run.ID, run.OwnerUserID).Scan(&id)
	if q.Error != nil {
		return "", q.Error
	}
	if q.RowsAffected != 1 {
		return "", d.ErrNotFound()
	}
	return id, nil
}

func (r *RunRepositoryPostgres) ReadToolResult(ctx context.Context, run *d.AgentRun, nodeID, ref string) (string, string, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return "", "", err
	}
	var row struct {
		ToolVersionID string
		Body          string
		Digest        string
	}
	q := db.Raw(`SELECT t.tool_version_id,t.body,t.digest FROM agent_tool_results t
 JOIN agent_runs r ON r.id=t.run_id AND r.tenant_id=t.tenant_id
 WHERE r.tenant_id=? AND r.id=? AND r.owner_user_id=? AND r.deleted_at IS NULL
 AND r.status='running' AND r.deadline_at>clock_timestamp() AND t.node_id=? AND t.id=?
 AND r.novel_id IS NOT DISTINCT FROM t.novel_id`, run.TenantID, run.ID, run.OwnerUserID, nodeID, ref).Scan(&row)
	if q.Error != nil {
		return "", "", q.Error
	}
	if q.RowsAffected != 1 || row.Digest != d.ContentDigest(row.Body) {
		return "", "", d.ErrNotFound()
	}
	return row.ToolVersionID, row.Body, nil
}
