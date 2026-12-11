package infrastructure

import (
	d "InkLore/internal/agent/domain"
	"context"
	"encoding/json"
	"errors"
	"time"
)

type workflowRow struct {
	ID               string     `gorm:"column:id"`
	TenantID         string     `gorm:"column:tenant_id"`
	CreatedAt        time.Time  `gorm:"column:created_at"`
	UpdatedAt        time.Time  `gorm:"column:updated_at"`
	Revision         int64      `gorm:"column:revision"`
	WorkflowKey      string     `gorm:"column:workflow_key"`
	Title            string     `gorm:"column:title"`
	Enabled          bool       `gorm:"column:enabled"`
	IsDefault        bool       `gorm:"column:is_default"`
	Scene            string     `gorm:"column:scene"`
	CurrentVersionID *string    `gorm:"column:current_version_id"`
	DeletedAt        *time.Time `gorm:"column:deleted_at"`
	Version          int        `gorm:"column:version"`
	ManifestJSON     JSONB      `gorm:"column:manifest"`
	ManifestHash     string     `gorm:"column:manifest_hash"`
}

func (r *Repository) GetWorkflow(ctx context.Context, tenantID, id string) (*d.AgentWorkflow, *d.WorkflowVersion, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, err
	}

	var row workflowRow
	query := `
		SELECT w.id, w.tenant_id, w.created_at, w.updated_at, w.revision, w.workflow_key, w.title, w.enabled,
		       w.is_default, w.scene, w.current_version_id, w.deleted_at,
		       v.version, v.manifest, v.manifest_hash
		FROM agent_workflows w
		JOIN agent_workflow_versions v ON v.tenant_id = w.tenant_id AND v.id = w.current_version_id
		WHERE w.tenant_id = ? AND w.id = ? AND w.deleted_at IS NULL
	`
	if err := db.Raw(query, tenantID, id).Take(&row).Error; err != nil {
		return nil, nil, handleNotFound(err)
	}

	wf := &d.AgentWorkflow{
		ID:               row.ID,
		TenantID:         row.TenantID,
		CreatedAt:        row.CreatedAt,
		UpdatedAt:        row.UpdatedAt,
		Revision:         row.Revision,
		WorkflowKey:      row.WorkflowKey,
		Title:            row.Title,
		Enabled:          row.Enabled,
		IsDefault:        row.IsDefault,
		Scene:            row.Scene,
		CurrentVersionID: row.CurrentVersionID,
		DeletedAt:        row.DeletedAt,
	}

	var manifest d.WorkflowManifest
	if len(row.ManifestJSON) == 0 {
		return nil, nil, errors.New("agent workflow manifest is empty")
	}
	if err := json.Unmarshal(row.ManifestJSON, &manifest); err != nil {
		return nil, nil, err
	}
	if err := d.ValidateDAG(manifest); err != nil {
		return nil, nil, err
	}

	curVerID := ""
	if row.CurrentVersionID != nil {
		curVerID = *row.CurrentVersionID
	}
	ver := &d.WorkflowVersion{
		ID:           curVerID,
		TenantID:     row.TenantID,
		CreatedAt:    row.CreatedAt,
		UpdatedAt:    row.UpdatedAt,
		WorkflowID:   row.ID,
		Version:      row.Version,
		Manifest:     manifest,
		ManifestHash: row.ManifestHash,
	}

	return wf, ver, nil
}

