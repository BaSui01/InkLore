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
    'openai_image',
    'deepseek',
    'anthropic',
    'gemini',
    'interactions',
    'gemini_decisions',
    'ollama',
    'typesafe'
  ));

ALTER TABLE llm_models
  ADD COLUMN IF NOT EXISTS vendor text NOT NULL DEFAULT 'openai',
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE llm_models
  DROP CONSTRAINT IF EXISTS llm_models_thinking_efforts_check;

ALTER TABLE llm_models
  ADD CONSTRAINT llm_models_thinking_efforts_check CHECK (
    cardinality(supported_thinking_efforts) > 0
    AND supported_thinking_efforts <@ ARRAY['off','minimal','low','medium','high','xhigh','max']::text[]
  );

UPDATE llm_models m
SET vendor = CASE
  WHEN lower(m.upstream_name) LIKE '%jev%' OR lower(p.protocol) = 'typesafe' THEN 'typesafe'
  WHEN lower(m.upstream_name) LIKE '%gemini%' OR lower(m.upstream_name) LIKE '%gemma%' OR lower(p.protocol) IN ('gemini', 'interactions', 'gemini_decisions') THEN 'google'
  WHEN lower(m.upstream_name) LIKE '%claude%' OR lower(p.protocol) = 'anthropic' THEN 'anthropic'
  WHEN lower(m.upstream_name) LIKE '%deepseek%' THEN 'deepseek'
  WHEN lower(m.upstream_name) LIKE '%qwen%' THEN 'qwen'
  WHEN lower(m.upstream_name) LIKE '%gpt%' OR lower(m.upstream_name) ~ '^o[134]([-_]|$)' OR lower(p.protocol) IN ('openai', 'responses', 'openai_decisions', 'openai_image') THEN 'openai'
  ELSE COALESCE(NULLIF(lower(p.code), ''), 'custom')
END
FROM llm_providers p
WHERE m.provider_id = p.id
  AND m.tenant_id = p.tenant_id;

ALTER TABLE llm_channels
  ADD COLUMN IF NOT EXISTS protocol text NOT NULL DEFAULT 'openai';

ALTER TABLE llm_channels
  DROP CONSTRAINT IF EXISTS llm_channels_protocol_check;

ALTER TABLE llm_channels
  ADD CONSTRAINT llm_channels_protocol_check
  CHECK (protocol IN (
    'openai',
    'responses',
    'openai_responses',
    'openai_decisions',
    'openai_image',
    'deepseek',
    'anthropic',
    'gemini',
    'interactions',
    'gemini_decisions',
    'ollama',
    'typesafe'
  ));

UPDATE llm_channels c
SET protocol = CASE
  WHEN p.protocol = 'openai_responses' THEN 'responses'
  ELSE COALESCE(NULLIF(p.protocol, ''), 'openai')
END
FROM llm_providers p
WHERE c.provider_id = p.id
  AND c.tenant_id = p.tenant_id;

-- +migrate Down
ALTER TABLE llm_channels
  DROP CONSTRAINT IF EXISTS llm_channels_protocol_check,
  DROP COLUMN IF EXISTS protocol;

ALTER TABLE llm_models
  DROP CONSTRAINT IF EXISTS llm_models_thinking_efforts_check;

ALTER TABLE llm_models
  ADD CONSTRAINT llm_models_thinking_efforts_check CHECK (
    cardinality(supported_thinking_efforts) > 0
    AND supported_thinking_efforts <@ ARRAY['off','low','medium','high','xhigh']::text[]
  );

ALTER TABLE llm_models
  DROP COLUMN IF EXISTS metadata,
  DROP COLUMN IF EXISTS tags,
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS vendor;
