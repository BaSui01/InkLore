-- Never infer the intended audience of a previously tenant-only credential.
-- Keep old ciphertext for audit, but require an explicit new binding and new
-- tool versions. A zero revision on historical MCP tools cannot be dispatched.
ALTER TABLE agent_mcp_servers ADD COLUMN credential_bound boolean NOT NULL DEFAULT false;
UPDATE agent_mcp_servers
SET enabled = false, revision = revision + 1, updated_at = clock_timestamp()
WHERE deleted_at IS NULL AND enabled;
ALTER TABLE agent_mcp_servers ADD CONSTRAINT agent_mcp_enabled_binding CHECK (NOT enabled OR credential_bound OR deleted_at IS NOT NULL);

ALTER TABLE agent_tool_versions ADD COLUMN mcp_server_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE agent_tool_versions ADD CONSTRAINT agent_mcp_version_pinned
CHECK ((mcp_server_id IS NULL AND mcp_server_revision = 0)
    OR (mcp_server_id IS NOT NULL AND mcp_server_revision > 0)) NOT VALID;

-- Quotas span workers and aliases of a remote tool. Holds expire if a worker
-- disappears. Released slots still count towards the rolling minute.
CREATE TABLE agent_mcp_tool_admissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
    target_hash text NOT NULL,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_until timestamptz NOT NULL
);
CREATE INDEX agent_mcp_tool_admissions_scope ON agent_mcp_tool_admissions(tenant_id, target_hash, started_at);
