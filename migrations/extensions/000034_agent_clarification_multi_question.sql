-- +migrate Up
BEGIN;

ALTER TABLE agent_run_questions DROP CONSTRAINT IF EXISTS agent_run_questions_answer_check;
ALTER TABLE agent_run_questions ADD CONSTRAINT agent_run_questions_answer_check
  CHECK ((answer IS NULL) OR (jsonb_typeof(answer) = ANY (ARRAY['string'::text, 'array'::text, 'object'::text]) AND octet_length(answer::text) <= 8192));

ALTER TABLE agent_run_questions DROP CONSTRAINT IF EXISTS agent_run_questions_response_schema_check;
ALTER TABLE agent_run_questions ADD CONSTRAINT agent_run_questions_response_schema_check
  CHECK (jsonb_typeof(response_schema) = 'object'::text AND octet_length(response_schema::text) <= 24576);

ALTER TABLE agent_run_questions DROP CONSTRAINT IF EXISTS agent_run_questions_context_summary_check;
ALTER TABLE agent_run_questions ADD CONSTRAINT agent_run_questions_context_summary_check
  CHECK (length(context_summary) <= 2000);

UPDATE agent_tool_versions AS tv
SET input_schema = '{"type":"object","additionalProperties":false,"properties":{"title_key":{"type":"string","maxLength":160},"help_key":{"type":"string","maxLength":160},"context_summary":{"type":"string","maxLength":2000},"response_schema":{"type":"object"},"options":{"type":"array","maxItems":20,"items":{"type":"object","additionalProperties":false,"properties":{"value":{"type":"string","maxLength":200},"label_key":{"type":"string","maxLength":160}},"required":["value","label_key"]}},"allow_custom":{"type":"boolean"},"questions":{"type":"array","minItems":1,"maxItems":6,"items":{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string","maxLength":64},"tab_label":{"type":"string","maxLength":40},"prompt":{"type":"string","maxLength":1000},"response_schema":{"type":"object"},"options":{"type":"array","maxItems":20,"items":{"type":"object","additionalProperties":false,"properties":{"value":{"type":"string","maxLength":200},"label_key":{"type":"string","maxLength":160}},"required":["value","label_key"]}},"allow_custom":{"type":"boolean"}},"required":["prompt","response_schema"]}}}}'::jsonb
FROM agent_tools AS t
WHERE tv.tool_id = t.id
  AND tv.id = t.current_version_id
  AND tv.mcp_server_id IS NULL
  AND t.tool_key = 'ask_user';

COMMIT;

-- +migrate Down
BEGIN;
SELECT 1;
COMMIT;
