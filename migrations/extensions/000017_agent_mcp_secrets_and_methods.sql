-- 扩展代理 MCP 服务器支持 AES-256-GCM Secret Store 凭据与只读资源方法（resources/list, resources/read）。

ALTER TABLE agent_mcp_servers
  ADD COLUMN IF NOT EXISTS secret_kind text NOT NULL DEFAULT 'env_ref' CHECK (secret_kind IN ('env_ref', 'secret_store')),
  ADD COLUMN IF NOT EXISTS encrypted_secret text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS secret_fingerprint text;

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'agent_mcp_servers'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%allowed_methods%'
  LOOP
    EXECUTE format('ALTER TABLE agent_mcp_servers DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE agent_mcp_servers
  ADD CONSTRAINT agent_mcp_servers_allowed_methods_check
  CHECK (allowed_methods <@ ARRAY['tools/list', 'tools/call', 'resources/list', 'resources/read']::text[]);
