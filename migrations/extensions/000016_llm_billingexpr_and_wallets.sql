-- +migrate Up
BEGIN;

-- 1. 计费用户分组表（对标 New API GroupRatio 与预扣系数）
CREATE TABLE llm_billing_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() CHECK (substring(id::text,15,1)='4'),
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  code varchar(64) NOT NULL CHECK (length(btrim(code)) > 0),
  name varchar(128) NOT NULL CHECK (length(btrim(name)) > 0),
  group_ratio numeric(12,6) NOT NULL CHECK (group_ratio >= 0),
  pre_consume_multiplier numeric(12,6) NOT NULL DEFAULT 1.000000 CHECK (pre_consume_multiplier >= 1.0),
  is_default boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX idx_llm_billing_groups_single_default ON llm_billing_groups (tenant_id) WHERE is_default;

-- 2. 用户钱包配额表（BIGINT 纳美元，严格非负约束）
CREATE TABLE llm_user_wallets (
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  user_id uuid NOT NULL REFERENCES platform_users(id),
  group_code varchar(64) NOT NULL,
  balance_nano_usd bigint NOT NULL DEFAULT 0 CHECK (balance_nano_usd >= 0),
  total_recharged_nano_usd bigint NOT NULL DEFAULT 0 CHECK (total_recharged_nano_usd >= 0),
  total_consumed_nano_usd bigint NOT NULL DEFAULT 0 CHECK (total_consumed_nano_usd >= 0),
  status varchar(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, group_code) REFERENCES llm_billing_groups(tenant_id, code)
);

-- 3. 钱包不可变双式流水表（INSERT-only）
CREATE TABLE llm_wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() CHECK (substring(id::text,15,1)='4'),
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  user_id uuid NOT NULL REFERENCES platform_users(id),
  tx_kind varchar(32) NOT NULL CHECK (tx_kind IN ('recharge', 'admin_adjust', 'pre_consume_hold', 'settle_refund', 'settle_extra_debit', 'release_hold')),
  amount_nano_usd bigint NOT NULL,
  balance_after_nano_usd bigint NOT NULL CHECK (balance_after_nano_usd >= 0),
  reference_id uuid,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_llm_wallet_tx_cursor ON llm_wallet_transactions (tenant_id, user_id, created_at DESC, id DESC);

-- 4. 租户预算表补充显式 USD->CNY 汇率字段（零隐式硬编码回退）
ALTER TABLE llm_budgets
  ADD COLUMN IF NOT EXISTS usd_to_cny_rate numeric(12,6) NOT NULL DEFAULT 7.200000 CHECK (usd_to_cny_rate > 0);

-- 5. 升级真实定价表 llm_pricing_revisions 为 billingexpr v1（保留不可变版本语义）
ALTER TABLE llm_pricing_revisions
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_currency_check,
  ADD CONSTRAINT llm_pricing_revisions_currency_check CHECK (currency IN ('USD', 'CNY')),
  ADD COLUMN IF NOT EXISTS expr_source text,
  ADD COLUMN IF NOT EXISTS compiled_ast_hash char(64);

-- 存量 CNY micros/1M 价格确定性迁移为 v1:tier("default", ...) 表达式（历史行在迁移期以 owner 权限回填）
UPDATE llm_pricing_revisions r
SET expr_source = 'v1:tier("default", p * '
      || trim_scale(round((r.input_micros_per_million::numeric / 1000000.0) / b.usd_to_cny_rate, 6))
      || ' + cr * '
      || trim_scale(round((r.cache_micros_per_million::numeric / 1000000.0) / b.usd_to_cny_rate, 6))
      || ' + c * '
      || trim_scale(round((r.output_micros_per_million::numeric / 1000000.0) / b.usd_to_cny_rate, 6))
      || ')',
    compiled_ast_hash = encode(sha256(('migrated:' || r.id::text)::bytea), 'hex')
FROM llm_budgets b
WHERE r.tenant_id = b.tenant_id
  AND r.expr_source IS NULL;

-- 无 llm_budgets 记录的孤立租户兜底按 1:1 标记或显式 USD 转换，确保 NOT NULL
UPDATE llm_pricing_revisions
SET expr_source = 'v1:tier("default", p * ' || trim_scale(input_micros_per_million::numeric / 1000000.0)
      || ' + cr * ' || trim_scale(cache_micros_per_million::numeric / 1000000.0)
      || ' + c * ' || trim_scale(output_micros_per_million::numeric / 1000000.0) || ')',
    compiled_ast_hash = encode(sha256(('migrated:' || id::text)::bytea), 'hex')
WHERE expr_source IS NULL;

ALTER TABLE llm_pricing_revisions
  ALTER COLUMN expr_source SET NOT NULL,
  ALTER COLUMN compiled_ast_hash SET NOT NULL,
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_expr_v1_check,
  ADD CONSTRAINT llm_pricing_revisions_expr_v1_check CHECK (expr_source LIKE 'v1:%');

