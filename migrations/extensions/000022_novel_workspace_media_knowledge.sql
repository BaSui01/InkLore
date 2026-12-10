-- +migrate Up
BEGIN;

-- 1. Novel workspace metadata & cover columns
ALTER TABLE content_novels
  ADD COLUMN IF NOT EXISTS logline TEXT NOT NULL DEFAULT '' CHECK (char_length(logline) <= 300),
  ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
  ADD COLUMN IF NOT EXISTS tone TEXT NOT NULL DEFAULT '' CHECK (char_length(tone) <= 80),
  ADD COLUMN IF NOT EXISTS narrative_pov TEXT NOT NULL DEFAULT '' CHECK (char_length(narrative_pov) <= 60),
  ADD COLUMN IF NOT EXISTS target_audience TEXT NOT NULL DEFAULT '' CHECK (char_length(target_audience) <= 80),
  ADD COLUMN IF NOT EXISTS cover_file_id UUID,
  ADD COLUMN IF NOT EXISTS cover_prompt TEXT NOT NULL DEFAULT '' CHECK (char_length(cover_prompt) <= 2000);

-- 2. Chapter summary & story time columns
ALTER TABLE content_chapters
  ADD COLUMN IF NOT EXISTS outline_summary TEXT NOT NULL DEFAULT '' CHECK (char_length(outline_summary) <= 2000),
  ADD COLUMN IF NOT EXISTS chapter_summary TEXT NOT NULL DEFAULT '' CHECK (char_length(chapter_summary) <= 2000),
  ADD COLUMN IF NOT EXISTS story_time TEXT NOT NULL DEFAULT '' CHECK (char_length(story_time) <= 120);

