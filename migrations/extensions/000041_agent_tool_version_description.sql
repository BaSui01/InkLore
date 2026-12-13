-- +migrate Up
BEGIN;

-- Remote MCP tools advertise a description that tells the model when and how
-- to call them. Persist it per immutable tool version so the frozen version a
-- run executes carries the same guidance the model saw.
ALTER TABLE agent_tool_versions
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE agent_tool_versions DROP CONSTRAINT IF EXISTS agent_tool_versions_description_length_check;
ALTER TABLE agent_tool_versions ADD CONSTRAINT agent_tool_versions_description_length_check
  CHECK (char_length(description) <= 4000);

COMMIT;

-- +migrate Down
BEGIN;
ALTER TABLE agent_tool_versions DROP CONSTRAINT IF EXISTS agent_tool_versions_description_length_check;
ALTER TABLE agent_tool_versions DROP COLUMN IF EXISTS description;
COMMIT;