-- 6. 扩展真实预扣表 llm_reservations（承载双阶段快照与用户钱包预扣，不另建平行表）
ALTER TABLE llm_reservations
  ADD COLUMN IF NOT EXISTS actor_user_id uuid REFERENCES platform_users(id),
  ADD COLUMN IF NOT EXISTS billing_group_code varchar(64),
  ADD COLUMN IF NOT EXISTS frozen_expr_source text,
  ADD COLUMN IF NOT EXISTS frozen_group_ratio numeric(12,6),
  ADD COLUMN IF NOT EXISTS frozen_usd_to_cny_rate numeric(12,6),
  ADD COLUMN IF NOT EXISTS reserved_nano_usd bigint NOT NULL DEFAULT 0 CHECK (reserved_nano_usd >= 0),
  ADD COLUMN IF NOT EXISTS settled_nano_usd bigint,
  ALTER COLUMN policy_version_id DROP NOT NULL;

-- 7. 升级真实用量账本 llm_usage_records：安全移除 cached_input_tokens <= input_tokens 约束以兼容 Anthropic 排他式缓存，并增加多模态/缓存明细与审计追踪
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    WHERE t.relname = 'llm_usage_records'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%cached_input_tokens%'
  ) LOOP
    EXECUTE 'ALTER TABLE llm_usage_records DROP CONSTRAINT ' || quote_ident(r.conname);
  END LOOP;
END$$;

ALTER TABLE llm_usage_records
  DROP CONSTRAINT IF EXISTS llm_usage_records_currency_check,
  ADD CONSTRAINT llm_usage_records_currency_check CHECK (currency IN ('USD', 'CNY')),
  DROP CONSTRAINT IF EXISTS llm_usage_records_cached_input_tokens_nonneg_check,
  ADD CONSTRAINT llm_usage_records_cached_input_tokens_nonneg_check CHECK (cached_input_tokens >= 0),
  ADD COLUMN IF NOT EXISTS cache_creation_5m_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_creation_5m_tokens >= 0),
  ADD COLUMN IF NOT EXISTS cache_creation_1h_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_creation_1h_tokens >= 0),
  ADD COLUMN IF NOT EXISTS cost_nano_usd bigint NOT NULL DEFAULT 0 CHECK (cost_nano_usd >= 0),
  ADD COLUMN IF NOT EXISTS billing_trace jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(billing_trace) = 'object'),
  ALTER COLUMN policy_version_id DROP NOT NULL;

-- 8. 显式数据库角色权限（遵循 000009_permissions.sql 红线）
REVOKE ALL ON llm_billing_groups, llm_user_wallets, llm_wallet_transactions FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON llm_billing_groups, llm_user_wallets TO inklore_runtime;
    REVOKE DELETE ON llm_billing_groups, llm_user_wallets FROM inklore_runtime;
    GRANT SELECT, INSERT ON llm_wallet_transactions TO inklore_runtime;
    REVOKE UPDATE, DELETE ON llm_wallet_transactions FROM inklore_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_retention') THEN
    GRANT SELECT, DELETE ON llm_billing_groups, llm_user_wallets, llm_wallet_transactions TO inklore_retention;
  END IF;
END$$;

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE llm_usage_records
  DROP COLUMN IF EXISTS billing_trace,
  DROP COLUMN IF EXISTS cost_nano_usd,
  DROP COLUMN IF EXISTS cache_creation_1h_tokens,
  DROP COLUMN IF EXISTS cache_creation_5m_tokens,
  DROP CONSTRAINT IF EXISTS llm_usage_records_cached_input_tokens_nonneg_check,
  DROP CONSTRAINT IF EXISTS llm_usage_records_currency_check,
  ADD CONSTRAINT llm_usage_records_currency_check CHECK (currency = 'CNY'),
  ADD CONSTRAINT llm_usage_records_cached_input_tokens_check CHECK (cached_input_tokens BETWEEN 0 AND input_tokens);

ALTER TABLE llm_reservations
  DROP COLUMN IF EXISTS settled_nano_usd,
  DROP COLUMN IF EXISTS reserved_nano_usd,
  DROP COLUMN IF EXISTS frozen_usd_to_cny_rate,
  DROP COLUMN IF EXISTS frozen_group_ratio,
  DROP COLUMN IF EXISTS frozen_expr_source,
  DROP COLUMN IF EXISTS billing_group_code,
  DROP COLUMN IF EXISTS actor_user_id;

ALTER TABLE llm_pricing_revisions
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_expr_v1_check,
  DROP COLUMN IF EXISTS compiled_ast_hash,
  DROP COLUMN IF EXISTS expr_source,
  DROP CONSTRAINT IF EXISTS llm_pricing_revisions_currency_check,
  ADD CONSTRAINT llm_pricing_revisions_currency_check CHECK (currency = 'CNY');

ALTER TABLE llm_budgets
  DROP COLUMN IF EXISTS usd_to_cny_rate;

DROP INDEX IF EXISTS idx_llm_wallet_tx_cursor;
DROP TABLE IF EXISTS llm_wallet_transactions;
DROP TABLE IF EXISTS llm_user_wallets;
DROP INDEX IF EXISTS idx_llm_billing_groups_single_default;
DROP TABLE IF EXISTS llm_billing_groups;

COMMIT;
