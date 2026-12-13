import {
  type AgentAuditRun,
  type AgentAuditRunDetail,
  type ListAuditRunsQuery,
  type PagedList,
  NetworkError,
  isValidRevision,
} from "@inklore/contracts";
import { adminClient } from "./adminApi";

// Reconstruct the public allowlist before React sees it. Never pass through raw
// run/event objects even if an upstream response unexpectedly gains fields.
function safeAudit(value: AgentAuditRun): AgentAuditRun {
  if (
    !value ||
    typeof value.id !== "string" ||
    !isValidRevision(value.revision) ||
    !["creator", "diagnostic"].includes(value.kind) ||
    typeof value.task_kind !== "string" ||
    ![
      "queued",
      "pending",
      "running",
      "waiting_approval",
      "waiting_clarification",
      "cancelling",
      "succeeded",
      "completed",
      "failed",
      "cancelled",
    ].includes(value.status) ||
    !Number.isSafeInteger(value.node_count) ||
    value.node_count < 0 ||
    value.node_count > 64 ||
    !Number.isSafeInteger(value.duration_ms) ||
    value.duration_ms < 0 ||
    (value.cost_micros !== null && (!Number.isSafeInteger(value.cost_micros) || value.cost_micros < 0)) ||
    (value.error_code !== null && typeof value.error_code !== "string")
  ) {
    throw new NetworkError("Incomplete run audit response");
  }
  return {
    id: value.id,
    revision: value.revision,
    created_at: value.created_at,
    updated_at: value.updated_at,
    kind: value.kind,
    task_kind: value.task_kind,
    status: value.status,
    node_count: value.node_count,
    duration_ms: value.duration_ms,
    cost_micros: value.cost_micros,
    error_code: value.error_code,
  };
}

export async function listAgentAuditRuns(
  cursor?: string,
  filters?: ListAuditRunsQuery
): Promise<PagedList<AgentAuditRun>> {
  const query: Record<string, string | number> = { limit: 20 };
  if (cursor) query.cursor = cursor;
  if (filters?.status && filters.status !== "all") query.status = filters.status;
  if (filters?.task_kind && filters.task_kind !== "all") query.task_kind = filters.task_kind;
  if (filters?.keyword?.trim()) query.keyword = filters.keyword.trim();
  if (filters?.start_time) query.start_time = filters.start_time;
  if (filters?.end_time) query.end_time = filters.end_time;

  const { data } = await adminClient.request<unknown, PagedList<AgentAuditRun>>({
    operationId: "agent_list_audit_runs",
    method: "GET",
    path: "/v1/agents/audit/runs",
    query,
  });
  if (
    !data ||
    !Array.isArray(data.items) ||
    typeof data.has_more !== "boolean" ||
    (data.has_more && (!data.next_cursor || data.next_cursor === cursor))
  ) {
    throw new NetworkError("Incomplete run audit page");
  }
  return {
    items: data.items.map(safeAudit),
    has_more: data.has_more,
    next_cursor: data.next_cursor,
  };
}

export async function getAgentAuditRun(id: string): Promise<AgentAuditRun> {
  const { data } = await adminClient.request<unknown, AgentAuditRun>({
    operationId: "agent_get_audit_run",
    method: "GET",
    path: "/v1/agents/audit/runs/:run_id",
    pathParams: { run_id: id },
  });
  const safe = safeAudit(data);
  if (safe.id !== id) throw new NetworkError("Unexpected run audit response");
  return safe;
}

export async function getAgentAuditRunDetail(id: string, cursor?: string): Promise<AgentAuditRunDetail> {
  const { data } = await adminClient.request<unknown, AgentAuditRunDetail>({
    operationId: "agent_get_audit_run_detail",
    method: "GET",
    path: "/v1/agents/audit/runs/:run_id/detail",
    pathParams: { run_id: id },
    query: { limit: 100, cursor },
  });
  if (
    !data?.run || data.run.id !== id ||
    !Array.isArray(data.nodes) || !Array.isArray(data.events) ||
    !Array.isArray(data.artifacts) || !Array.isArray(data.executions) ||
    typeof data.has_more !== "boolean" || (data.has_more && !data.next_cursor)
  ) throw new NetworkError("Incomplete run audit detail");
  return {
    run: safeAudit(data.run),
    context_assembly: data.context_assembly,
    receipt_count: data.receipt_count ?? 0,
    nodes: data.nodes,
    events: data.events,
    artifacts: data.artifacts,
    executions: data.executions,
    has_more: data.has_more,
    next_cursor: data.next_cursor,
  };
}

export async function forceCancelAgentAuditRun(id: string): Promise<AgentAuditRun> {
  const { data } = await adminClient.request<Record<string, never>, AgentAuditRun>({
    operationId: "agent_force_cancel_audit_run",
    method: "POST",
    path: "/v1/agents/audit/runs/:run_id/force-cancel",
    pathParams: { run_id: id },
    body: {},
    idempotencyKey: crypto.randomUUID(),
  });
  return safeAudit(data);
}
