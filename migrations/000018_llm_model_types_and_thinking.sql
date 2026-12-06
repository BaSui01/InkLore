-- Extend llm_models with model_type, supported_thinking_efforts, supported_service_tiers, and default capability settings.
BEGIN;

ALTER TABLE llm_models
    ADD COLUMN IF NOT EXISTS model_type TEXT NOT NULL DEFAULT 'llm',
    ADD COLUMN IF NOT EXISTS supported_thinking_efforts TEXT[] NOT NULL DEFAULT ARRAY['off']::text[],
    ADD COLUMN IF NOT EXISTS supported_service_tiers TEXT[] NOT NULL DEFAULT ARRAY['standard']::text[],
    ADD COLUMN IF NOT EXISTS default_thinking_effort TEXT NOT NULL DEFAULT 'off',
    ADD COLUMN IF NOT EXISTS default_service_tier TEXT NOT NULL DEFAULT 'standard';

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (
        SELECT conname, relname
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        WHERE t.relname IN ('llm_models', 'llm_task_policy_versions')
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '\%capabilities\%'
          AND pg_get_constraintdef(c.oid) LIKE '\%<@\%'
    ) LOOP
        EXECUTE 'ALTER TABLE ' \vert{}\vert{} quote_ident(r.relname) \vert{}\vert{} ' DROP CONSTRAINT ' \vert{}\vert{} quote_ident(r.conname);
    END LOOP;
END$$;

ALTER TABLE llm_models ADD CONSTRAINT llm_models_capabilities_check CHECK (
    cardinality(capabilities) > 0 AND capabilities <@ ARRAY['text','vision','image','embedding','rerank','decision','video','audio','tools','structured','reasoning']::text[]
);

ALTER TABLE llm_task_policy_versions ADD CONSTRAINT llm_task_policy_versions_required_capabilities_check CHECK (
    required_capabilities <@ ARRAY['text','vision','image','embedding','rerank','decision','video','audio','tools','structured','reasoning']::text[]
);

ALTER TABLE llm_models DROP CONSTRAINT IF EXISTS llm_models_model_type_check;
ALTER TABLE llm_models ADD CONSTRAINT llm_models_model_type_check CHECK (
    model_type IN ('llm','image','embedding','rerank','decision','audio','video')
);

ALTER TABLE llm_models DROP CONSTRAINT IF EXISTS llm_models_thinking_efforts_check;
ALTER TABLE llm_models ADD CONSTRAINT llm_models_thinking_efforts_check CHECK (
    cardinality(supported_thinking_efforts) > 0 AND supported_thinking_efforts <@ ARRAY['off','low','medium','high','xhigh']::text[]
);

ALTER TABLE llm_models DROP CONSTRAINT IF EXISTS llm_models_service_tiers_check;
ALTER TABLE llm_models ADD CONSTRAINT llm_models_service_tiers_check CHECK (
    cardinality(supported_service_tiers) > 0 AND supported_service_tiers <@ ARRAY['standard','fast','ultrafast']::text[]
);

COMMIT;
