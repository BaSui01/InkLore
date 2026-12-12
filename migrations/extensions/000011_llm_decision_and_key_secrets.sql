-- +migrate Up
BEGIN;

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

ALTER TABLE llm_keys
  ADD COLUMN IF NOT EXISTS encrypted_secret text NOT NULL DEFAULT '';

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE llm_keys
  DROP COLUMN IF EXISTS encrypted_secret;

ALTER TABLE llm_providers
  DROP CONSTRAINT IF EXISTS llm_providers_protocol_check;

ALTER TABLE llm_providers
  ADD CONSTRAINT llm_providers_protocol_check
  CHECK (protocol IN ('openai', 'deepseek', 'anthropic', 'gemini', 'ollama'));

COMMIT;
