-- +migrate Up
BEGIN;

CREATE TABLE IF NOT EXISTS agent_web_search_providers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  provider_type text NOT NULL CHECK (provider_type IN ('bocha','tavily','exa','serper','brave','firecrawl','searxng')),
  title text NOT NULL,
  base_url text NOT NULL DEFAULT '',
  encrypted_api_keys text NOT NULL DEFAULT '',
  key_count integer NOT NULL DEFAULT 0,
  key_previews jsonb NOT NULL DEFAULT '[]'::jsonb,
  priority integer NOT NULL DEFAULT 100,
  enabled boolean NOT NULL DEFAULT true,
  revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_agent_web_search_providers_tenant_priority
  ON agent_web_search_providers (tenant_id, enabled, priority, created_at)
  WHERE deleted_at IS NULL;

COMMIT;

-- +migrate Down
BEGIN;

DROP INDEX IF EXISTS idx_agent_web_search_providers_tenant_priority;
DROP TABLE IF EXISTS agent_web_search_providers;

COMMIT;
