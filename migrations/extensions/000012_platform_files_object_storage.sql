-- +migrate Up
BEGIN;

ALTER TABLE platform_files
  ADD COLUMN IF NOT EXISTS storage_provider text NOT NULL DEFAULT 'pg',
  ADD COLUMN IF NOT EXISTS object_bucket text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS object_key text NOT NULL DEFAULT '';

ALTER TABLE platform_files
  DROP CONSTRAINT IF EXISTS platform_files_payload_check;

ALTER TABLE platform_files
  ADD CONSTRAINT platform_files_payload_check
  CHECK (payload IS NOT NULL OR object_key <> '' OR deleted_at IS NOT NULL);

CREATE TABLE IF NOT EXISTS platform_file_upload_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform_tenants(id),
  owner_id uuid NOT NULL REFERENCES platform_users(id),
  filename varchar(180) NOT NULL,
  media_type varchar(100) NOT NULL,
  purpose text NOT NULL,
  novel_id uuid,
  total_bytes bigint NOT NULL CHECK (total_bytes BETWEEN 1 AND 104857600),
  chunk_size integer NOT NULL CHECK (chunk_size BETWEEN 65536 AND 16777216),
  storage_provider text NOT NULL DEFAULT 'pg',
  object_bucket text NOT NULL DEFAULT '',
  object_key text NOT NULL DEFAULT '',
  s3_upload_id text NOT NULL DEFAULT '',
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'completed', 'aborted')),
  file_id uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_file_upload_sessions_owner
  ON platform_file_upload_sessions(tenant_id, owner_id, created_at DESC);

COMMIT;

-- +migrate Down
BEGIN;

DROP TABLE IF EXISTS platform_file_upload_sessions;

ALTER TABLE platform_files
  DROP COLUMN IF EXISTS object_key,
  DROP COLUMN IF EXISTS object_bucket,
  DROP COLUMN IF EXISTS storage_provider;

COMMIT;
