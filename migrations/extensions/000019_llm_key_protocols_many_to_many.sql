-- +migrate Up
BEGIN;

CREATE TABLE IF NOT EXISTS llm_key_protocols (
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  key_id uuid NOT NULL,
  protocol text NOT NULL CHECK (protocol IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, key_id, protocol),
  FOREIGN KEY (tenant_id, key_id) REFERENCES llm_keys(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_llm_key_protocols_protocol
  ON llm_key_protocols (tenant_id, protocol, key_id);

CREATE INDEX IF NOT EXISTS idx_llm_key_protocols_key
  ON llm_key_protocols (tenant_id, key_id);

REVOKE ALL ON llm_key_protocols FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, DELETE ON llm_key_protocols TO inklore_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_retention') THEN
    GRANT SELECT, DELETE ON llm_key_protocols TO inklore_retention;
  END IF;
END$$;

-- 回填存量密钥的既有协议至多对多关联表
INSERT INTO llm_key_protocols (tenant_id, key_id, protocol)
SELECT k.tenant_id, k.id, COALESCE(NULLIF(k.protocol, ''), c.protocol)
FROM llm_keys k
JOIN llm_channels c ON c.tenant_id = k.tenant_id AND c.id = k.channel_id
WHERE COALESCE(NULLIF(k.protocol, ''), c.protocol) IN ('openai', 'responses', 'anthropic', 'gemini', 'interactions', 'typesafe')
ON CONFLICT (tenant_id, key_id, protocol) DO NOTHING;

COMMIT;

-- +migrate Down
BEGIN;

DROP INDEX IF EXISTS idx_llm_key_protocols_key;
DROP INDEX IF EXISTS idx_llm_key_protocols_protocol;
DROP TABLE IF EXISTS llm_key_protocols;

COMMIT;
