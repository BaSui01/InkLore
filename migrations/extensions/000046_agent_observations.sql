-- +migrate Up
BEGIN;
CREATE TABLE agent_tool_results (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL, run_id uuid NOT NULL, node_id uuid NOT NULL,
 tool_version_id uuid NOT NULL, novel_id uuid,
 body text NOT NULL CHECK(octet_length(body)<=524288),
 digest char(64) NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,run_id,node_id) REFERENCES agent_run_nodes(tenant_id,run_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,tool_version_id) REFERENCES agent_tool_versions(tenant_id,id)
);
CREATE INDEX agent_tool_results_scope ON agent_tool_results(tenant_id,run_id,node_id);
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='inklore_runtime') THEN
   GRANT SELECT,INSERT ON agent_tool_results TO inklore_runtime;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='inklore_retention') THEN
   GRANT SELECT,DELETE ON agent_tool_results TO inklore_retention;
 END IF;
END $$;
COMMIT;
