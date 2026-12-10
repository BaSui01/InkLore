-- +migrate Up
BEGIN;

ALTER TABLE agent_definitions
  ADD COLUMN IF NOT EXISTS node_role VARCHAR(32) NOT NULL DEFAULT 'writer',
  ADD COLUMN IF NOT EXISTS is_orchestrator BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_default_orchestrator BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS default_workflow_id UUID NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'agent_definitions'::regclass
      AND conname = 'chk_agent_definitions_node_role'
  ) THEN
    ALTER TABLE agent_definitions
      ADD CONSTRAINT chk_agent_definitions_node_role
      CHECK (node_role IN ('supervisor', 'structure', 'writer', 'polisher', 'reviewer', 'tool'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_definitions_default_orchestrator
  ON agent_definitions (tenant_id)
  WHERE is_default_orchestrator = true AND deleted_at IS NULL;

ALTER TABLE agent_workflows
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS scene VARCHAR(32) NOT NULL DEFAULT 'general';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'agent_workflows'::regclass
      AND conname = 'chk_agent_workflows_scene'
  ) THEN
    ALTER TABLE agent_workflows
      ADD CONSTRAINT chk_agent_workflows_scene
      CHECK (scene IN ('general', 'workspace', 'chapter'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_workflows_default_scene
  ON agent_workflows (tenant_id, scene)
  WHERE is_default = true AND deleted_at IS NULL;

-- Backfill node_role and orchestrator flags purely from existing tool bindings and task_kinds.
UPDATE agent_definitions d
SET
  is_orchestrator = true,
  node_role = 'supervisor'
FROM agent_definition_versions v
WHERE d.tenant_id = v.tenant_id
  AND d.current_version_id = v.id
  AND d.deleted_at IS NULL
  AND EXISTS (
    SELECT 1
    FROM agent_tool_versions tv
    JOIN agent_tools t ON t.tenant_id = tv.tenant_id AND t.id = tv.tool_id
    WHERE tv.tenant_id = d.tenant_id
      AND tv.id = ANY(v.tool_version_ids)
      AND t.tool_key = 'delegate_subagent'
      AND t.deleted_at IS NULL
  );

UPDATE agent_definitions d
SET
  is_orchestrator = CASE
    WHEN d.is_orchestrator THEN true
    WHEN 'outline_suggest' = ANY(v.task_kinds) AND EXISTS (
      SELECT 1
      FROM agent_tool_versions tv
      JOIN agent_tools t ON t.tenant_id = tv.tenant_id AND t.id = tv.tool_id
      WHERE tv.tenant_id = d.tenant_id
        AND tv.id = ANY(v.tool_version_ids)
        AND t.tool_key IN ('ask_user', 'delegate_subagent')
        AND t.deleted_at IS NULL
    ) THEN true
    ELSE false
  END,
  node_role = CASE
    WHEN d.is_orchestrator THEN 'supervisor'
    WHEN 'outline_suggest' = ANY(v.task_kinds) AND EXISTS (
      SELECT 1
      FROM agent_tool_versions tv
      JOIN agent_tools t ON t.tenant_id = tv.tenant_id AND t.id = tv.tool_id
      WHERE tv.tenant_id = d.tenant_id
        AND tv.id = ANY(v.tool_version_ids)
        AND t.tool_key IN ('ask_user', 'delegate_subagent')
        AND t.deleted_at IS NULL
    ) THEN 'supervisor'
    WHEN EXISTS (SELECT 1 FROM unnest(v.task_kinds) k WHERE k LIKE 'compliance_%') THEN 'reviewer'
    WHEN v.task_kinds <@ ARRAY['outline_suggest', 'worldview_suggest', 'inspiration_analyze']::text[] THEN 'structure'
    WHEN v.task_kinds <@ ARRAY['chapter_rewrite']::text[] THEN 'polisher'
    ELSE 'writer'
  END
FROM agent_definition_versions v
WHERE d.tenant_id = v.tenant_id
  AND d.current_version_id = v.id
  AND d.deleted_at IS NULL
  AND d.node_role = 'writer';

WITH ranked_orchestrators AS (
  SELECT
    d.id,
    d.tenant_id,
    ROW_NUMBER() OVER (
      PARTITION BY d.tenant_id
      ORDER BY
        CASE WHEN d.is_orchestrator THEN 0 ELSE 1 END,
        CASE WHEN 'outline_suggest' = ANY(v.task_kinds) THEN 0 ELSE 1 END,
        d.updated_at DESC,
        d.id DESC
    ) AS rn
  FROM agent_definitions d
  JOIN agent_definition_versions v
    ON v.tenant_id = d.tenant_id AND v.id = d.current_version_id
  WHERE d.deleted_at IS NULL
    AND d.enabled = true
    AND (d.is_orchestrator = true OR 'outline_suggest' = ANY(v.task_kinds))
    AND NOT EXISTS (
      SELECT 1
      FROM agent_definitions existing
      WHERE existing.tenant_id = d.tenant_id
        AND existing.is_default_orchestrator = true
        AND existing.deleted_at IS NULL
    )
)
UPDATE agent_definitions d
SET
  is_default_orchestrator = true,
  is_orchestrator = true,
  node_role = 'supervisor'
FROM ranked_orchestrators r
WHERE d.id = r.id
  AND d.tenant_id = r.tenant_id
  AND r.rn = 1;

-- Backfill workflow scene purely from the task_kinds of referenced node definitions.
WITH wf_task_kinds AS (
  SELECT
    w.id,
    w.tenant_id,
    COALESCE(array_agg(DISTINCT tk) FILTER (WHERE tk IS NOT NULL), '{}'::text[]) AS all_kinds
  FROM agent_workflows w
  JOIN agent_workflow_versions wv
    ON wv.tenant_id = w.tenant_id AND wv.id = w.current_version_id
  LEFT JOIN LATERAL jsonb_array_elements(COALESCE(wv.manifest->'nodes', '[]'::jsonb)) AS node(elem) ON true
  LEFT JOIN agent_definition_versions dv
    ON dv.tenant_id = w.tenant_id
    AND (node.elem->>'definition_version_id') ~* '^[0-9a-f-]{36}$'
    AND dv.id = (node.elem->>'definition_version_id')::uuid
  LEFT JOIN LATERAL unnest(COALESCE(dv.task_kinds, '{}'::text[])) AS tk ON true
  WHERE w.deleted_at IS NULL
  GROUP BY w.id, w.tenant_id
)
UPDATE agent_workflows w
SET scene = CASE
  WHEN (wt.all_kinds && ARRAY['chapter_draft', 'chapter_rewrite', 'compliance_audit', 'compliance_rewrite']::text[])
    AND NOT ('outline_suggest' = ANY(wt.all_kinds)) THEN 'chapter'
  WHEN (wt.all_kinds && ARRAY['outline_suggest', 'worldview_suggest', 'inspiration_analyze']::text[])
    AND NOT ('chapter_draft' = ANY(wt.all_kinds)) THEN 'workspace'
  ELSE 'general'
END
FROM wf_task_kinds wt
WHERE w.id = wt.id
  AND w.tenant_id = wt.tenant_id
  AND w.scene = 'general';

WITH ranked_workflows AS (
  SELECT
    w.id,
    w.tenant_id,
    w.scene,
    ROW_NUMBER() OVER (
      PARTITION BY w.tenant_id, w.scene
      ORDER BY w.updated_at DESC, w.id DESC
    ) AS rn
  FROM agent_workflows w
  WHERE w.deleted_at IS NULL
    AND w.enabled = true
    AND w.scene IN ('workspace', 'chapter')
    AND NOT EXISTS (
      SELECT 1
      FROM agent_workflows existing
      WHERE existing.tenant_id = w.tenant_id
        AND existing.scene = w.scene
        AND existing.is_default = true
        AND existing.deleted_at IS NULL
    )
)
UPDATE agent_workflows w
SET is_default = true
FROM ranked_workflows r
WHERE w.id = r.id
  AND w.tenant_id = r.tenant_id
  AND r.rn = 1;

COMMIT;

-- +migrate Down
BEGIN;

DROP INDEX IF EXISTS uq_agent_workflows_default_scene;
ALTER TABLE agent_workflows
  DROP CONSTRAINT IF EXISTS chk_agent_workflows_scene,
  DROP COLUMN IF EXISTS scene,
  DROP COLUMN IF EXISTS is_default;

DROP INDEX IF EXISTS uq_agent_definitions_default_orchestrator;
ALTER TABLE agent_definitions
  DROP CONSTRAINT IF EXISTS chk_agent_definitions_node_role,
  DROP COLUMN IF EXISTS default_workflow_id,
  DROP COLUMN IF EXISTS is_default_orchestrator,
  DROP COLUMN IF EXISTS is_orchestrator,
  DROP COLUMN IF EXISTS node_role;

COMMIT;
