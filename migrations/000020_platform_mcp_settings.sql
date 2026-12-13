-- Platform hot-reloadable project Ops MCP server settings (singleton row id = 1 with CAS revision).
BEGIN;

CREATE TABLE IF NOT EXISTS platform_mcp_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT true,
  read_only boolean NOT NULL DEFAULT false,
  routing_headers boolean NOT NULL DEFAULT false,
  allowed_origins text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO platform_mcp_settings (id, enabled, read_only, routing_headers, allowed_origins, revision)
VALUES (1, true, false, false, '', 1)
ON CONFLICT (id) DO NOTHING;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON platform_mcp_settings TO inklore_runtime;
  END IF;
END $$;

COMMIT;
