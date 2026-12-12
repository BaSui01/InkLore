-- +migrate Up
BEGIN;

ALTER TABLE agent_creator_preferences
  ADD COLUMN IF NOT EXISTS temperature DOUBLE PRECISION NULL;

CREATE TABLE IF NOT EXISTS agent_creator_workspace_prefs (
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  owner_user_id UUID NOT NULL REFERENCES platform_users(id),
  scope_key VARCHAR(64) NOT NULL,
  lead_model_id UUID NULL,
  decision_model_id UUID NULL,
  thinking_enabled BOOLEAN NULL,
  reasoning_effort VARCHAR(24) NOT NULL DEFAULT '',
  service_tier VARCHAR(24) NOT NULL DEFAULT '',
  temperature DOUBLE PRECISION NULL,
  approval_mode VARCHAR(32) NOT NULL DEFAULT '',
  web_search_enabled BOOLEAN NOT NULL DEFAULT true,
  mcp_enabled BOOLEAN NOT NULL DEFAULT true,
  max_budget_micros BIGINT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, owner_user_id, scope_key)
);

CREATE TABLE IF NOT EXISTS agent_creator_novel_agent_prefs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  owner_user_id UUID NOT NULL REFERENCES platform_users(id),
  novel_id UUID NOT NULL,
  definition_id UUID NOT NULL,
  model_id UUID NULL,
  thinking_enabled BOOLEAN NULL,
  reasoning_effort VARCHAR(24) NOT NULL DEFAULT '',
  service_tier VARCHAR(24) NOT NULL DEFAULT '',
  temperature DOUBLE PRECISION NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_creator_novel_agent_prefs UNIQUE (tenant_id, owner_user_id, novel_id, definition_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_creator_novel_agent_prefs_lookup
  ON agent_creator_novel_agent_prefs (tenant_id, owner_user_id, novel_id);

ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS agent_overrides JSONB NULL,
  ADD COLUMN IF NOT EXISTS decision_model_id UUID NULL,
  ADD COLUMN IF NOT EXISTS temperature DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS web_search_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS mcp_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS max_budget_micros BIGINT NULL;

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE agent_runs
  DROP COLUMN IF EXISTS max_budget_micros,
  DROP COLUMN IF EXISTS mcp_enabled,
  DROP COLUMN IF EXISTS web_search_enabled,
  DROP COLUMN IF EXISTS temperature,
  DROP COLUMN IF EXISTS decision_model_id,
  DROP COLUMN IF EXISTS agent_overrides;

DROP INDEX IF EXISTS idx_agent_creator_novel_agent_prefs_lookup;
DROP TABLE IF EXISTS agent_creator_novel_agent_prefs;
DROP TABLE IF EXISTS agent_creator_workspace_prefs;

ALTER TABLE agent_creator_preferences
  DROP COLUMN IF EXISTS temperature;

COMMIT;
