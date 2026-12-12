-- +migrate Up
BEGIN;

UPDATE agent_tool_versions AS tv
SET input_schema = '{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["search","list","read","save_note"]},"scope":{"type":"string","enum":["all","novel","global"]},"doc_id":{"type":"string","maxLength":64},"query":{"type":"string","maxLength":500},"keyword":{"type":"string","maxLength":200},"category":{"type":"string","enum":["style_bible","research","world_doc","glossary","web_note"]},"title":{"type":"string","maxLength":160},"content":{"type":"string","maxLength":200000},"source_url":{"type":"string","maxLength":2048},"tags":{"type":"array","maxItems":20,"items":{"type":"string","maxLength":40}},"pinned":{"type":"boolean"},"pinned_only":{"type":"boolean"},"limit":{"type":"integer","minimum":1,"maximum":100},"max_chars":{"type":"integer","minimum":200,"maximum":20000}},"required":["action"]}'::jsonb
FROM agent_tools AS t
WHERE tv.tool_id = t.id
  AND tv.id = t.current_version_id
  AND tv.mcp_server_id IS NULL
  AND t.tool_key = 'novel_knowledge';

COMMIT;

-- +migrate Down
BEGIN;
SELECT 1;
COMMIT;
