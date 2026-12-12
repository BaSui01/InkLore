-- Platform hot-reloadable log settings (singleton row id = 1 with CAS revision).
BEGIN;

CREATE TABLE IF NOT EXISTS platform_log_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  log_level varchar(8) NOT NULL DEFAULT 'INFO' CHECK (log_level IN ('DEBUG','INFO','WARN','ERROR')),
  retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 1 AND 365),
  project_logs_enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO platform_log_settings (id, log_level, retention_days, project_logs_enabled, revision)
VALUES (1, 'INFO', 90, true, 1)
ON CONFLICT (id) DO NOTHING;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inklore_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON platform_log_settings TO inklore_runtime;
    GRANT DELETE ON platform_project_logs TO inklore_runtime;
  END IF;
END $$;

COMMIT;