func (r *Repository) GetWorkflowByKey(ctx context.Context, tenantID, key string) (*d.AgentWorkflow, *d.WorkflowVersion, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, err
	}

	var row workflowRow
	query := `
		SELECT w.id, w.tenant_id, w.created_at, w.updated_at, w.revision, w.workflow_key, w.title, w.enabled,
		       w.is_default, w.scene, w.current_version_id, w.deleted_at,
		       v.version, v.manifest, v.manifest_hash
		FROM agent_workflows w
		JOIN agent_workflow_versions v ON v.tenant_id = w.tenant_id AND v.id = w.current_version_id
		WHERE w.tenant_id = ? AND w.workflow_key = ? AND w.deleted_at IS NULL
	`
	if err := db.Raw(query, tenantID, key).Take(&row).Error; err != nil {
		return nil, nil, handleNotFound(err)
	}

	wf := &d.AgentWorkflow{
		ID:               row.ID,
		TenantID:         row.TenantID,
		CreatedAt:        row.CreatedAt,
		UpdatedAt:        row.UpdatedAt,
		Revision:         row.Revision,
		WorkflowKey:      row.WorkflowKey,
		Title:            row.Title,
		Enabled:          row.Enabled,
		IsDefault:        row.IsDefault,
		Scene:            row.Scene,
		CurrentVersionID: row.CurrentVersionID,
		DeletedAt:        row.DeletedAt,
	}

	var manifest d.WorkflowManifest
	if len(row.ManifestJSON) == 0 {
		return nil, nil, errors.New("agent workflow manifest is empty")
	}
	if err := json.Unmarshal(row.ManifestJSON, &manifest); err != nil {
		return nil, nil, err
	}
	if err := d.ValidateDAG(manifest); err != nil {
		return nil, nil, err
	}

	curVerID := ""
	if row.CurrentVersionID != nil {
		curVerID = *row.CurrentVersionID
	}
	ver := &d.WorkflowVersion{
		ID:           curVerID,
		TenantID:     row.TenantID,
		CreatedAt:    row.CreatedAt,
		UpdatedAt:    row.UpdatedAt,
		WorkflowID:   row.ID,
		Version:      row.Version,
		Manifest:     manifest,
		ManifestHash: row.ManifestHash,
	}

	return wf, ver, nil
}

func (r *Repository) ListWorkflows(ctx context.Context, tenantID string, query d.ListQuery) ([]d.WorkflowView, *string, bool, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, false, err
	}

	limit := query.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}

	sql := `
		SELECT w.id, w.tenant_id, w.created_at, w.updated_at, w.revision, w.workflow_key, w.title, w.enabled,
		       w.is_default, w.scene, w.current_version_id, w.deleted_at,
		       v.version, v.manifest, v.manifest_hash
		FROM agent_workflows w
		JOIN agent_workflow_versions v ON v.tenant_id = w.tenant_id AND v.id = w.current_version_id
		WHERE w.tenant_id = ? AND w.deleted_at IS NULL
	`
	args := []any{tenantID}

	if beforeTime, beforeID, hasCursor, err := parseListCursor(query); err != nil {
		return nil, nil, false, err
	} else if hasCursor {
		sql += " AND (w.updated_at < ? OR (w.updated_at = ? AND w.id < ?))"
		args = append(args, beforeTime, beforeTime, beforeID)
	}

	sql += " ORDER BY w.updated_at DESC, w.id DESC LIMIT ?"
	args = append(args, limit+1)

	var rows []workflowRow
	if err := db.Raw(sql, args...).Scan(&rows).Error; err != nil {
		return nil, nil, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}

	views := make([]d.WorkflowView, len(rows))
	for i, r := range rows {
		var manifest d.WorkflowManifest
		if len(r.ManifestJSON) == 0 {
			return nil, nil, false, errors.New("agent workflow manifest is empty")
		}
		if err := json.Unmarshal(r.ManifestJSON, &manifest); err != nil {
			return nil, nil, false, err
		}
		if err := d.ValidateDAG(manifest); err != nil {
			return nil, nil, false, err
		}
		curVerID := ""
		if r.CurrentVersionID != nil {
			curVerID = *r.CurrentVersionID
		}
		views[i] = d.WorkflowView{
			ID:               r.ID,
			Revision:         r.Revision,
			CreatedAt:        r.CreatedAt,
			UpdatedAt:        r.UpdatedAt,
			WorkflowKey:      r.WorkflowKey,
			Title:            r.Title,
			Enabled:          r.Enabled,
			IsDefault:        r.IsDefault,
			Scene:            r.Scene,
			Manifest:         manifest,
			CurrentVersionID: curVerID,
			Version:          r.Version,
			ManifestHash:     r.ManifestHash,
		}
	}

	var nextCursor *string
	if hasMore && len(rows) > 0 {
		last := rows[len(rows)-1]
		c := encodeCursor(last.UpdatedAt, last.ID)
		nextCursor = &c
	}

	return views, nextCursor, hasMore, nil
}

