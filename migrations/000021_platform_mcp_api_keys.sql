-- Admin Ops MCP API keys (hashed at rest with SHA-256; never stores plaintext keys).
BEGIN;

CREATE TABLE IF NOT EXISTS platform_mcp_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  read_only boolean NOT NULL DEFAULT false,
  expires_at timestamptz NULL,
  last_used_at timestamptz NULL,
  revoked_at timestamptz NULL,
  revoked_by uuid NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_platform_mcp_api_keys_tenant_created
  ON platform_mcp_api_keys (tenant_id, created_at DESC);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON platform_mcp_api_keys TO inklore_runtime;
  END IF;
END $$;

COMMIT;
