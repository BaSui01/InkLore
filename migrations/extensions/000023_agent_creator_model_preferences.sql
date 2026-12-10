-- +migrate Up
BEGIN;

CREATE TABLE IF NOT EXISTS agent_creator_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  owner_user_id UUID NOT NULL REFERENCES platform_users(id),
  definition_id UUID NOT NULL,
  model_id UUID NULL,
  thinking_enabled BOOLEAN NULL,
  reasoning_effort VARCHAR(24) NOT NULL DEFAULT '',
  service_tier VARCHAR(24) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_creator_preferences_owner_def UNIQUE (tenant_id, owner_user_id, definition_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_creator_preferences_owner
  ON agent_creator_preferences (tenant_id, owner_user_id);

COMMIT;

-- +migrate Down
BEGIN;

DROP INDEX IF EXISTS idx_agent_creator_preferences_owner;
DROP TABLE IF EXISTS agent_creator_preferences;

COMMIT;