func (r *Repository) CreateWorkflow(ctx context.Context, tenantID string, wf *d.AgentWorkflow, ver *d.WorkflowVersion) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	if wf.IsDefault {
		if err := db.Exec(`
			UPDATE agent_workflows
			SET is_default = false
			WHERE tenant_id = ? AND id <> ? AND scene = ? AND is_default = true AND deleted_at IS NULL
		`, tenantID, wf.ID, wf.Scene).Error; err != nil {
			return err
		}
	}

	manifestRaw, err := json.Marshal(ver.Manifest)
	if err != nil {
		return err
	}

	insertWfSQL := `
		INSERT INTO agent_workflows (id, tenant_id, created_at, updated_at, revision, workflow_key, title, enabled, is_default, scene, current_version_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`
	if err := db.Exec(insertWfSQL, wf.ID, tenantID, wf.CreatedAt, wf.UpdatedAt, wf.Revision, wf.WorkflowKey, wf.Title, wf.Enabled, wf.IsDefault, wf.Scene, wf.CurrentVersionID).Error; err != nil {
		return err
	}

	insertVerSQL := `
		INSERT INTO agent_workflow_versions (id, tenant_id, created_at, updated_at, workflow_id, version, manifest, manifest_hash)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`
	return db.Exec(insertVerSQL, ver.ID, tenantID, ver.CreatedAt, ver.UpdatedAt, wf.ID, ver.Version, JSONB(manifestRaw), ver.ManifestHash).Error
}

func (r *Repository) UpdateWorkflow(ctx context.Context, tenantID string, wf *d.AgentWorkflow, ver *d.WorkflowVersion, expectedRev int64) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	if wf.IsDefault {
		if err := db.Exec(`
			UPDATE agent_workflows
			SET is_default = false
			WHERE tenant_id = ? AND id <> ? AND scene = ? AND is_default = true AND deleted_at IS NULL
		`, tenantID, wf.ID, wf.Scene).Error; err != nil {
			return err
		}
	}

	manifestRaw, err := json.Marshal(ver.Manifest)
	if err != nil {
		return err
	}

	insertVerSQL := `
		INSERT INTO agent_workflow_versions (id, tenant_id, created_at, updated_at, workflow_id, version, manifest, manifest_hash)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`
	if err := db.Exec(insertVerSQL, ver.ID, tenantID, ver.CreatedAt, ver.UpdatedAt, wf.ID, ver.Version, JSONB(manifestRaw), ver.ManifestHash).Error; err != nil {
		return err
	}

	updateWfSQL := `
		UPDATE agent_workflows
		SET title = ?, enabled = ?, is_default = ?, scene = ?, current_version_id = ?, revision = revision + 1, updated_at = ?
		WHERE tenant_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL
	`
	res := db.Exec(updateWfSQL, wf.Title, wf.Enabled, wf.IsDefault, wf.Scene, ver.ID, wf.UpdatedAt, tenantID, wf.ID, expectedRev)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"expected": expectedRev})
	}
	return nil
}

// DeleteWorkflow retires the mutable head via CAS without touching immutable
// manifests or the runs bound to their workflow versions.
func (r *Repository) DeleteWorkflow(ctx context.Context, tenantID, id string, expectedRev int64) error {
	db, err := r.db(ctx, true)
	if err != nil {
		return err
	}

	now := time.Now().UTC()
	res := db.Exec(`UPDATE agent_workflows
		SET enabled = false, is_default = false, deleted_at = ?, updated_at = ?, revision = revision + 1
		WHERE tenant_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL`,
		now, now, tenantID, id, expectedRev)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return d.ErrVersionConflict(map[string]any{"expected": expectedRev})
	}
	if upd := db.Exec(`UPDATE agent_definitions
		SET default_workflow_id = NULL
		WHERE tenant_id = ? AND default_workflow_id = ?`,
		tenantID, id); upd.Error != nil {
		return upd.Error
	}
	return nil
}

