-- +migrate Up
BEGIN;

-- 1. 归一化存量供应商协议并收敛为 AGENTS.md 唯一授权集合 (openai / anthropic / gemini / typesafe)
ALTER TABLE llm_providers
  DROP CONSTRAINT IF EXISTS llm_providers_protocol_check;

UPDATE llm_providers
SET protocol = CASE
  WHEN protocol IN ('openai_responses', 'responses', 'openai_decisions', 'openai_image', 'deepseek', 'ollama') THEN 'openai'
  WHEN protocol IN ('interactions', 'gemini_decisions') THEN 'gemini'
  ELSE protocol
END
WHERE protocol NOT IN ('openai', 'anthropic', 'gemini', 'typesafe');

ALTER TABLE llm_providers
  ADD CONSTRAINT llm_providers_protocol_check
  CHECK (protocol IN ('openai', 'anthropic', 'gemini', 'typesafe'));

-- 2. 归一化存量渠道传输协议，废除静默 DEFAULT 'openai'，实施严格枚举检查
ALTER TABLE llm_channels
  DROP CONSTRAINT IF EXISTS llm_channels_protocol_check,
  ALTER COLUMN protocol DROP DEFAULT;

UPDATE llm_channels c
SET protocol = CASE
  WHEN c.protocol = 'openai_responses' THEN 'responses'
  WHEN c.protocol IN ('openai_decisions', 'openai_image', 'deepseek', 'ollama') THEN 'openai'
  WHEN c.protocol = 'gemini_interactions' THEN 'interactions'
  WHEN c.protocol = 'gemini_decisions' THEN 'gemini'
  WHEN c.protocol IS NULL OR btrim(c.protocol) = '' THEN p.protocol
  ELSE c.protocol
END
FROM llm_providers p
WHERE c.provider_id = p.id
  AND c.tenant_id = p.tenant_id;

ALTER TABLE llm_channels
  ALTER COLUMN protocol SET NOT NULL,
  ADD CONSTRAINT llm_channels_protocol_check
  CHECK (protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe'));

-- 3. 清理 llm_models 静默 DEFAULT 与历史硬编码约束 (16384 / 1536 / audio / video)
ALTER TABLE llm_models
  ALTER COLUMN vendor DROP DEFAULT,
  ALTER COLUMN model_type DROP DEFAULT;

UPDATE llm_models m
SET vendor = lower(btrim(p.code))
FROM llm_providers p
WHERE m.provider_id = p.id
  AND m.tenant_id = p.tenant_id
  AND (m.vendor IS NULL OR btrim(m.vendor) = '');

UPDATE llm_models
SET model_type = 'llm'
WHERE model_type IN ('audio', 'video');

UPDATE llm_models
SET capabilities = array_remove(array_remove(capabilities, 'audio'), 'video')
WHERE 'audio' = ANY(capabilities) OR 'video' = ANY(capabilities);

UPDATE llm_models
SET capabilities = CASE model_type
  WHEN 'llm' THEN (
    SELECT CASE WHEN 'text' = ANY(filtered) THEN filtered ELSE array_prepend('text', filtered) END
    FROM (
      SELECT COALESCE(ARRAY(
        SELECT DISTINCT c
        FROM unnest(capabilities) AS c
        WHERE c = ANY(ARRAY['text','vision','tools','structured','reasoning']::text[])
      ), ARRAY[]::text[]) AS filtered
    ) s
  )
  WHEN 'image' THEN CASE WHEN 'vision' = ANY(capabilities) THEN ARRAY['image','vision']::text[] ELSE ARRAY['image']::text[] END
  WHEN 'decision' THEN CASE WHEN 'vision' = ANY(capabilities) THEN ARRAY['decision','vision']::text[] ELSE ARRAY['decision']::text[] END
  WHEN 'embedding' THEN CASE WHEN 'vision' = ANY(capabilities) THEN ARRAY['embedding','vision']::text[] ELSE ARRAY['embedding']::text[] END
  WHEN 'rerank' THEN ARRAY['rerank']::text[]
  ELSE capabilities
END;

UPDATE llm_models
SET supported_thinking_efforts = ARRAY['off']::text[],
    default_thinking_effort = 'off'
WHERE model_type <> 'llm'
  AND (supported_thinking_efforts <> ARRAY['off']::text[] OR default_thinking_effort <> 'off');

UPDATE llm_models
SET supported_thinking_efforts = array_append(supported_thinking_efforts, default_thinking_effort)
WHERE model_type = 'llm'
  AND default_thinking_effort = ANY(ARRAY['off','minimal','low','medium','high','xhigh','max']::text[])
  AND NOT (default_thinking_effort = ANY(supported_thinking_efforts));

UPDATE llm_task_policy_versions
SET required_capabilities = array_remove(array_remove(required_capabilities, 'audio'), 'video')
WHERE 'audio' = ANY(required_capabilities) OR 'video' = ANY(required_capabilities);

-- 释放 llm_models 与 llm_task_policy_versions 上所有旧 CHECK 约束
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT c.conname, t.relname
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    WHERE t.relname IN ('llm_models', 'llm_task_policy_versions')
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) LIKE '%context_window%'
        OR pg_get_constraintdef(c.oid) LIKE '%max_output_tokens%'
        OR pg_get_constraintdef(c.oid) LIKE '%embedding_dimensions%'
        OR pg_get_constraintdef(c.oid) LIKE '%capabilities%'
        OR pg_get_constraintdef(c.oid) LIKE '%model_type%'
        OR pg_get_constraintdef(c.oid) LIKE '%supported_thinking_efforts%'
      )
  ) LOOP
    EXECUTE 'ALTER TABLE ' || quote_ident(r.relname) || ' DROP CONSTRAINT ' || quote_ident(r.conname);
  END LOOP;
