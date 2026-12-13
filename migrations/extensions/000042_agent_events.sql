-- +migrate Up
BEGIN;
ALTER TABLE agent_run_events DROP CONSTRAINT agent_run_events_event_name_check;
ALTER TABLE agent_run_events ADD CONSTRAINT agent_run_events_event_name_check CHECK (event_name IN (
 'run.started','text.delta','reasoning.summary','tool.started','tool.completed','approval.required',
 'question.required','question.answered','node.updated','usage.updated','run.succeeded','run.failed',
 'run.cancelled','workspace.changed','rsi.evaluated','tool.guard_decided','approval.decided','draft.delta','draft.closed'
));
ALTER TABLE agent_approvals ADD COLUMN decided_by uuid REFERENCES platform_users(id);
CREATE INDEX agent_pending_expiry ON agent_approvals(tenant_id,run_id,expires_at) WHERE status='pending';
COMMIT;