func (r *Repository) ListCatalogWorkflows(ctx context.Context, tenantID string, query d.ListQuery) ([]d.CatalogWorkflow, *string, bool, error) {
	db, err := r.db(ctx, false)
	if err != nil {
		return nil, nil, false, err
	}

	limit := query.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}

	sql := `
		SELECT w.id, w.workflow_key, w.title, w.is_default, w.scene, w.current_version_id, v.manifest, w.updated_at
		FROM agent_workflows w
		JOIN agent_workflow_versions v ON v.tenant_id = w.tenant_id AND v.id = w.current_version_id
		WHERE w.tenant_id = ? AND w.enabled = true AND w.deleted_at IS NULL
	`
	args := []any{tenantID}

	if beforeTime, beforeID, hasCursor, err := parseListCursor(query); err != nil {
		return nil, nil, false, err
	} else if hasCursor {
		sql += " AND (w.updated_at < ? OR (w.updated_at = ? AND w.id < ?))"
		args = append(args, beforeTime, beforeTime, beforeID)
	}

	sql += " ORDER BY w.updated_at DESC, w.id DESC LIMIT ?"
	args = append(args, limit+1)

	type catalogWfRow struct {
		ID               string    `gorm:"column:id"`
		WorkflowKey      string    `gorm:"column:workflow_key"`
		Title            string    `gorm:"column:title"`
		IsDefault        bool      `gorm:"column:is_default"`
		Scene            string    `gorm:"column:scene"`
		CurrentVersionID string    `gorm:"column:current_version_id"`
		Manifest         JSONB     `gorm:"column:manifest"`
		UpdatedAt        time.Time `gorm:"column:updated_at"`
	}

	var rows []catalogWfRow
	if err := db.Raw(sql, args...).Scan(&rows).Error; err != nil {
		return nil, nil, false, err
	}

	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}

	defVerSet := make(map[string]struct{})
	parsedManifests := make([]d.WorkflowManifest, len(rows))
	for i, r := range rows {
		var manifest d.WorkflowManifest
		if len(r.Manifest) > 0 {
			if err := json.Unmarshal(r.Manifest, &manifest); err != nil {
				return nil, nil, false, err
			}
		}
		parsedManifests[i] = manifest
		for _, n := range manifest.Nodes {
			if n.DefinitionVersionID != nil && *n.DefinitionVersionID != "" {
				defVerSet[*n.DefinitionVersionID] = struct{}{}
			}
		}
	}

	type defMeta struct {
		DefinitionID    string    `gorm:"column:definition_id"`
		DefinitionKey   string    `gorm:"column:definition_key"`
		DefinitionTitle string    `gorm:"column:definition_title"`
		VersionID       string    `gorm:"column:version_id"`
		TaskKinds       TextArray `gorm:"column:task_kinds"`
	}
	defMetaByVerID := make(map[string]defMeta, len(defVerSet))
	if len(defVerSet) > 0 {
		verIDs := make([]string, 0, len(defVerSet))
		for id := range defVerSet {
			verIDs = append(verIDs, id)
		}
		var metas []defMeta
		if err := db.Raw(`
			SELECT dv.id AS version_id, dv.task_kinds, d.id AS definition_id, d.definition_key, d.title AS definition_title
			FROM agent_definition_versions dv
			JOIN agent_definitions d ON d.tenant_id = dv.tenant_id AND d.id = dv.definition_id
			WHERE dv.tenant_id = ? AND dv.id IN ? AND d.deleted_at IS NULL
		`, tenantID, verIDs).Scan(&metas).Error; err != nil {
			return nil, nil, false, err
		}
		for _, m := range metas {
			defMetaByVerID[m.VersionID] = m
		}
	}

	items := make([]d.CatalogWorkflow, len(rows))
	for i, r := range rows {
		manifest := parsedManifests[i]
		catNodes := make([]d.CatalogWorkflowNode, 0, len(manifest.Nodes))
		taskKindSet := make(map[string]struct{})
		taskKinds := make([]string, 0)
		for _, n := range manifest.Nodes {
			cn := d.CatalogWorkflowNode{
				NodeKey:   n.NodeKey,
				Role:      n.Role,
				DependsOn: n.DependsOn,
				Required:  n.Required,
			}
			if cn.DependsOn == nil {
				cn.DependsOn = []string{}
			}
			if n.DefinitionVersionID != nil {
				if meta, ok := defMetaByVerID[*n.DefinitionVersionID]; ok {
					cn.DefinitionID = meta.DefinitionID
					cn.DefinitionKey = meta.DefinitionKey
					cn.DefinitionTitle = meta.DefinitionTitle
					for _, tk := range meta.TaskKinds {
						if _, seen := taskKindSet[tk]; !seen {
							taskKindSet[tk] = struct{}{}
							taskKinds = append(taskKinds, tk)
						}
					}
				}
			}
			catNodes = append(catNodes, cn)
		}
		items[i] = d.CatalogWorkflow{
			ID:          r.ID,
			WorkflowKey: r.WorkflowKey,
			Title:       r.Title,
			VersionID:   r.CurrentVersionID,
			NodeCount:   len(catNodes),
			IsDefault:   r.IsDefault,
			Scene:       r.Scene,
			TaskKinds:   taskKinds,
			Nodes:       catNodes,
		}
	}

	var nextCursor *string
	if hasMore && len(rows) > 0 {
		last := rows[len(rows)-1]
		c := encodeCursor(last.UpdatedAt, last.ID)
		nextCursor = &c
	}

	return items, nextCursor, hasMore, nil
}