END$$;

-- 确保 context_window >= 2 且满足 max_output_tokens < context_window
UPDATE llm_models
SET context_window = 2
WHERE context_window < 2;

-- 判别式决策、嵌入、重排模型无生成式输出 Token，统一归零
UPDATE llm_models
SET max_output_tokens = 0
WHERE model_type IN ('decision', 'embedding', 'rerank')
  AND max_output_tokens <> 0;

UPDATE llm_models
SET max_output_tokens = 1
WHERE model_type = 'llm'
  AND max_output_tokens < 1;

UPDATE llm_models
SET context_window = LEAST(10000000, max_output_tokens + 1)
WHERE max_output_tokens >= context_window;

-- 确保存量嵌入模型拥有合法维度，非嵌入模型维度为空
UPDATE llm_models
SET embedding_dimensions = 1536
WHERE model_type = 'embedding'
  AND embedding_dimensions IS NULL;

UPDATE llm_models
SET embedding_dimensions = 64
WHERE model_type = 'embedding'
  AND embedding_dimensions < 64;

UPDATE llm_models
SET embedding_dimensions = 8192
WHERE model_type = 'embedding'
  AND embedding_dimensions > 8192;

UPDATE llm_models
SET embedding_dimensions = NULL
WHERE model_type <> 'embedding'
  AND embedding_dimensions IS NOT NULL;

-- 重建单标准强约束与存储生成列 max_input_tokens
ALTER TABLE llm_models
  DROP CONSTRAINT IF EXISTS llm_models_vendor_nonempty_check,
  ADD CONSTRAINT llm_models_vendor_nonempty_check CHECK (length(btrim(vendor)) > 0),
  DROP CONSTRAINT IF EXISTS llm_models_metadata_object_check,
  ADD CONSTRAINT llm_models_metadata_object_check CHECK (jsonb_typeof(metadata) = 'object'),
  ADD CONSTRAINT llm_models_model_type_check CHECK (
    model_type IN ('llm', 'image', 'decision', 'embedding', 'rerank')
  ),
  ADD CONSTRAINT llm_models_token_bounds_check CHECK (
    context_window BETWEEN 2 AND 10000000
    AND max_output_tokens BETWEEN 0 AND 1000000
    AND max_output_tokens < context_window
    AND (model_type <> 'llm' OR max_output_tokens >= 1)
    AND (model_type NOT IN ('decision', 'embedding', 'rerank') OR max_output_tokens = 0)
  ),
  ADD COLUMN IF NOT EXISTS max_input_tokens integer
    GENERATED ALWAYS AS (context_window - max_output_tokens) STORED,
  DROP CONSTRAINT IF EXISTS llm_models_max_input_tokens_positive_check,
  ADD CONSTRAINT llm_models_max_input_tokens_positive_check CHECK (max_input_tokens >= 1),
  ADD CONSTRAINT llm_models_embedding_dimensions_model_type_check CHECK (
    (model_type = 'embedding') = (embedding_dimensions IS NOT NULL)
    AND (embedding_dimensions IS NULL OR embedding_dimensions BETWEEN 64 AND 8192)
  ),
  ADD CONSTRAINT llm_models_thinking_efforts_check CHECK (
    cardinality(supported_thinking_efforts) > 0
    AND supported_thinking_efforts <@ ARRAY['off','minimal','low','medium','high','xhigh','max']::text[]
    AND default_thinking_effort = ANY(supported_thinking_efforts)
    AND (model_type = 'llm' OR supported_thinking_efforts = ARRAY['off']::text[])
  ),
  ADD CONSTRAINT llm_models_capabilities_check CHECK (
    cardinality(capabilities) > 0
    AND capabilities <@ ARRAY['text','vision','image','embedding','rerank','decision','tools','structured','reasoning']::text[]
    AND (model_type <> 'rerank' OR capabilities = ARRAY['rerank']::text[])
    AND (model_type <> 'embedding' OR ('embedding' = ANY(capabilities) AND capabilities <@ ARRAY['embedding','vision']::text[]))
    AND (model_type <> 'decision' OR ('decision' = ANY(capabilities) AND capabilities <@ ARRAY['decision','vision']::text[]))
    AND (model_type <> 'image' OR ('image' = ANY(capabilities) AND capabilities <@ ARRAY['image','vision']::text[]))
    AND (model_type <> 'llm' OR ('text' = ANY(capabilities) AND capabilities <@ ARRAY['text','vision','tools','structured','reasoning']::text[]))
  );

