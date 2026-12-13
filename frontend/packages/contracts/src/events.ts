/**
 * @inklore/contracts - 实时流事件契约定义
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.4
 * SSE 独占请求级生成流，WS 独占系统级低频广播。
 * 纯净排版与零 Emoji 铁律：杜绝隐藏思考链外泄，只展示 reasoning.summary。
 */

import { Seq } from "./types";

/** 智能体生成流事件类型联合 */
export type RunEventType =
  | "run.started"
  | "draft.delta"
  | "draft.closed"
  | "approval.decided"
  | "text.delta"
  | "reasoning.summary"
  | "tool.started"
  | "tool.completed"
  | "tool.guard_decided"
  | "approval.required"
  | "question.required"
  | "question.answered"
  | "node.updated"
  | "usage.updated"
  | "workspace.changed"
  | "rsi.evaluated"
  | "run.succeeded"
  | "run.failed"
  | "run.cancelled";

/** 运行启动载荷 */
export interface RunStartedPayload {
  task_kind: string;
  model?: string;
  inputs?: Record<string, unknown>;
}

/** 逐字推流增量载荷 */
export interface TextDeltaPayload {
  delta: string;
  index?: number;
  node_id?: string;
  parent_node_id?: string;
}

/** 推理摘要载荷 (仅公开安全摘要，严禁隐藏思考过程) */
export interface ReasoningSummaryPayload {
  summary: string;
  node_id?: string;
  parent_node_id?: string;
}

/** 工具调用开始载荷 */
export interface ToolStartedPayload {
  node_id: string;
  parent_node_id?: string;
  agent_key?: string;
  agent_title?: string;
  tool_id: string;
  tool_key?: string;
  tool_title?: string;
  invocation_id: string;
  arguments_summary?: string;
  arguments_preview?: Record<string, unknown>;
}

export interface ToolCompletedPayload {
  node_id: string;
  parent_node_id?: string;
  agent_key?: string;
  agent_title?: string;
  tool_key?: string;
  tool_title?: string;
  invocation_id: string;
  success: boolean;
  result_ref: string | null;
  error_code: string | null;
  arguments_summary?: string;
  arguments_preview?: Record<string, unknown>;
  result_summary?: string;
  result_preview?: Record<string, unknown>;
  duration_ms?: number;
}

export interface ToolGuardDecidedPayload {
  node_id: string;
  tool_key: string;
  verdict: string;
  confidence: number;
  reason?: string;
  source: string;
}

/** SSE only carries identifiers; fetch the owner-authorized approval to decide. */
export interface ApprovalRequiredPayload {
  approval_id: string;
  node_id: string;
  expires_at: string;
}

export interface NodeUpdatedPayload {
  node_id: string;
  parent_node_id?: string;
  agent_key?: string;
  agent_title?: string;
  status: "pending" | "ready" | "running" | "waiting_approval" | "waiting_clarification" | "retry_wait" | "succeeded" | "failed" | "cancelled" | "skipped";
  phase?: string;
  task_summary?: string;
  output_summary?: string;
  error_code?: string;
  error_message?: string;
}

export interface UsageUpdatedPayload {
  node_id?: string;
  node_key?: string;
  model_used?: string;
  input_tokens: number;
  output_tokens: number;
  cached_tokens?: number;
  reasoning_tokens?: number;
  cost_micros: number;
  currency: string;
  estimated: boolean;
}

export interface WorkspaceChangedPayload {
  novel_id?: string;
  resource_type: string;
  resource_id?: string;
  action: string;
  revision?: number;
  title?: string;
  summary?: string;
  tool_key?: string;
  node_id?: string;
}

export interface RSIEvaluatedPayload {
  node_id: string;
  round: number;
  score: number;
  passed: boolean;
  issues?: string[];
  refined?: boolean;
}

/** 智能体运行成功终态载荷 */
export interface RunSucceededPayload {
  final_output_summary?: string;
  duration_ms: number;
}

/** 智能体运行失败终态载荷 */
export interface RunFailedPayload {
  code?: string;
  error_code?: string;
  message?: string;
  error_message?: string;
  retryable?: boolean;
  revision?: number;
  duration_ms?: number;
}

/** 智能体运行取消终态载荷 */
export interface RunCancelledPayload {
  reason?: string;
  cancelled_by?: string;
  duration_ms: number;
}

/** 事件载荷判别映射表 */
export interface RunEventPayloadMap {
  "run.started": RunStartedPayload;
  "draft.delta": { draft_id: string; node_id: string; parent_node_id?: string; delta: string };
  "draft.closed": { draft_id: string; node_id: string; parent_node_id?: string };
  "approval.decided": { approval_id: string; node_id: string; status: string; decided_by?: string; decided_at: string };
  "text.delta": TextDeltaPayload;
  "reasoning.summary": ReasoningSummaryPayload;
  "tool.started": ToolStartedPayload;
  "tool.completed": ToolCompletedPayload;
  "tool.guard_decided": ToolGuardDecidedPayload;
  "approval.required": ApprovalRequiredPayload;
  "question.required": { question_id: string; question_version: 1; node_id: string };
  "question.answered": { question_id: string; question_version: 1; answer_hash: string; actor_id: string; answered_at: string };
  "node.updated": NodeUpdatedPayload;
  "usage.updated": UsageUpdatedPayload;
  "workspace.changed": WorkspaceChangedPayload;
  "rsi.evaluated": RSIEvaluatedPayload;
  "run.succeeded": RunSucceededPayload;
  "run.failed": RunFailedPayload;
  "run.cancelled": RunCancelledPayload;
}

/** 强类型 SSE 事件封套 */
export interface RunEventEnvelope<TType extends RunEventType = RunEventType> {
  run_id: string;
  seq: Seq;
  occurred_at: string;
  event: TType;
  payload: RunEventPayloadMap[TType];
}

/** 终态事件类型判断 */
export function isTerminalEvent(event: RunEventType): boolean {
  return event === "run.succeeded" || event === "run.failed" || event === "run.cancelled";
}

/** WebSocket 系统级低频广播事件消息 (无正文) */
export interface PlatformNotificationMessage {
  event_id: string;
  topic: string;
  resource_id: string;
  revision: number;
  occurred_at: string;
  novel_id?: string;
  resource_type?: string;
  action?: string;
}
