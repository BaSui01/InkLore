-- +migrate Up
BEGIN;

ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS owner_session_id UUID NULL;

COMMIT;

-- +migrate Down
BEGIN;

ALTER TABLE agent_runs
  DROP COLUMN IF EXISTS owner_session_id;

COMMIT;
