-- +migrate Up
BEGIN;

-- 保险回填（幂等），确保丢弃旧列前所有存量密钥均已写入 llm_key_protocols
INSERT INTO llm_key_protocols (tenant_id, key_id, protocol)
SELECT k.tenant_id, k.id, COALESCE(NULLIF(k.protocol, ''), c.protocol)
FROM llm_keys k
JOIN llm_channels c ON c.tenant_id = k.tenant_id AND c.id = k.channel_id
WHERE COALESCE(NULLIF(k.protocol, ''), c.protocol) IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe')
ON CONFLICT (tenant_id, key_id, protocol) DO NOTHING;

DROP INDEX IF EXISTS idx_llm_keys_route_protocol;
ALTER TABLE llm_keys
  DROP CONSTRAINT IF EXISTS llm_keys_protocol_check,
  DROP COLUMN IF EXISTS protocol;

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE llm_keys
  ADD COLUMN IF NOT EXISTS protocol text;

UPDATE llm_keys k
SET protocol = (
  SELECT kp.protocol
  FROM llm_key_protocols kp
  WHERE kp.tenant_id = k.tenant_id AND kp.key_id = k.id
  ORDER BY kp.created_at ASC, kp.protocol ASC
  LIMIT 1
)
WHERE k.protocol IS NULL;

ALTER TABLE llm_keys
  DROP CONSTRAINT IF EXISTS llm_keys_protocol_check,
  ADD CONSTRAINT llm_keys_protocol_check
    CHECK (protocol IS NULL OR protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe'));

CREATE INDEX IF NOT EXISTS idx_llm_keys_route_protocol
  ON llm_keys (tenant_id, channel_id, protocol, enabled)
  WHERE deleted_at IS NULL;

COMMIT;
