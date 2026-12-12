-- +migrate Up
ALTER TABLE llm_providers
  DROP CONSTRAINT IF EXISTS llm_providers_protocol_check;

ALTER TABLE llm_providers
  ADD CONSTRAINT llm_providers_protocol_check
  CHECK (protocol IN (
    'openai',
    'responses',
    'openai_responses',
    'openai_decisions',
    'deepseek',
    'anthropic',
    'gemini',
    'interactions',
    'gemini_decisions',
    'ollama',
    'typesafe'
  ));

UPDATE llm_providers
SET protocol = 'responses',
    revision = revision + 1,
    updated_at = clock_timestamp()
WHERE protocol = 'openai_responses'
  AND deleted_at IS NULL;

-- +migrate Down
ALTER TABLE llm_providers
  DROP CONSTRAINT IF EXISTS llm_providers_protocol_check;

ALTER TABLE llm_providers
  ADD CONSTRAINT llm_providers_protocol_check
  CHECK (protocol IN (
    'openai',
    'openai_responses',
    'openai_decisions',
    'deepseek',
    'anthropic',
    'gemini',
    'gemini_decisions',
    'ollama',
    'typesafe'
  ));