-- 3. Extend content_chapter_versions.source to allow 'agent'
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'content_chapter_versions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%source%'
  LOOP
    EXECUTE format('ALTER TABLE content_chapter_versions DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;
END$$;

ALTER TABLE content_chapter_versions
  ADD CONSTRAINT content_chapter_versions_source_check
  CHECK (source IN ('create','save','rollback','import','copy','agent'));

-- 4. Worldview entity portrait & structured profile
ALTER TABLE worldview_entities
  ADD COLUMN IF NOT EXISTS portrait_file_id UUID,
  ADD COLUMN IF NOT EXISTS profile JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 5. Novel media assets
CREATE TABLE IF NOT EXISTS novel_media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  owner_user_id UUID NOT NULL REFERENCES platform_users(id),
  novel_id UUID NOT NULL,
  chapter_id UUID,
  entity_id UUID,
  kind TEXT NOT NULL CHECK (kind IN ('cover','illustration','character_portrait','scene_art')),
  file_id UUID NOT NULL,
  prompt TEXT NOT NULL DEFAULT '' CHECK (char_length(prompt) <= 4000),
  caption TEXT NOT NULL DEFAULT '' CHECK (char_length(caption) <= 500),
  model_used TEXT NOT NULL DEFAULT '' CHECK (char_length(model_used) <= 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS novel_media_assets_novel_idx
  ON novel_media_assets(tenant_id, novel_id, kind, created_at DESC)
  WHERE deleted_at IS NULL;

-- 6. Novel knowledge docs & chunks
CREATE TABLE IF NOT EXISTS novel_knowledge_docs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  owner_user_id UUID NOT NULL REFERENCES platform_users(id),
  novel_id UUID,
  category TEXT NOT NULL DEFAULT 'research' CHECK (category IN ('style_bible','research','world_doc','glossary','web_note')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  content TEXT NOT NULL DEFAULT '' CHECK (char_length(content) <= 200000),
  source_url TEXT NOT NULL DEFAULT '' CHECK (char_length(source_url) <= 2048),
  file_id UUID,
  tags TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
  pinned BOOLEAN NOT NULL DEFAULT false,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS novel_knowledge_docs_list_idx
  ON novel_knowledge_docs(tenant_id, owner_user_id, novel_id, pinned DESC, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS novel_knowledge_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES platform_tenants(id),
  doc_id UUID NOT NULL REFERENCES novel_knowledge_docs(id) ON DELETE CASCADE,
  novel_id UUID,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  content TEXT NOT NULL,
  embedding vector,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(doc_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS novel_knowledge_chunks_trgm_idx
  ON novel_knowledge_chunks USING gin (content gin_trgm_ops);
CREATE INDEX IF NOT EXISTS novel_knowledge_chunks_scope_idx
  ON novel_knowledge_chunks(tenant_id, novel_id, doc_id);

-- 7. Agent runs approval_mode & relaxed kind constraint (allows zero-to-one creator runs with novel_id IS NULL)
ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS approval_mode TEXT NOT NULL DEFAULT 'decision_auto'
  CHECK (approval_mode IN ('yolo','decision_auto','high_risk_only','review_all'));

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'agent_runs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%diagnostic_probe_key%'
      AND pg_get_constraintdef(oid) LIKE '%creator%'
  LOOP
    EXECUTE format('ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;
END$$;

ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_check;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_check
  CHECK ((kind='diagnostic' AND novel_id IS NULL AND resource_id IS NULL AND diagnostic_probe_key IS NOT NULL) OR (kind='creator' AND diagnostic_probe_key IS NULL));

-- 8. Role permissions for new tables
REVOKE ALL ON novel_media_assets, novel_knowledge_docs, novel_knowledge_chunks FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON novel_media_assets, novel_knowledge_docs TO inklore_runtime;
    REVOKE DELETE ON novel_media_assets, novel_knowledge_docs FROM inklore_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON novel_knowledge_chunks TO inklore_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_retention') THEN
    GRANT SELECT, DELETE ON novel_media_assets, novel_knowledge_docs, novel_knowledge_chunks TO inklore_retention;
  END IF;
END$$;

COMMIT;

-- +migrate Down
BEGIN;

DROP INDEX IF EXISTS novel_knowledge_chunks_scope_idx;
DROP INDEX IF EXISTS novel_knowledge_chunks_trgm_idx;
DROP TABLE IF EXISTS novel_knowledge_chunks;

DROP INDEX IF EXISTS novel_knowledge_docs_list_idx;
DROP TABLE IF EXISTS novel_knowledge_docs;

DROP INDEX IF EXISTS novel_media_assets_novel_idx;
DROP TABLE IF EXISTS novel_media_assets;

ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_check,
  DROP COLUMN IF EXISTS approval_mode;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_check
  CHECK ((kind='diagnostic' AND novel_id IS NULL AND resource_id IS NULL AND diagnostic_probe_key IS NOT NULL) OR (kind='creator' AND diagnostic_probe_key IS NULL AND source_revision IS NOT NULL AND resource_id IS NOT NULL AND (task_kind='inspiration_analyze' OR novel_id IS NOT NULL)));

ALTER TABLE worldview_entities
  DROP COLUMN IF EXISTS profile,
  DROP COLUMN IF EXISTS portrait_file_id;

ALTER TABLE content_chapter_versions
  DROP CONSTRAINT IF EXISTS content_chapter_versions_source_check,
  ADD CONSTRAINT content_chapter_versions_source_check
  CHECK (source IN ('create','save','rollback','import','copy'));

ALTER TABLE content_chapters
  DROP COLUMN IF EXISTS story_time,
  DROP COLUMN IF EXISTS chapter_summary,
  DROP COLUMN IF EXISTS outline_summary;

ALTER TABLE content_novels
  DROP COLUMN IF EXISTS cover_prompt,
  DROP COLUMN IF EXISTS cover_file_id,
  DROP COLUMN IF EXISTS target_audience,
  DROP COLUMN IF EXISTS narrative_pov,
  DROP COLUMN IF EXISTS tone,
  DROP COLUMN IF EXISTS tags,
  DROP COLUMN IF EXISTS logline;

COMMIT;