ALTER TABLE llm_task_policy_versions
  ADD CONSTRAINT llm_task_policy_versions_max_output_tokens_check
    CHECK (max_output_tokens BETWEEN 1 AND 1000000),
  ADD CONSTRAINT llm_task_policy_versions_required_capabilities_check
    CHECK (required_capabilities <@ ARRAY['text','vision','image','embedding','rerank','decision','tools','structured','reasoning']::text[]);

-- 4. 补齐 000017 新增映射表 llm_channel_models 的显式角色权限（对齐 000009_permissions.sql）
REVOKE ALL ON llm_channel_models FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON llm_channel_models TO inklore_runtime;
    REVOKE DELETE ON llm_channel_models FROM inklore_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_retention') THEN
    GRANT SELECT, DELETE ON llm_channel_models TO inklore_retention;
  END IF;
END$$;

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE llm_task_policy_versions
  DROP CONSTRAINT IF EXISTS llm_task_policy_versions_max_output_tokens_check,
  DROP CONSTRAINT IF EXISTS llm_task_policy_versions_required_capabilities_check,
  ADD CONSTRAINT llm_task_policy_versions_max_output_tokens_check
    CHECK (max_output_tokens BETWEEN 1 AND 16384),
  ADD CONSTRAINT llm_task_policy_versions_required_capabilities_check
    CHECK (required_capabilities <@ ARRAY['text','vision','image','embedding','rerank','decision','video','audio','tools','structured','reasoning']::text[]);

ALTER TABLE llm_models
  DROP CONSTRAINT IF EXISTS llm_models_max_input_tokens_positive_check,
  DROP COLUMN IF EXISTS max_input_tokens,
  DROP CONSTRAINT IF EXISTS llm_models_vendor_nonempty_check,
  DROP CONSTRAINT IF EXISTS llm_models_metadata_object_check,
  DROP CONSTRAINT IF EXISTS llm_models_model_type_check,
  DROP CONSTRAINT IF EXISTS llm_models_token_bounds_check,
  DROP CONSTRAINT IF EXISTS llm_models_embedding_dimensions_model_type_check,
  DROP CONSTRAINT IF EXISTS llm_models_thinking_efforts_check,
  DROP CONSTRAINT IF EXISTS llm_models_capabilities_check,
  ALTER COLUMN vendor SET DEFAULT 'openai',
  ALTER COLUMN model_type SET DEFAULT 'llm',
  ADD CONSTRAINT llm_models_model_type_check CHECK (
    model_type IN ('llm','image','embedding','rerank','decision','audio','video')
  ),
  ADD CONSTRAINT llm_models_thinking_efforts_check CHECK (
    cardinality(supported_thinking_efforts) > 0
    AND supported_thinking_efforts <@ ARRAY['off','minimal','low','medium','high','xhigh','max']::text[]
  ),
  ADD CONSTRAINT llm_models_capabilities_check CHECK (
    cardinality(capabilities) > 0
    AND capabilities <@ ARRAY['text','vision','image','embedding','rerank','decision','video','audio','tools','structured','reasoning']::text[]
  );

ALTER TABLE llm_channels
  DROP CONSTRAINT IF EXISTS llm_channels_protocol_check,
  ALTER COLUMN protocol SET DEFAULT 'openai',
  ADD CONSTRAINT llm_channels_protocol_check CHECK (protocol IN (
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

ALTER TABLE llm_providers
  DROP CONSTRAINT IF EXISTS llm_providers_protocol_check,
  ADD CONSTRAINT llm_providers_protocol_check CHECK (protocol IN (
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

COMMIT;
