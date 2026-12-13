/**
 * @inklore/transport - 运行流事件缓冲区 (RunEventBuffer)
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.4
 * 
 * 核心铁律：
 * 1. 缓冲最多保留最近 2000 个事件或 2MiB 展示片段，超过上限截断旧展示段并标明权威产物读取。
 * 2. 严格按 seq 单调递增去重与防抖，不按文本内容进行不可靠文本去重。
 * 3. 仅提取 reasoning.summary，绝不向视图外泄任何隐藏思考过程。
 * 4. 实时聚合流状态、打字机正文、节点进展与 Token 用量。
 */

import type {
  RunEventEnvelope,
  RunEventType,
  Seq,
  UsageUpdatedPayload,
  NodeUpdatedPayload,
  ToolCompletedPayload,
  ToolGuardDecidedPayload,
  ApprovalRequiredPayload,
  ToolStartedPayload,
  WorkspaceChangedPayload,
} from "@inklore/contracts";

export const MAX_BUFFER_EVENTS = 2000;
export const MAX_BUFFER_BYTES = 2 * 1024 * 1024; // 2MiB

function isTerminalNodeStatus(status: NodeUpdatedPayload["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled" || status === "skipped";
}

export interface RunTimelineThinkingItem {
  kind: "thinking";
  id: string;
  seq: number;
  summary: string;
  status: "thinking" | "done";
  startedAtMs: number;
  endedAtMs: number | null;
}

export interface RunTimelineToolItem {
  kind: "tool";
  id: string;
  seq: number;
  invocationId: string;
  nodeId: string;
  toolKey?: string;
  toolTitle?: string;
  argumentsSummary?: string;
  argumentsPreview?: Record<string, unknown>;
  targetAgentKey?: string;
  status: "running" | "succeeded" | "failed";
  startedAtMs: number;
  endedAtMs: number | null;
  durationMs?: number;
  completed?: ToolCompletedPayload;
}

export interface RunTimelineActiveSubTool {
  invocationId: string;
  toolName: string;
  toolKey?: string;
  toolTitle?: string;
  agentKey?: string;
  agentTitle?: string;
  startedAt: number;
  argumentsSummary?: string;
  argumentsPreview?: Record<string, unknown>;
}

export interface RunTimelineSubagentItem {
  kind: "subagent";
  id: string;
  seq: number;
  nodeId: string;
  parentNodeId?: string;
  agentKey?: string;
  agentTitle?: string;
  status: NodeUpdatedPayload["status"];
  phase?: string;
  taskSummary?: string;
  outputSummary?: string;
  errorCode?: string;
  errorMessage?: string;
  textBuffer: string;
  thinkingItems: RunTimelineThinkingItem[];
  startedAtMs: number;
  endedAtMs: number | null;
  activeTools: RunTimelineActiveSubTool[];
  completedTools: ToolCompletedPayload[];
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  currency: string;
  modelUsed?: string;
}

export interface RunTimelineQuestionItem {
  kind: "question";
  id: string;
  seq: number;
  nodeId: string;
  questionId: string;
  status: "open" | "answered";
  timestamp: string;
}

export type RunTimelineItem =
  | RunTimelineThinkingItem
  | RunTimelineToolItem
  | RunTimelineSubagentItem
  | RunTimelineQuestionItem;

export interface AggregatedRunState {
  runId: string;
  lastSeq: Seq | 0;
  textBuffer: string;
  drafts?: ReadonlyMap<string, string>;
  reasoningSummary: string;
  timeline: RunTimelineItem[];
  activeTools: Map<
    string,
    {
      toolName: string;
      toolKey?: string;
      toolTitle?: string;
      agentKey?: string;
      agentTitle?: string;
      startedAt: number;
      summary?: string;
      argumentsSummary?: string;
      argumentsPreview?: Record<string, unknown>;
    }
  >;
  completedTools: ToolCompletedPayload[];
  guardDecisions: ToolGuardDecidedPayload[];
  activeApproval: ApprovalRequiredPayload | null;
  pendingQuestionId: string | null;
  nodeStates: Map<string, NodeUpdatedPayload>;
  usage: UsageUpdatedPayload | null;
  usageRounds: UsageUpdatedPayload[];
  llmRounds: number;
  latestInputTokens: number;
  latestCachedTokens: number;
  workspaceChanges: WorkspaceChangedPayload[];
  streamStartedAt: number | null;
  lastEventAt: number | null;
  firstEventOccurredAt: number | null;
  firstTextOccurredAt: number | null;
  lastEventOccurredAt: number | null;
  terminalDurationMs: number | null;
  failureCode: string | null;
  failureMessage: string | null;
  isCompleted: boolean;
  terminalEvent: RunEventType | null;
  isTruncated: boolean;
}

export class RunEventBuffer {
  readonly runId: string;
  private readonly events: RunEventEnvelope[] = [];
  private lastSeq: Seq | 0 = 0;
  private currentBytes = 0;
  private isTruncated = false;

  private textAccumulator = "";
  private drafts = new Map<string, string>();
  private reasoningSummary = "";
  private timeline: RunTimelineItem[] = [];
  private activeTools = new Map<
    string,
    {
      toolName: string;
      toolKey?: string;
      toolTitle?: string;
      agentKey?: string;
      agentTitle?: string;
      startedAt: number;
      summary?: string;
      argumentsSummary?: string;
      argumentsPreview?: Record<string, unknown>;
    }
  >();
  private completedTools: ToolCompletedPayload[] = [];
  private guardDecisions: ToolGuardDecidedPayload[] = [];
  private activeApproval: ApprovalRequiredPayload | null = null;
  private pendingQuestionId: string | null = null;
  private nodeStates = new Map<string, NodeUpdatedPayload>();
  private usage: UsageUpdatedPayload | null = null;
  private usageRounds: UsageUpdatedPayload[] = [];
  private llmRounds = 0;
  private latestInputTokens = 0;
  private latestCachedTokens = 0;
  private workspaceChanges: WorkspaceChangedPayload[] = [];
  private streamStartedAt: number | null = null;
  private lastEventAt: number | null = null;
  private firstEventOccurredAt: number | null = null;
  private firstTextOccurredAt: number | null = null;
  private lastEventOccurredAt: number | null = null;
  private terminalDurationMs: number | null = null;
  private failureCode: string | null = null;
  private failureMessage: string | null = null;
  private isCompleted = false;
  private terminalEvent: RunEventType | null = null;

  constructor(runId: string) {
    this.runId = runId;
  }

  /**
   * 推入新事件
   * 自动校验 seq 递增，剔除重复 seq，管理 2000 事件/2MiB 阈值
   */
  push(event: RunEventEnvelope): boolean {
    if (event.run_id !== this.runId) {
      return false;
    }

    // 严格单调递增：丢弃重复或逆序 seq
    if (this.lastSeq !== 0 && event.seq <= this.lastSeq) {
      return false;
    }

    const eventJson = JSON.stringify(event);
    const eventSize = new TextEncoder().encode(eventJson).byteLength;

    this.events.push(event);
    this.lastSeq = event.seq;
    this.currentBytes += eventSize;

    // 聚合处理
    this.aggregate(event);

    // 超限截断控制 (2000 events / 2MiB)
    this.enforceLimits();

    return true;
  }

  private aggregate(envelope: RunEventEnvelope): void {
    const { event, payload } = envelope;
    const now = Date.now();
    const occurredMs = envelope.occurred_at ? Date.parse(envelope.occurred_at) : NaN;
    if (Number.isFinite(occurredMs)) {
      if (this.firstEventOccurredAt === null) {
        this.firstEventOccurredAt = occurredMs;
      }
      this.lastEventOccurredAt = occurredMs;
    }
    if (this.streamStartedAt === null && (event === "text.delta" || event === "reasoning.summary" || event === "tool.started")) {
      this.streamStartedAt = now;
    }
    if (event === "text.delta" || event === "reasoning.summary" || event === "usage.updated") {
      this.lastEventAt = now;
    }

    const ts = Number.isFinite(occurredMs) ? occurredMs : now;

    switch (event) {
      case "draft.delta": {
        const p = payload as { draft_id: string; parent_node_id?: string; delta: string };
        if (p?.draft_id && p.delta && !p.parent_node_id) {
          this.drafts.set(p.draft_id, (this.drafts.get(p.draft_id) ?? "") + p.delta);
          if (this.firstTextOccurredAt === null) this.firstTextOccurredAt = ts;
        }
        break;
      }
      case "draft.closed":
        this.drafts.delete((payload as { draft_id: string }).draft_id);
        break;
      case "approval.decided":
        if (this.activeApproval?.approval_id === (payload as { approval_id: string }).approval_id) {
          this.activeApproval = null;
        }
        break;
      case "text.delta": {
        const p = payload as { delta: string; node_id?: string; parent_node_id?: string };
        if (p?.delta) {
          if (p.node_id && (p.parent_node_id || this.findSubagentByNodeId(p.node_id))) {
            const sub = this.findSubagentForTool(p.node_id, p.parent_node_id, undefined, undefined, envelope.seq, ts);
            if (sub) {
              this.closeOpenSubagentThinking(sub, ts);
              sub.phase = "observe";
              sub.textBuffer += p.delta;
              break;
            }
          }
          this.closeOpenThinking(ts);
          if (this.firstTextOccurredAt === null && Number.isFinite(occurredMs)) {
            this.firstTextOccurredAt = occurredMs;
          }
          this.textAccumulator += p.delta;
        }
        break;
      }
      case "reasoning.summary": {
        const p = payload as { summary: string; node_id?: string; parent_node_id?: string };
        if (p?.summary) {
          let targetSub: RunTimelineSubagentItem | undefined;
          if (p.node_id && (p.parent_node_id || this.findSubagentByNodeId(p.node_id))) {
            targetSub = this.findSubagentForTool(p.node_id, p.parent_node_id, undefined, undefined, envelope.seq, ts);
          } else if (!p.node_id) {
            targetSub = this.findLatestOpenSubagent();
          }
          if (targetSub) {
            const subTail = targetSub.thinkingItems[targetSub.thinkingItems.length - 1];
            if (subTail && subTail.status === "thinking") {
              subTail.summary = p.summary;
            } else {
              targetSub.thinkingItems.push({
                kind: "thinking",
                id: `sub-think-${targetSub.nodeId}-${envelope.seq}`,
                seq: envelope.seq,
                summary: p.summary,
                status: "thinking",
                startedAtMs: ts,
                endedAtMs: null,
              });
            }
            break;
          }

          this.reasoningSummary = p.summary;
          const tail = this.timeline[this.timeline.length - 1];
          if (tail && tail.kind === "thinking" && tail.status === "thinking") {
            tail.summary = p.summary;
          } else {
            this.timeline.push({
              kind: "thinking",
              id: `think-${envelope.seq}`,
              seq: envelope.seq,
              summary: p.summary,
              status: "thinking",
              startedAtMs: ts,
              endedAtMs: null,
            });
          }
        }
        break;
      }
      case "tool.started": {
        const p = payload as ToolStartedPayload;
        if (p?.invocation_id) {
          this.activeTools.set(p.invocation_id, {
            toolName: p.tool_key || p.tool_id,
            toolKey: p.tool_key,
            toolTitle: p.tool_title,
            agentKey: p.agent_key,
            agentTitle: p.agent_title,
            startedAt: Date.now(),
            argumentsSummary: p.arguments_summary,
            argumentsPreview: p.arguments_preview,
          });
          const sub = this.findSubagentForTool(p.node_id, p.parent_node_id, p.agent_key, p.agent_title, envelope.seq, ts);
          if (sub) {
            this.closeOpenSubagentThinking(sub, ts);
            sub.phase = "act";
            if (!sub.activeTools.some((t) => t.invocationId === p.invocation_id)) {
              sub.activeTools.push({
                invocationId: p.invocation_id,
                toolName: p.tool_key || p.tool_id,
                toolKey: p.tool_key,
                toolTitle: p.tool_title,
                agentKey: p.agent_key,
                agentTitle: p.agent_title,
                startedAt: ts,
                argumentsSummary: p.arguments_summary,
                argumentsPreview: p.arguments_preview,
              });
            }
          } else {
            this.closeOpenThinking(ts);
            const rawTarget = p.arguments_preview?.agent_key;
            this.timeline.push({
              kind: "tool",
              id: `tool-${p.invocation_id}`,
              seq: envelope.seq,
              invocationId: p.invocation_id,
              nodeId: p.node_id,
              toolKey: p.tool_key ?? p.tool_id,
              toolTitle: p.tool_title,
              argumentsSummary: p.arguments_summary,
              argumentsPreview: p.arguments_preview,
              targetAgentKey: typeof rawTarget === "string" ? rawTarget : undefined,
              status: "running",
              startedAtMs: ts,
              endedAtMs: null,
            });
          }
        }
        break;
      }
      case "tool.completed": {
        const p = payload as ToolCompletedPayload;
        if (p?.invocation_id) {
          const active = this.activeTools.get(p.invocation_id);
          this.activeTools.delete(p.invocation_id);
          const merged: ToolCompletedPayload = {
            ...p,
            tool_key: p.tool_key ?? active?.toolKey ?? active?.toolName,
            tool_title: p.tool_title ?? active?.toolTitle,
            agent_key: p.agent_key ?? active?.agentKey,
            agent_title: p.agent_title ?? active?.agentTitle,
            arguments_summary: p.arguments_summary ?? active?.argumentsSummary,
            arguments_preview: p.arguments_preview ?? active?.argumentsPreview,
          };
          this.completedTools.push(merged);

          let matchedInSub = false;
          for (const item of this.timeline) {
            if (item.kind !== "subagent") continue;
            const subIdx = item.activeTools.findIndex((t) => t.invocationId === p.invocation_id);
            if (subIdx >= 0 || (p.node_id && item.nodeId === p.node_id)) {
              if (subIdx >= 0) {
                const subActive = item.activeTools[subIdx];
                item.activeTools.splice(subIdx, 1);
                item.completedTools.push({
                  ...merged,
                  tool_key: merged.tool_key ?? subActive.toolKey ?? subActive.toolName,
                  tool_title: merged.tool_title ?? subActive.toolTitle,
                  agent_key: merged.agent_key ?? subActive.agentKey,
                  agent_title: merged.agent_title ?? subActive.agentTitle,
                  arguments_summary: merged.arguments_summary ?? subActive.argumentsSummary,
                  arguments_preview: merged.arguments_preview ?? subActive.argumentsPreview,
                });
              } else {
                item.completedTools.push(merged);
              }
              matchedInSub = true;
              break;
            }
          }

          if (!matchedInSub) {
            if (merged.tool_key === "delegate_subagent") {
              const subNodeId =
                typeof merged.result_preview?.sub_node_id === "string"
                  ? merged.result_preview.sub_node_id
                  : "";
              const subAgentKey =
                typeof merged.result_preview?.agent_key === "string"
                  ? merged.result_preview.agent_key
                  : typeof merged.arguments_preview?.agent_key === "string"
                    ? merged.arguments_preview.agent_key
                    : "";
              const targetSub =
                (subNodeId ? this.findSubagentByNodeId(subNodeId) : undefined) ??
                (subAgentKey ? this.findLatestSubagentByAgentKey(subAgentKey) : undefined);
              if (targetSub) {
                const taskPrompt = merged.arguments_preview?.task_prompt;
                if (!targetSub.taskSummary && typeof taskPrompt === "string" && taskPrompt.trim()) {
                  targetSub.taskSummary = taskPrompt.trim();
                }
                const summaryText = merged.result_preview?.summary;
                if (!targetSub.textBuffer.trim() && typeof summaryText === "string" && summaryText.trim()) {
                  targetSub.textBuffer = summaryText.trim();
                }
              }
            }
            const toolItem = this.findToolItem(p.invocation_id);
            if (toolItem) {
              toolItem.status = p.success ? "succeeded" : "failed";
              toolItem.endedAtMs = ts;
              toolItem.durationMs = p.duration_ms;
              toolItem.completed = merged;
              if (!toolItem.toolKey) toolItem.toolKey = merged.tool_key;
              if (!toolItem.toolTitle) toolItem.toolTitle = merged.tool_title;
            } else {
              const rawTarget = merged.result_preview?.agent_key ?? merged.arguments_preview?.agent_key;
              this.timeline.push({
                kind: "tool",
                id: `tool-${p.invocation_id}`,
                seq: envelope.seq,
                invocationId: p.invocation_id,
                nodeId: p.node_id,
                toolKey: merged.tool_key,
                toolTitle: merged.tool_title,
                argumentsSummary: merged.arguments_summary,
                argumentsPreview: merged.arguments_preview,
                targetAgentKey: typeof rawTarget === "string" ? rawTarget : undefined,
                status: p.success ? "succeeded" : "failed",
                startedAtMs: ts,
                endedAtMs: ts,
                durationMs: p.duration_ms,
                completed: merged,
              });
            }
          }
        }
        break;
      }
      case "tool.guard_decided": {
        const p = payload as ToolGuardDecidedPayload;
        if (p?.tool_key) {
          this.guardDecisions.push(p);
        }
        break;
      }
      case "approval.required": {
        this.activeApproval = payload as ApprovalRequiredPayload;
        break;
      }
      case "question.required": {
        const p = payload as { question_id: string; node_id?: string };
        this.pendingQuestionId = p.question_id;
        this.closeOpenThinking(ts);
        const existing = this.timeline.find(
          (item): item is RunTimelineQuestionItem =>
            item.kind === "question" && item.questionId === p.question_id
        );
        if (!existing) {
          this.timeline.push({
            kind: "question",
            id: `question-${p.question_id}`,
            seq: envelope.seq,
            nodeId: p.node_id ?? "",
            questionId: p.question_id,
            status: "open",
            timestamp: envelope.occurred_at || new Date(ts).toISOString(),
          });
        }
        break;
      }
      case "question.answered": {
        const p = payload as { question_id: string; node_id?: string };
        if (this.pendingQuestionId === p.question_id) this.pendingQuestionId = null;
        const existing = this.timeline.find(
          (item): item is RunTimelineQuestionItem =>
            item.kind === "question" && item.questionId === p.question_id
        );
        if (existing) {
          existing.status = "answered";
        } else {
          this.timeline.push({
            kind: "question",
            id: `question-${p.question_id}`,
            seq: envelope.seq,
            nodeId: p.node_id ?? "",
            questionId: p.question_id,
            status: "answered",
            timestamp: envelope.occurred_at || new Date(ts).toISOString(),
          });
        }
        break;
      }
      case "node.updated": {
        const p = payload as NodeUpdatedPayload;
        if (p?.node_id) {
          this.nodeStates.set(p.node_id, p);
          if (p.parent_node_id) {
            this.closeOpenThinking(ts);
            let sub = this.findSubagentByNodeId(p.node_id);
            if (!sub) {
              sub = {
                kind: "subagent",
                id: `sub-${p.node_id}`,
                seq: envelope.seq,
                nodeId: p.node_id,
                parentNodeId: p.parent_node_id,
                agentKey: p.agent_key,
                agentTitle: p.agent_title,
                status: p.status,
                phase: p.phase,
                taskSummary: p.task_summary,
                outputSummary: p.output_summary,
                errorCode: p.error_code,
                errorMessage: p.error_message,
                textBuffer: "",
                thinkingItems: [],
                startedAtMs: ts,
                endedAtMs: isTerminalNodeStatus(p.status) ? ts : null,
                activeTools: [],
                completedTools: [],
                inputTokens: 0,
                outputTokens: 0,
                costMicros: 0,
                currency: "CNY",
              };
              this.timeline.push(sub);
            } else {
              sub.status = p.status;
              if (p.agent_key) sub.agentKey = p.agent_key;
              if (p.agent_title) sub.agentTitle = p.agent_title;
              if (p.phase) sub.phase = p.phase;
              if (p.task_summary && !sub.taskSummary) sub.taskSummary = p.task_summary;
              if (p.output_summary) sub.outputSummary = p.output_summary;
              if (p.error_code) sub.errorCode = p.error_code;
              if (p.error_message) sub.errorMessage = p.error_message;
              if (isTerminalNodeStatus(p.status)) {
                if (sub.endedAtMs === null) sub.endedAtMs = ts;
                sub.activeTools = [];
                this.closeOpenSubagentThinking(sub, ts);
              }
            }
          }
        }
        break;
      }
      case "usage.updated": {
        const update = payload as UsageUpdatedPayload;
        this.llmRounds += 1;
        this.latestInputTokens = update.input_tokens ?? 0;
        this.latestCachedTokens = update.cached_tokens ?? 0;
        this.usageRounds.push({ ...update });
        if (update.node_id) {
          const sub = this.findSubagentByNodeId(update.node_id);
          if (sub) {
            sub.inputTokens += update.input_tokens ?? 0;
            sub.outputTokens += update.output_tokens ?? 0;
            sub.costMicros += update.cost_micros ?? 0;
            if (update.currency) sub.currency = update.currency;
            if (update.model_used) sub.modelUsed = update.model_used;
          }
        }
        this.usage = this.usage ? {
          ...update,
          input_tokens: this.usage.input_tokens + update.input_tokens,
          output_tokens: this.usage.output_tokens + update.output_tokens,
          cached_tokens: (this.usage.cached_tokens ?? 0) + (update.cached_tokens ?? 0),
          reasoning_tokens: (this.usage.reasoning_tokens ?? 0) + (update.reasoning_tokens ?? 0),
          cost_micros: this.usage.cost_micros + update.cost_micros,
          estimated: this.usage.estimated || update.estimated,
        } : {
          ...update,
          cached_tokens: update.cached_tokens ?? 0,
          reasoning_tokens: update.reasoning_tokens ?? 0,
        };
        break;
      }
      case "workspace.changed": {
        const change = payload as WorkspaceChangedPayload;
        if (change?.resource_type) {
          this.workspaceChanges.push(change);
          if (this.workspaceChanges.length > 50) {
            this.workspaceChanges.shift();
          }
        }
        break;
      }
      case "run.succeeded":
      case "run.failed":
      case "run.cancelled": {
        this.drafts.clear();
        const failPayload = payload as {
          code?: string;
          error_code?: string;
          message?: string;
          error_message?: string;
          duration_ms?: number;
        } | undefined;
        const duration = failPayload?.duration_ms;
        if (typeof duration === "number" && Number.isFinite(duration) && duration >= 0) {
          this.terminalDurationMs = duration;
        }
        if (event === "run.failed") {
          this.failureCode = failPayload?.code || failPayload?.error_code || null;
          this.failureMessage = failPayload?.message || failPayload?.error_message || null;
        } else {
          this.failureCode = null;
          this.failureMessage = null;
        }
        this.closeOpenThinking(ts);
        this.isCompleted = true;
        this.terminalEvent = event;
        this.activeTools.clear();
        for (const item of this.timeline) {
          if (item.kind === "subagent") {
            if (item.activeTools.length > 0) item.activeTools = [];
            this.closeOpenSubagentThinking(item, ts);
          }
        }
        break;
      }
    }
  }

  private closeOpenThinking(ts: number): void {
    for (const item of this.timeline) {
      if (item.kind === "thinking" && item.status === "thinking") {
        item.status = "done";
        item.endedAtMs = ts;
      }
    }
  }

  private closeOpenSubagentThinking(sub: RunTimelineSubagentItem, ts: number): void {
    for (const item of sub.thinkingItems) {
      if (item.status === "thinking") {
        item.status = "done";
        item.endedAtMs = ts;
      }
    }
  }

  private findLatestOpenSubagent(): RunTimelineSubagentItem | undefined {
    for (let i = this.timeline.length - 1; i >= 0; i--) {
      const item = this.timeline[i];
      if (item.kind === "subagent" && item.endedAtMs === null && !isTerminalNodeStatus(item.status)) {
        return item;
      }
    }
    return undefined;
  }

  private findLatestSubagentByAgentKey(agentKey: string): RunTimelineSubagentItem | undefined {
    for (let i = this.timeline.length - 1; i >= 0; i--) {
      const item = this.timeline[i];
      if (item.kind === "subagent" && item.agentKey === agentKey) {
        return item;
      }
    }
    return undefined;
  }

  private findToolItem(invocationId: string): RunTimelineToolItem | undefined {
    for (let i = this.timeline.length - 1; i >= 0; i--) {
      const item = this.timeline[i];
      if (item.kind === "tool" && item.invocationId === invocationId) {
        return item;
      }
    }
    return undefined;
  }

  private findSubagentByNodeId(nodeId: string): RunTimelineSubagentItem | undefined {
    for (let i = this.timeline.length - 1; i >= 0; i--) {
      const item = this.timeline[i];
      if (item.kind === "subagent" && item.nodeId === nodeId) {
        return item;
      }
    }
    return undefined;
  }

  private findSubagentForTool(
    nodeId: string,
    parentNodeId: string | undefined,
    agentKey: string | undefined,
    agentTitle: string | undefined,
    seq: number,
    ts: number,
  ): RunTimelineSubagentItem | undefined {
    if (nodeId) {
      const existing = this.findSubagentByNodeId(nodeId);
      if (existing) return existing;
    }
    if (parentNodeId && nodeId) {
      const created: RunTimelineSubagentItem = {
        kind: "subagent",
        id: `sub-${nodeId}`,
        seq,
        nodeId,
        parentNodeId,
        agentKey,
        agentTitle,
        status: "running",
        textBuffer: "",
        thinkingItems: [],
        startedAtMs: ts,
        endedAtMs: null,
        activeTools: [],
        completedTools: [],
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 0,
        currency: "CNY",
      };
      this.timeline.push(created);
      return created;
    }
    return undefined;
  }

  private enforceLimits(): void {
    let removed = false;
    while (this.events.length > MAX_BUFFER_EVENTS || this.currentBytes > MAX_BUFFER_BYTES) {
      const oldest = this.events.shift();
      if (!oldest) break;
      this.currentBytes -= new TextEncoder().encode(JSON.stringify(oldest)).byteLength;
      removed = true;
    }
    if (removed) {
      this.isTruncated = true;
      // Rebuild only retained display data. Dropping an event without dropping
      // its aggregate would leave unbounded text/tool memory behind.
      this.drafts.clear();
    this.textAccumulator = ""; this.reasoningSummary = ""; this.timeline = [];
      this.activeTools.clear(); this.completedTools = []; this.guardDecisions = []; this.nodeStates.clear();
      this.usage = null; this.usageRounds = []; this.llmRounds = 0;
      this.latestInputTokens = 0; this.latestCachedTokens = 0;
      this.firstEventOccurredAt = null; this.firstTextOccurredAt = null;
      this.lastEventOccurredAt = null; this.terminalDurationMs = null;
      this.workspaceChanges = []; this.activeApproval = null; this.pendingQuestionId = null;
      for (const event of this.events) this.aggregate(event);
    }
  }

  markTruncated(): void { this.isTruncated = true; }

  /** 获取最新游标 seq */
  getLastSeq(): Seq | 0 {
    return this.lastSeq;
  }

  /** 获取当前事件总数 */
  getEventCount(): number {
    return this.events.length;
  }

  /** 获取只读事件列表快照 */
  getEvents(): readonly RunEventEnvelope[] {
    return this.events;
  }

  /** 获取当前聚合渲染状态 */
  getAggregatedState(): AggregatedRunState {
    return {
      runId: this.runId,
      lastSeq: this.lastSeq,
      textBuffer: this.textAccumulator,
      drafts: new Map(this.drafts),
      reasoningSummary: this.reasoningSummary,
      timeline: this.timeline.map((item) =>
        item.kind === "subagent"
          ? {
              ...item,
              thinkingItems: item.thinkingItems.map((t) => ({ ...t })),
              activeTools: item.activeTools.map((t) => ({ ...t })),
              completedTools: [...item.completedTools],
            }
          : { ...item }
      ),
      activeTools: new Map(this.activeTools),
      completedTools: [...this.completedTools],
      guardDecisions: [...this.guardDecisions],
      activeApproval: this.activeApproval ? { ...this.activeApproval } : null,
      pendingQuestionId: this.pendingQuestionId,
      nodeStates: new Map(this.nodeStates),
      usage: this.usage ? { ...this.usage } : null,
      usageRounds: this.usageRounds.map((item) => ({ ...item })),
      llmRounds: this.llmRounds,
      latestInputTokens: this.latestInputTokens,
      latestCachedTokens: this.latestCachedTokens,
      workspaceChanges: [...this.workspaceChanges],
      streamStartedAt: this.streamStartedAt,
      lastEventAt: this.lastEventAt,
      firstEventOccurredAt: this.firstEventOccurredAt,
      firstTextOccurredAt: this.firstTextOccurredAt,
      lastEventOccurredAt: this.lastEventOccurredAt,
      terminalDurationMs: this.terminalDurationMs,
      failureCode: this.failureCode,
      failureMessage: this.failureMessage,
      isCompleted: this.isCompleted,
      terminalEvent: this.terminalEvent,
      isTruncated: this.isTruncated,
    };
  }

  /** 清空缓冲区 */
  clear(): void {
    this.events.length = 0;
    this.currentBytes = 0;
    this.lastSeq = 0;
    this.drafts.clear();
    this.textAccumulator = "";
    this.reasoningSummary = "";
    this.timeline = [];
    this.activeTools.clear();
    this.completedTools = [];
    this.guardDecisions = [];
    this.activeApproval = null;
    this.pendingQuestionId = null;
    this.nodeStates.clear();
    this.workspaceChanges = [];
    this.usage = null;
    this.usageRounds = [];
    this.llmRounds = 0;
    this.latestInputTokens = 0;
    this.latestCachedTokens = 0;
    this.streamStartedAt = null;
    this.lastEventAt = null;
    this.firstEventOccurredAt = null;
    this.firstTextOccurredAt = null;
    this.lastEventOccurredAt = null;
    this.terminalDurationMs = null;
    this.failureCode = null;
    this.failureMessage = null;
    this.isCompleted = false;
    this.terminalEvent = null;
    this.isTruncated = false;
  }
}
