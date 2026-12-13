-- +migrate Up
BEGIN;

-- These are the worker's immutable accounting identifiers. All attempts,
-- including guard, media and retrieval calls, share the same Run allowance.
ALTER TABLE llm_reservations
  ADD COLUMN agent_run_id uuid,
  ADD COLUMN agent_node_id uuid,
  ADD COLUMN run_limit_micros bigint,
  ADD CONSTRAINT llm_run_billing_scope CHECK (
    (agent_run_id IS NULL AND agent_node_id IS NULL AND run_limit_micros IS NULL)
    OR (agent_run_id IS NOT NULL AND agent_node_id IS NOT NULL
        AND run_limit_micros IS NOT NULL AND run_limit_micros >= 0)
  );

-- Only the original node-scoped keys have a provable owner. Opaque hashes
-- from older tool requests cannot be attributed to a particular node.
UPDATE llm_reservations r
   SET agent_run_id = n.run_id,
       agent_node_id = n.id,
       run_limit_micros = greatest(coalesce(a.max_budget_micros, 0), 0)
  FROM llm_generation_invocations i
  JOIN agent_run_nodes n ON n.tenant_id = i.tenant_id
    AND n.id::text = split_part(i.operation_key, '/', 2)
  JOIN agent_runs a ON a.tenant_id = n.tenant_id AND a.id = n.run_id
 WHERE i.operation_key LIKE 'agent/%'
   AND r.tenant_id = i.tenant_id AND r.invocation_id = i.id;

CREATE INDEX llm_reservations_by_agent_run
  ON llm_reservations (tenant_id, agent_run_id)
  WHERE agent_run_id IS NOT NULL;

COMMIT;
