-- +migrate Up
BEGIN;

-- 1. llm_channel_models: 支持单渠道多协议路由（同一渠道/同一模型可按不同协议暴露）
ALTER TABLE llm_channel_models
  ADD COLUMN IF NOT EXISTS protocol text;

UPDATE llm_channel_models cm
SET protocol = c.protocol
FROM llm_channels c
WHERE cm.tenant_id = c.tenant_id
  AND cm.channel_id = c.id
  AND cm.protocol IS NULL;

ALTER TABLE llm_channel_models
  DROP CONSTRAINT IF EXISTS llm_channel_models_protocol_check,
  ADD CONSTRAINT llm_channel_models_protocol_check
    CHECK (protocol IS NULL OR protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe')),
  DROP CONSTRAINT IF EXISTS llm_channel_models_tenant_id_channel_id_model_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS llm_channel_models_tenant_channel_model_proto_uidx
  ON llm_channel_models (tenant_id, channel_id, model_id, COALESCE(protocol, ''));

CREATE INDEX IF NOT EXISTS idx_llm_channel_models_route
  ON llm_channel_models (tenant_id, model_id, protocol, enabled)
  WHERE deleted_at IS NULL;

-- 2. llm_keys + llm_key_models: 协议独立隔离的 Key 与按模型绑定的 Key
ALTER TABLE llm_keys
  ADD COLUMN IF NOT EXISTS protocol text;

UPDATE llm_keys k
SET protocol = c.protocol
FROM llm_channels c
WHERE k.tenant_id = c.tenant_id
  AND k.channel_id = c.id
  AND k.protocol IS NULL;

ALTER TABLE llm_keys
  DROP CONSTRAINT IF EXISTS llm_keys_protocol_check,
  ADD CONSTRAINT llm_keys_protocol_check
    CHECK (protocol IS NULL OR protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe'));

CREATE INDEX IF NOT EXISTS idx_llm_keys_route_protocol
  ON llm_keys (tenant_id, channel_id, protocol, enabled)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS llm_key_models (
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  key_id uuid NOT NULL,
  model_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, key_id, model_id),
  FOREIGN KEY (tenant_id, key_id) REFERENCES llm_keys(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, model_id) REFERENCES llm_models(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_llm_key_models_model
  ON llm_key_models (tenant_id, model_id, key_id);

CREATE INDEX IF NOT EXISTS idx_llm_key_models_key
  ON llm_key_models (tenant_id, key_id);

REVOKE ALL ON llm_key_models FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, DELETE ON llm_key_models TO inklore_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_retention') THEN
    GRANT SELECT, DELETE ON llm_key_models TO inklore_retention;
  END IF;
END$$;

-- 3. llm_pricing_revisions: 支持按渠道/协议覆盖定价（命中哪条渠道按哪条算）
ALTER TABLE llm_pricing_revisions
  ADD COLUMN IF NOT EXISTS channel_id uuid,
  ADD COLUMN IF NOT EXISTS protocol text;

ALTER TABLE llm_pricing_revisions
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_tenant_id_channel_id_fkey,
  ADD CONSTRAINT llm_pricing_revisions_tenant_id_channel_id_fkey
    FOREIGN KEY (tenant_id, channel_id) REFERENCES llm_channels(tenant_id, id) ON DELETE CASCADE,
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_protocol_check,
  ADD CONSTRAINT llm_pricing_revisions_protocol_check
    CHECK (protocol IS NULL OR protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe')),
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_tenant_id_model_id_version_key,
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_tenant_id_model_id_effective_at_key;

CREATE UNIQUE INDEX IF NOT EXISTS llm_pricing_revisions_scope_version_uidx
  ON llm_pricing_revisions (
    tenant_id,
    model_id,
    COALESCE(channel_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(protocol, ''),
    version
  );

CREATE UNIQUE INDEX IF NOT EXISTS llm_pricing_revisions_scope_effective_uidx
  ON llm_pricing_revisions (
    tenant_id,
    model_id,
    COALESCE(channel_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(protocol, ''),
    effective_at
  );

CREATE INDEX IF NOT EXISTS idx_llm_pricing_route_effective
  ON llm_pricing_revisions (tenant_id, model_id, channel_id, protocol, effective_at DESC, version DESC);

CREATE INDEX IF NOT EXISTS idx_llm_pricing_channel
  ON llm_pricing_revisions (tenant_id, channel_id)
  WHERE channel_id IS NOT NULL;

-- 4. llm_reservations: 记录实际分发的渠道协议快照
ALTER TABLE llm_reservations
  ADD COLUMN IF NOT EXISTS protocol text;

ALTER TABLE llm_reservations
  DROP CONSTRAINT IF EXISTS llm_reservations_protocol_check,
  ADD CONSTRAINT llm_reservations_protocol_check
    CHECK (protocol IS NULL OR protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe'));

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE llm_reservations
  DROP CONSTRAINT IF EXISTS llm_reservations_protocol_check,
  DROP COLUMN IF EXISTS protocol;

DROP INDEX IF EXISTS idx_llm_pricing_channel;
DROP INDEX IF EXISTS idx_llm_pricing_route_effective;
DROP INDEX IF EXISTS llm_pricing_revisions_scope_effective_uidx;
DROP INDEX IF EXISTS llm_pricing_revisions_scope_version_uidx;

DELETE FROM llm_pricing_revisions WHERE channel_id IS NOT NULL OR protocol IS NOT NULL;

ALTER TABLE llm_pricing_revisions
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_protocol_check,
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_tenant_id_channel_id_fkey,
  DROP COLUMN IF EXISTS protocol,
  DROP COLUMN IF EXISTS channel_id,
  ADD CONSTRAINT llm_pricing_revisions_tenant_id_model_id_version_key UNIQUE (tenant_id, model_id, version),
  ADD CONSTRAINT llm_pricing_revisions_tenant_id_model_id_effective_at_key UNIQUE (tenant_id, model_id, effective_at);

DROP INDEX IF EXISTS idx_llm_key_models_key;
DROP INDEX IF EXISTS idx_llm_key_models_model;
DROP TABLE IF EXISTS llm_key_models;

DROP INDEX IF EXISTS idx_llm_keys_route_protocol;
ALTER TABLE llm_keys
  DROP CONSTRAINT IF EXISTS llm_keys_protocol_check,
  DROP COLUMN IF EXISTS protocol;

DROP INDEX IF EXISTS idx_llm_channel_models_route;
DROP INDEX IF EXISTS llm_channel_models_tenant_channel_model_proto_uidx;
ALTER TABLE llm_channel_models
  DROP CONSTRAINT IF EXISTS llm_channel_models_protocol_check,
  DROP COLUMN IF EXISTS protocol,
  ADD CONSTRAINT llm_channel_models_tenant_id_channel_id_model_id_key UNIQUE (tenant_id, channel_id, model_id);

COMMIT;
