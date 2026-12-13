import React, { useMemo, useState } from "react";
import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronRight, ShieldCheck } from "lucide-react";
import type {
  AgentAnsweredQuestion,
  ArtifactView,
  CatalogDefinition,
  QuestionResponseSchema,
  ToolCompletedPayload,
  ToolGuardDecidedPayload,
} from "@inklore/contracts";
import type {
  RunTimelineItem,
  RunTimelineQuestionItem,
  RunTimelineSubagentItem,
  RunTimelineThinkingItem,
  RunTimelineToolItem,
} from "@inklore/transport";
import { AgentAvatarIcon, ModelBrandIcon, cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { MarkdownPreview } from "../../../components/editor/MarkdownPreview";
import { formatCnyFromMicros } from "../../../api/llm";
import { formatTokenCount, THINK_LABELS } from "../utils/modelSpecs";
import type { AgentMotionPack, ModelCapabilitySpec } from "../types";
import { AgentMotionIcon, type MotionIconKind } from "./AgentMotionIcons";
import { RsiScoreTimeline } from "./RsiScoreTimeline";
import { formatDurationLabel } from "./RunTelemetryStrip";
import {
  resolveActionFromPreviews,
  resolveToolMotionKind,
  ToolExecutionTimeline,
  type ActiveToolItem,
} from "./ToolExecutionTimeline";

export interface ChronologicalNodeMeta {
  id: string;
  node_key?: string;
  parent_node_id?: string | null;
  definition_key?: string;
  role: string;
  title?: string;
  model_id?: string | null;
  model_used?: string | null;
  reasoning_effort?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_micros?: number;
  rsi_rounds?: number;
  rsi_scores?: unknown[];
  status: string;
  phase?: string;
  error_code?: string | null;
}

export interface RunChronologicalStreamProps {
  timeline: RunTimelineItem[];
  guardDecisions?: ToolGuardDecidedPayload[];
  nodes: ChronologicalNodeMeta[];
  definitions: CatalogDefinition[];
  leadDefinition?: CatalogDefinition | null;
  leadNodeId?: string;
  modelSpecs: ModelCapabilitySpec[];
  selectedModel?: ModelCapabilitySpec | null;
  artifacts?: ArtifactView[];
  seenTools?: Map<string, { key?: string; title?: string }>;
  animPack: AgentMotionPack;
  isRunActive: boolean;
  fallbackReasoningSummary?: string;
  fallbackActiveTools?: Array<[string, ActiveToolItem]>;
  fallbackCompletedTools?: ToolCompletedPayload[];
  answeredQuestions?: AgentAnsweredQuestion[];
  pendingQuestionIds?: string[];
  resolveToolLabel: (toolKey?: string | null, toolTitle?: string | null) => string;
  resolveNodeTitle: (
    node: ChronologicalNodeMeta,
    definitions: CatalogDefinition[],
    fallbackDef: CatalogDefinition | undefined,
    index: number
  ) => string;
  resolveNodePhaseText: (status: string, phase?: string) => string;
  formatGuardDecision?: (verdict: string, confidencePct: number) => string;
  onNavigateRelation?: (relationId?: string) => void;
  onOpenSubagentTab?: (nodeId: string) => void;
}

type StreamSegment =
  | { kind: "thinking"; item: RunTimelineThinkingItem }
  | { kind: "subagent"; item: RunTimelineSubagentItem; index: number }
  | { kind: "tools"; id: string; tools: RunTimelineToolItem[] }
  | { kind: "question"; item: RunTimelineQuestionItem; answered?: AgentAnsweredQuestion };

function extractThinkingHeading(summary: string): string | null {
  const firstLine = summary
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;
  const boldMatch = /^\*\*(.+?)\*\*$/.exec(firstLine);
  const raw = boldMatch ? boldMatch[1].trim() : firstLine.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
  if (!raw) return null;
  return raw.length > 52 ? `${raw.slice(0, 52)}…` : raw;
}

const SYNTHETIC_STEP_LINE_RE = /^\[Step\s+(\d+)\]\s*(?:Invoking tools|Tool decision)\s*:\s*(.*)$/i;
const TOOL_TURN_XML_RE = /^<tool_turn\s+step="(\d+)"\s+tools="([^"]*)"\s*\/>$/i;

export type ProseChunk =
  | { kind: "markdown"; text: string }
  | { kind: "step"; step: string; tools: Array<{ key: string; count: number }> };

export function splitProseAndSyntheticSteps(raw: string): ProseChunk[] {
  const chunks: ProseChunk[] = [];
  let mdLines: string[] = [];

  const flushMd = () => {
    const joined = mdLines.join("\n").trim();
    if (joined) chunks.push({ kind: "markdown", text: joined });
    mdLines = [];
  };

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    const stepMatch = SYNTHETIC_STEP_LINE_RE.exec(trimmed) ?? TOOL_TURN_XML_RE.exec(trimmed);
    if (stepMatch) {
      flushMd();
      const step = stepMatch[1];
      const rawTools = stepMatch[2]
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && s !== "none");
      const counts = new Map<string, number>();
      for (const key of rawTools) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      chunks.push({
        kind: "step",
        step,
        tools: Array.from(counts.entries()).map(([key, count]) => ({ key, count })),
      });
    } else {
      mdLines.push(line);
    }
  }
  flushMd();
  return chunks;
}

export const RunChronologicalStream: React.FC<RunChronologicalStreamProps> = ({
  timeline,
  guardDecisions = [],
  nodes,
  definitions,
  leadDefinition,
  leadNodeId,
  modelSpecs,
  selectedModel,
  artifacts = [],
  seenTools,
  animPack,
  isRunActive,
  fallbackReasoningSummary = "",
  fallbackActiveTools = [],
  fallbackCompletedTools = [],
  answeredQuestions = [],
  pendingQuestionIds = [],
  resolveToolLabel,
  resolveNodeTitle,
  resolveNodePhaseText,
  formatGuardDecision,
  onNavigateRelation,
  onOpenSubagentTab,
}) => {
  const { t } = useTranslation();
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedQuestions, setExpandedQuestions] = useState<Record<string, boolean>>({});
  const [expandedSubagents, setExpandedSubagents] = useState<Record<string, boolean>>({});
  const [expandedSubProcess, setExpandedSubProcess] = useState<Record<string, boolean>>({});
  const [expandedSubProse, setExpandedSubProse] = useState<Record<string, boolean>>({});

  const nodeById = useMemo(() => {
    const map = new Map<string, ChronologicalNodeMeta>();
    for (const n of nodes) map.set(n.id, n);
    return map;
  }, [nodes]);

  const answeredById = useMemo(() => {
    const map = new Map<string, AgentAnsweredQuestion>();
    for (const q of answeredQuestions) map.set(q.id, q);
    return map;
  }, [answeredQuestions]);

  const pendingIdSet = useMemo(() => new Set(pendingQuestionIds), [pendingQuestionIds]);

  const segments = useMemo<StreamSegment[]>(() => {
    if (timeline.length === 0) return [];
    const subAgentKeys = new Set<string>();
    let hasAnySubagent = false;
    for (const item of timeline) {
      if (item.kind === "subagent") {
        hasAnySubagent = true;
        if (item.agentKey) subAgentKeys.add(item.agentKey);
      }
    }

    const grouped: StreamSegment[] = [];
    let subIdx = 0;

    for (const item of timeline) {
      if (item.kind === "tool") {
        // When a subagent timeline entry exists for this delegation, hide the duplicate delegate wrapper unless it failed.
        if (
          item.toolKey === "delegate_subagent" &&
          item.status !== "failed" &&
          hasAnySubagent &&
          (!item.targetAgentKey || subAgentKeys.has(item.targetAgentKey))
        ) {
          continue;
        }
        const tail = grouped[grouped.length - 1];
        if (tail && tail.kind === "tools") {
          tail.tools.push(item);
        } else {
          grouped.push({ kind: "tools", id: item.id, tools: [item] });
        }
      } else if (item.kind === "thinking") {
        grouped.push({ kind: "thinking", item });
      } else if (item.kind === "subagent") {
        grouped.push({ kind: "subagent", item, index: ++subIdx });
      } else if (item.kind === "question") {
        if (pendingIdSet.has(item.questionId)) continue;
        const answered = answeredById.get(item.questionId);
        if (item.status === "answered" || answered) {
          grouped.push({ kind: "question", item, answered });
        }
      }
    }
    return grouped;
  }, [timeline, answeredById, pendingIdSet]);

  const lastToolSegIdx = useMemo(() => {
    let last = -1;
    for (let i = 0; i < segments.length; i += 1) {
      if (segments[i].kind === "tools") last = i;
    }
    return last;
  }, [segments]);

  const unmatchedAnsweredQuestions = useMemo(() => {
    const seen = new Set<string>();
    for (const seg of segments) {
      if (seg.kind === "question") seen.add(seg.item.questionId);
    }
    return answeredQuestions.filter((q) => !pendingIdSet.has(q.id) && !seen.has(q.id));
  }, [segments, answeredQuestions, pendingIdSet]);

  // Match guard decisions to subagents or timeline tool items by node_id / tool_key so pills stay inline.
  const unmatchedGuardDecisions = useMemo(() => {
    if (guardDecisions.length === 0) return [];
    const matchedIndices = new Set<number>();
    for (let gIdx = 0; gIdx < guardDecisions.length; gIdx += 1) {
      const dec = guardDecisions[gIdx];
      const hitSub = timeline.some(
        (item) =>
          item.kind === "subagent" &&
          item.nodeId === dec.node_id &&
          item.completedTools.some(
            (ct) => (ct.tool_key ?? seenTools?.get(ct.invocation_id)?.key) === dec.tool_key || !dec.tool_key
          )
      );
      const hitTopTool = timeline.some(
        (item) =>
          item.kind === "tool" &&
          item.nodeId === dec.node_id &&
          (item.toolKey === dec.tool_key || !dec.tool_key)
      );
      if (hitSub || hitTopTool) matchedIndices.add(gIdx);
    }
    return guardDecisions.filter((_, i) => !matchedIndices.has(i));
  }, [guardDecisions, timeline, seenTools]);

  // Legacy/empty-timeline fallback if a turn was archived before timeline capture existed
  if (segments.length === 0) {
    const fallbackSubs = nodes.filter(
      (n) => n.id !== leadNodeId && n.role !== "supervisor" && n.role !== "lead"
    );
    const hasAnything =
      Boolean(fallbackReasoningSummary) ||
      fallbackActiveTools.length > 0 ||
      fallbackCompletedTools.length > 0 ||
      guardDecisions.length > 0 ||
      fallbackSubs.length > 0 ||
      unmatchedAnsweredQuestions.length > 0 ||
      isRunActive;
    if (!hasAnything) return null;

    return (
      <div className="space-y-1.5">
        {fallbackReasoningSummary || isRunActive ? (
          <ThinkingRow
            id="fallback-think"
            summary={fallbackReasoningSummary}
            isThinking={isRunActive && !fallbackReasoningSummary}
            durationText={null}
            expanded={Boolean(expandedThinking["fallback-think"] ?? (isRunActive && Boolean(fallbackReasoningSummary)))}
            onToggle={() =>
              setExpandedThinking((prev) => ({
                ...prev,
                "fallback-think": !(prev["fallback-think"] ?? (isRunActive && Boolean(fallbackReasoningSummary))),
              }))
            }
            animPack={animPack}
          />
        ) : null}

        {fallbackActiveTools.length > 0 || fallbackCompletedTools.length > 0 || guardDecisions.length > 0 ? (
          <ToolExecutionTimeline
            hideHeader
            activeTools={fallbackActiveTools}
            completedTools={fallbackCompletedTools}
            guardDecisions={guardDecisions}
            seenTools={seenTools}
            animPack={animPack}
            resolveToolLabel={resolveToolLabel}
            formatGuardDecision={formatGuardDecision}
            onNavigateRelation={onNavigateRelation}
          />
        ) : null}

        {fallbackSubs.map((node, idx) => {
          const title = resolveNodeTitle(node, definitions, leadDefinition ?? undefined, idx + 1);
          const phaseText = resolveNodePhaseText(node.status, node.phase);
          const isNodeRunning = node.status === "running" || node.status === "pending" || node.status === "ready";
          const isNodeDone = node.status === "succeeded" || node.status === "completed";
          const isNodeFail = node.status === "failed" || node.status === "cancelled";
          const totalTok = (node.input_tokens ?? 0) + (node.output_tokens ?? 0);
          const modelSpec =
            (node.model_used ? modelSpecs.find((m) => m.id === node.model_used || m.upstreamName === node.model_used) : undefined) ??
            (node.model_id ? modelSpecs.find((m) => m.id === node.model_id) : undefined) ??
            selectedModel;
          const effortLabel = node.reasoning_effort
            ? THINK_LABELS[node.reasoning_effort as keyof typeof THINK_LABELS] ?? node.reasoning_effort
            : "";

          return (
            <div key={node.id} className="flex items-center justify-between gap-2 rounded-md px-1 py-1 text-xs">
              <span className="flex min-w-0 items-center gap-1.5">
                {isNodeRunning ? (
                  <AgentMotionIcon kind="run" pack={animPack} />
                ) : isNodeDone ? (
                  <CheckCircle2 size={12} className="shrink-0 text-[var(--status-success)]" aria-hidden="true" />
                ) : isNodeFail ? (
                  <AlertTriangle size={12} className="shrink-0 text-[var(--status-danger)]" aria-hidden="true" />
                ) : null}
                <AgentAvatarIcon
                  definitionKey={node.definition_key}
                  role={node.role}
                  nodeKey={node.node_key}
                  size={15}
                />
                <span className="truncate font-medium text-[var(--text-primary)]">{title}</span>
                <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">子代理</span>
                <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                  · {phaseText}
                  {totalTok > 0 ? ` · ${formatTokenCount(totalTok)} tok` : ""}
                </span>
              </span>
              {modelSpec ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                  <ModelBrandIcon
                    name={modelSpec.upstreamName || modelSpec.label}
                    provider={modelSpec.provider}
                    size={11}
                  />
                  <span className="max-w-[96px] truncate">{modelSpec.label}</span>
                  {effortLabel ? <span className="opacity-75">· {effortLabel}</span> : null}
                </span>
              ) : null}
            </div>
          );
        })}
        {unmatchedAnsweredQuestions.map((aq) => (
          <AnsweredQuestionDisclosureRow
            key={`answered-q-${aq.id}`}
            questionId={aq.id}
            answered={aq}
            expanded={Boolean(expandedQuestions[aq.id])}
            onToggle={() =>
              setExpandedQuestions((prev) => ({ ...prev, [aq.id]: !prev[aq.id] }))
            }
            t={t}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {segments.map((seg, segIdx) => {
        if (seg.kind === "thinking") {
          const item = seg.item;
          const isThinking = item.status === "thinking" && isRunActive;
          const durSec =
            item.endedAtMs && item.endedAtMs > item.startedAtMs
              ? (item.endedAtMs - item.startedAtMs) / 1000
              : 0;
          const durationText = durSec >= 0.1 ? formatDurationLabel(durSec) : null;
          const isOpen = expandedThinking[item.id] ?? isThinking;

          return (
            <ThinkingRow
              key={item.id}
              id={item.id}
              summary={item.summary}
              isThinking={isThinking}
              durationText={durationText}
              expanded={isOpen}
              onToggle={() =>
                setExpandedThinking((prev) => ({ ...prev, [item.id]: !(prev[item.id] ?? isThinking) }))
              }
              animPack={animPack}
            />
          );
        }

        if (seg.kind === "question") {
          const qId = seg.item.questionId;
          return (
            <AnsweredQuestionDisclosureRow
              key={seg.item.id}
              questionId={qId}
              answered={seg.answered}
              expanded={Boolean(expandedQuestions[qId])}
              onToggle={() =>
                setExpandedQuestions((prev) => ({ ...prev, [qId]: !prev[qId] }))
              }
              t={t}
            />
          );
        }

        if (seg.kind === "tools") {
          const sliceActive: Array<[string, ActiveToolItem]> = [];
          const sliceCompleted: ToolCompletedPayload[] = [];
          for (const t of seg.tools) {
            if (t.status === "running" && isRunActive) {
              sliceActive.push([
                t.invocationId,
                {
                  toolName: t.toolKey ?? "tool",
                  toolKey: t.toolKey,
                  toolTitle: t.toolTitle,
                  startedAt: t.startedAtMs,
                  argumentsSummary: t.argumentsSummary,
                  argumentsPreview: t.argumentsPreview,
                },
              ]);
            } else if (t.completed) {
              sliceCompleted.push(t.completed);
            } else {
              sliceCompleted.push({
                node_id: t.nodeId,
                tool_key: t.toolKey,
                tool_title: t.toolTitle,
                invocation_id: t.invocationId,
                success: t.status !== "failed",
                result_ref: null,
                error_code: t.status === "failed" ? "cancelled" : null,
                arguments_summary: t.argumentsSummary,
                arguments_preview: t.argumentsPreview,
                duration_ms: t.durationMs,
              });
            }
          }

          if (sliceActive.length === 0 && sliceCompleted.length === 0) return null;

          const segNodeIds = new Set(seg.tools.map((tool) => tool.nodeId));
          const segGuards = guardDecisions.filter((g) => segNodeIds.has(g.node_id));
          const batchTotal = sliceActive.length + sliceCompleted.length;
          const shouldUseBatchHeader = batchTotal >= 3;
          const defaultCollapsed =
            shouldUseBatchHeader && sliceActive.length === 0 && segIdx < lastToolSegIdx;

          return (
            <ToolExecutionTimeline
              key={seg.id}
              hideHeader={!shouldUseBatchHeader}
              defaultCollapsed={defaultCollapsed}
              activeTools={sliceActive}
              completedTools={sliceCompleted}
              guardDecisions={segGuards}
              seenTools={seenTools}
              animPack={animPack}
              resolveToolLabel={resolveToolLabel}
              onNavigateRelation={onNavigateRelation}
            />
          );
        }

        const sub = seg.item;
        const nodeMeta = nodeById.get(sub.nodeId);
        const effectiveStatus = nodeMeta?.status ?? sub.status;
        const effectivePhase = nodeMeta?.phase ?? sub.phase;
        const isNodeRunning =
          isRunActive &&
          (effectiveStatus === "running" ||
            effectiveStatus === "queued" ||
            effectiveStatus === "pending" ||
            effectiveStatus === "ready" ||
            effectiveStatus === "retry_wait");
        const isNodeDone = effectiveStatus === "succeeded" || effectiveStatus === "completed";
        const isNodeWarn =
          effectiveStatus === "waiting_approval" || effectiveStatus === "waiting_clarification";
        const isNodeFail = effectiveStatus === "failed" || effectiveStatus === "cancelled";

        const subTitle = nodeMeta
          ? resolveNodeTitle(nodeMeta, definitions, leadDefinition ?? undefined, seg.index)
          : sub.agentTitle ||
            definitions.find((d) => d.definition_key === sub.agentKey)?.title ||
            sub.agentKey ||
            `子代理 #${seg.index}`;

        const phaseText = resolveNodePhaseText(effectiveStatus, effectivePhase);
        const subActive: Array<[string, ActiveToolItem]> = isNodeRunning
          ? sub.activeTools.map((t) => [
              t.invocationId,
              {
                toolName: t.toolName,
                toolKey: t.toolKey,
                toolTitle: t.toolTitle,
                agentKey: t.agentKey,
                agentTitle: t.agentTitle,
                startedAt: t.startedAt,
                argumentsSummary: t.argumentsSummary,
                argumentsPreview: t.argumentsPreview,
              },
            ])
          : [];
        const subThinkingItems = sub.thinkingItems ?? [];
        const subToolCount = sub.completedTools.length + subActive.length;
        const subProcessCount = subThinkingItems.length + subToolCount;
        const subArtifacts = artifacts.filter((a) => a.node_id === sub.nodeId);
        const artifactText = subArtifacts
          .map((art) => (art.text_content ?? "").trim())
          .filter(Boolean)
          .join("\n\n");
        const subProse = (sub.textBuffer || "").trim() || artifactText || (sub.outputSummary || "").trim();
        const subErrorCode = sub.errorCode || nodeMeta?.error_code || null;
        const subErrorMessage = (sub.errorMessage || "").trim();
        const failedSubTools = sub.completedTools.filter((t) => !t.success);
        const hasLongProse = subProse.length > 420 || subProse.split("\n").length > 8;
        const isProseExpanded = Boolean(expandedSubProse[sub.id]);

        const hasExpandableDetails =
          Boolean(sub.taskSummary) ||
          subProcessCount > 0 ||
          Boolean(subProse) ||
          Boolean(subErrorCode) ||
          Boolean(subErrorMessage) ||
          isNodeFail;
        const defaultOpen = isNodeRunning || isNodeFail;
        const isOpen = expandedSubagents[sub.id] ?? defaultOpen;

        const defaultProcessOpen = isNodeRunning || !subProse;
        const isProcessOpen = expandedSubProcess[sub.id] ?? defaultProcessOpen;

        const durSec =
          sub.endedAtMs && sub.endedAtMs > sub.startedAtMs
            ? (sub.endedAtMs - sub.startedAtMs) / 1000
            : 0;
        const durationText = durSec >= 0.1 ? formatDurationLabel(durSec) : null;

        const inputTok = sub.inputTokens > 0 ? sub.inputTokens : nodeMeta?.input_tokens ?? 0;
        const outputTok = sub.outputTokens > 0 ? sub.outputTokens : nodeMeta?.output_tokens ?? 0;
        const totalTok = inputTok + outputTok;
        const costMicros = sub.costMicros > 0 ? sub.costMicros : nodeMeta?.cost_micros ?? 0;

        const modelKey = sub.modelUsed || nodeMeta?.model_used || nodeMeta?.model_id;
        const nodeModelSpec =
          (modelKey
            ? modelSpecs.find(
                (m) => m.id === modelKey || m.upstreamName === modelKey || m.label === modelKey
              )
            : undefined) ?? selectedModel;
        const effortLabel = nodeMeta?.reasoning_effort
          ? THINK_LABELS[nodeMeta.reasoning_effort as keyof typeof THINK_LABELS] ?? nodeMeta.reasoning_effort
          : "";

        let subMotionKind: MotionIconKind = "spawn";
        if (effectiveStatus === "queued" || effectiveStatus === "pending" || effectiveStatus === "ready") {
          subMotionKind = "queued";
        } else if (isNodeWarn) {
          subMotionKind = "clarify";
        } else if (effectiveStatus === "retry_wait") {
          subMotionKind = "retry";
        } else if (effectiveStatus === "cancelling") {
          subMotionKind = "delete";
        } else if (subActive.length > 0) {
          const headTool = subActive[0][1];
          subMotionKind = resolveToolMotionKind(
            headTool.toolKey ?? headTool.toolName,
            resolveActionFromPreviews(headTool.argumentsPreview)
          );
        } else if (effectivePhase === "think") {
          subMotionKind = "think";
        } else if (effectivePhase === "observe" || Boolean(sub.textBuffer)) {
          subMotionKind = sub.textBuffer ? "nib" : "observe";
        }

        const processParts: string[] = [];
        if (subThinkingItems.length > 0) {
          processParts.push(`${subThinkingItems.length} 轮思考`);
        }
        if (subToolCount > 0) {
          processParts.push(`${subToolCount} 步工具`);
        }

        return (
          <div key={sub.id} className="group/sub py-0.5">
            <button
              type="button"
              onClick={() =>
                hasExpandableDetails &&
                setExpandedSubagents((prev) => ({
                  ...prev,
                  [sub.id]: !(prev[sub.id] ?? defaultOpen),
                }))
              }
              aria-expanded={hasExpandableDetails ? isOpen : undefined}
              className={cn(
                "flex w-full flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-0.5 rounded px-1 py-1 text-left text-xs transition-colors",
                hasExpandableDetails
                  ? "hover:bg-[var(--bg-subtle)]/35 cursor-pointer"
                  : "cursor-default"
              )}
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                {isNodeRunning ? (
                  <AgentMotionIcon kind={subMotionKind} pack={animPack} />
                ) : isNodeDone ? (
                  <CheckCircle2 size={12} className="shrink-0 text-[var(--status-success)]" aria-hidden="true" />
                ) : isNodeWarn ? (
                  <AgentMotionIcon kind="clarify" pack={animPack} />
                ) : isNodeFail ? (
                  <AlertTriangle size={12} className="shrink-0 text-[var(--status-danger)]" aria-hidden="true" />
                ) : (
                  <AgentMotionIcon kind="spawn" pack={animPack} />
                )}

                <AgentAvatarIcon
                  definitionKey={nodeMeta?.definition_key ?? sub.agentKey}
                  role={nodeMeta?.role ?? "subagent"}
                  nodeKey={nodeMeta?.node_key}
                  size={15}
                  animated={isNodeRunning}
                />

                <span className="truncate font-medium text-[var(--text-primary)]">{subTitle}</span>

                <span className="shrink-0 text-[10px] font-medium text-[var(--text-muted)]">
                  子代理
                </span>

                <span
                  className={cn(
                    "truncate text-[11px] tabular-nums",
                    isNodeRunning ? "font-medium ink-shimmer-text" : "text-[var(--text-muted)]"
                  )}
                >
                  · {phaseText}
                  {subToolCount > 0 ? ` · ${subToolCount} 步工具` : ""}
                  {durationText ? ` · ${durationText}` : ""}
                  {totalTok > 0 ? ` · ${formatTokenCount(totalTok)} tok` : ""}
                  {costMicros > 0 ? ` · ${formatCnyFromMicros(costMicros)}` : ""}
                </span>
              </span>

              <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                {nodeModelSpec ? (
                  <span className="inline-flex items-center gap-1">
                    <ModelBrandIcon
                      name={nodeModelSpec.upstreamName || nodeModelSpec.label}
                      provider={nodeModelSpec.provider}
                      size={11}
                    />
                    <span className="max-w-[96px] truncate">{nodeModelSpec.label}</span>
                    {effortLabel ? <span className="opacity-75">· {effortLabel}</span> : null}
                  </span>
                ) : null}
                {onOpenSubagentTab ? (
                  <span
                    role="button"
                    tabIndex={0}
                    title={t("agentWorkbench.openSubagentTab")}
                    aria-label={t("agentWorkbench.openSubagentTab")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSubagentTab(sub.nodeId);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        onOpenSubagentTab(sub.nodeId);
                      }
                    }}
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-subtle)] hover:text-[var(--action-primary)] group-hover/sub:opacity-100 focus-visible:opacity-100 cursor-pointer"
                  >
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                ) : null}
                {hasExpandableDetails ? (
                  <ChevronRight
                    size={12}
                    className={cn(
                      "shrink-0 text-[var(--text-muted)]/75 transition-transform duration-150 group-hover/sub:text-[var(--text-secondary)]",
                      isOpen && "rotate-90"
                    )}
                    aria-hidden="true"
                  />
                ) : null}
              </span>
            </button>

            {isOpen && hasExpandableDetails ? (
              <div
                className={cn(
                  "ml-2.5 mt-1 space-y-2 border-l-2 pl-3.5 pb-1.5",
                  isNodeRunning
                    ? "border-[var(--action-primary)]/40"
                    : isNodeFail
                      ? "border-[var(--status-danger)]/45"
                      : "border-[var(--border-subtle)]/85"
                )}
              >
                {sub.taskSummary ? (
                  <div className="text-[11px] leading-relaxed text-[var(--text-muted)] line-clamp-2">
                    <span className="font-semibold text-[var(--text-secondary)]">委派：</span>
                    {sub.taskSummary}
                  </div>
                ) : null}

                {subProcessCount > 0 ? (
                  <div className="space-y-1">
                    {!isNodeRunning ? (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSubProcess((prev) => ({
                            ...prev,
                            [sub.id]: !(prev[sub.id] ?? defaultProcessOpen),
                          }))
                        }
                        aria-expanded={isProcessOpen}
                        className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)]/40 hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <ChevronRight
                          size={11}
                          className={cn(
                            "shrink-0 transition-transform duration-150",
                            isProcessOpen && "rotate-90"
                          )}
                          aria-hidden="true"
                        />
                        <span>
                          执行过程
                          {processParts.length > 0 ? ` · ${processParts.join(" · ")}` : ""}
                        </span>
                      </button>
                    ) : null}

                    {isProcessOpen ? (
                      <div className="space-y-1 pl-1">
                        {subThinkingItems.map((th) => {
                          const thRunning = th.status === "thinking" && isNodeRunning;
                          const thDur =
                            th.endedAtMs && th.endedAtMs > th.startedAtMs
                              ? (th.endedAtMs - th.startedAtMs) / 1000
                              : 0;
                          const thDurText = thDur >= 0.1 ? formatDurationLabel(thDur) : null;
                          const thOpen = expandedThinking[th.id] ?? thRunning;
                          return (
                            <ThinkingRow
                              key={th.id}
                              id={th.id}
                              summary={th.summary}
                              isThinking={thRunning}
                              durationText={thDurText}
                              expanded={thOpen}
                              onToggle={() =>
                                setExpandedThinking((prev) => ({
                                  ...prev,
                                  [th.id]: !(prev[th.id] ?? thRunning),
                                }))
                              }
                              animPack={animPack}
                            />
                          );
                        })}

                        {subToolCount > 0 ? (
                          <ToolExecutionTimeline
                            hideHeader
                            hideAgentPrefix
                            activeTools={subActive}
                            completedTools={sub.completedTools}
                            guardDecisions={guardDecisions.filter((g) => g.node_id === sub.nodeId)}
                            seenTools={seenTools}
                            animPack={animPack}
                            resolveToolLabel={resolveToolLabel}
                            onNavigateRelation={onNavigateRelation}
                          />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {(nodeMeta?.rsi_rounds || (nodeMeta?.rsi_scores && nodeMeta.rsi_scores.length > 0)) ? (
                  <RsiScoreTimeline
                    rsiRounds={nodeMeta.rsi_rounds}
                    rsiScores={nodeMeta.rsi_scores}
                  />
                ) : null}

                {subProse ? (
                  <div className="space-y-1">
                    <div
                      className={cn(
                        hasLongProse && !isNodeRunning && !isProseExpanded
                          ? "relative max-h-56 overflow-hidden"
                          : ""
                      )}
                    >
                      <div className="space-y-1.5">
                        {splitProseAndSyntheticSteps(subProse).map((chunk, idx) =>
                          chunk.kind === "step" ? (
                            <div
                              key={`sub-step-${idx}`}
                              className="flex flex-wrap items-center gap-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                            >
                              <AgentMotionIcon kind="run" pack={animPack} />
                              <span className="font-medium text-[var(--text-secondary)] tabular-nums">
                                步骤 {chunk.step}
                              </span>
                              {chunk.tools.length > 0 ? (
                                chunk.tools.map((item) => (
                                  <span
                                    key={item.key}
                                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                                  >
                                    <span>{resolveToolLabel(item.key)}</span>
                                    {item.count > 1 ? (
                                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                        ×{item.count}
                                      </span>
                                    ) : null}
                                  </span>
                                ))
                              ) : (
                                <span>调度判定</span>
                              )}
                            </div>
                          ) : (
                            <MarkdownPreview
                              key={`sub-md-${idx}`}
                              content={chunk.text}
                              className="text-xs leading-relaxed text-[var(--text-primary)]/90 [&_p]:mb-1.5 [&_p:last-child]:mb-0 [&_ul]:my-1 [&_ol]:my-1"
                            />
                          )
                        )}
                      </div>
                      {hasLongProse && !isNodeRunning && !isProseExpanded ? (
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--bg-paper)] to-transparent" />
                      ) : null}
                    </div>
                    {hasLongProse && !isNodeRunning ? (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSubProse((prev) => ({
                            ...prev,
                            [sub.id]: !prev[sub.id],
                          }))
                        }
                        className="text-[11px] font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
                      >
                        {isProseExpanded ? "收起报告" : "展开完整报告"}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {isNodeFail || subErrorCode || subErrorMessage ? (
                  <div
                    role="alert"
                    className="border-l-2 border-[var(--status-danger)]/75 pl-2.5 py-0.5 text-[11.5px] leading-relaxed text-[var(--status-danger)] space-y-0.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 font-medium">
                      <span>{effectiveStatus === "cancelled" ? "子代理已取消" : "子代理执行中断"}</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {subErrorMessage ||
                        (failedSubTools.length > 0
                          ? `工具调用异常：${failedSubTools
                              .map((t) => resolveToolLabel(t.tool_key))
                              .join("、")}`
                          : "该子代理在产出最终报告前异常中断，未能输出正文结果。")}
                    </p>
                  </div>
                ) : !subProse && isNodeRunning && subToolCount > 0 && subActive.length === 0 ? (
                  <div className="text-[11px] text-[var(--text-muted)] italic">
                    正在梳理工具结果并生成汇报…
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}

      {unmatchedAnsweredQuestions.map((aq) => (
        <AnsweredQuestionDisclosureRow
          key={`answered-q-${aq.id}`}
          questionId={aq.id}
          answered={aq}
          expanded={Boolean(expandedQuestions[aq.id])}
          onToggle={() =>
            setExpandedQuestions((prev) => ({ ...prev, [aq.id]: !prev[aq.id] }))
          }
          t={t}
        />
      ))}

      {unmatchedGuardDecisions.length > 0 ? (
        <div className="space-y-0.5 pt-0.5">
          {unmatchedGuardDecisions.map((decision, idx) => (
            <div
              key={`${decision.node_id}-${idx}`}
              className="flex items-start gap-2 px-1 py-0.5 text-[11px] text-[var(--text-secondary)]"
            >
              <ShieldCheck size={12} className="mt-0.5 shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <span className="font-medium text-[var(--text-primary)]">
                  {resolveToolLabel(decision.tool_key)}：
                  {formatGuardDecision
                    ? formatGuardDecision(decision.verdict, Math.round((decision.confidence ?? 0) * 100))
                    : `${decision.verdict} (${Math.round((decision.confidence ?? 0) * 100)}%)`}
                </span>
                {decision.reason ? (
                  <span className="ml-1.5 text-[var(--text-muted)]">· {decision.reason}</span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
};

export interface ThinkingRowProps {
  id: string;
  summary: string;
  isThinking: boolean;
  durationText: string | null;
  expanded: boolean;
  onToggle: () => void;
  animPack: AgentMotionPack;
}

export const ThinkingRow: React.FC<ThinkingRowProps> = ({
  summary,
  isThinking,
  durationText,
  expanded,
  onToggle,
  animPack,
}) => {
  const heading = useMemo(() => extractThinkingHeading(summary), [summary]);
  const hasContent = Boolean(summary.trim());

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => hasContent && onToggle()}
        aria-expanded={hasContent ? expanded : undefined}
        className={cn(
          "group/think flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40",
          hasContent ? "hover:bg-[var(--bg-subtle)]/45 cursor-pointer" : "cursor-default"
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {isThinking ? (
            <AgentMotionIcon kind="think" pack={animPack} />
          ) : (
            <CheckCircle2 size={12} className="shrink-0 text-[var(--status-success)]/85" aria-hidden="true" />
          )}
          <span
            className={cn(
              "shrink-0 font-medium",
              isThinking ? "ink-shimmer-text" : "text-[var(--text-secondary)]"
            )}
          >
            {isThinking ? "思考推演中…" : "思考完成"}
          </span>
          {!expanded && heading ? (
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              · {heading}
            </span>
          ) : null}
        </span>

        <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--text-muted)] tabular-nums">
          {durationText ? <span className="font-mono">{durationText}</span> : null}
          {hasContent ? (
            <ChevronRight
              size={12}
              className={cn(
                "shrink-0 text-[var(--text-muted)]/75 transition-transform duration-150 group-hover/think:text-[var(--text-secondary)]",
                expanded && "rotate-90"
              )}
              aria-hidden="true"
            />
          ) : null}
        </span>
      </button>

      {expanded && hasContent ? (
        <div className="ml-2.5 mt-0.5 border-l border-[var(--border-subtle)]/75 pl-3 pb-1">
          <MarkdownPreview
            content={summary}
            className="text-xs leading-relaxed text-[var(--text-secondary)] [&_p]:mb-1.5 [&_p:last-child]:mb-0 [&_h1]:text-xs [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs"
          />
        </div>
      ) : null}
    </div>
  );
};

function resolveQuestionText(
  t: (key: string) => string,
  key: string | undefined,
  fallback: string
): string {
  const trimmed = key?.trim() ?? "";
  if (!trimmed) return fallback;
  const translated = t(trimmed);
  if (translated !== trimmed) return translated;
  if (trimmed.startsWith("agentQuestion.")) return fallback;
  return trimmed;
}

function resolveOptionDisplay(
  t: (key: string) => string,
  options: Array<{ value: string; label_key: string }> | undefined,
  rawValue: string
): string {
  const matched = options?.find((opt) => opt.value === rawValue);
  if (!matched) return rawValue;
  const key = matched.label_key?.trim() ?? "";
  if (!key) return matched.value;
  const translated = t(key);
  if (translated !== key) return translated;
  // When label_key is an unlocalized identifier slug (e.g. "tone_2"), option.value holds the author-facing text.
  if (/^[a-z0-9_.-]+$/i.test(key)) return matched.value;
  return key;
}

function formatAnswerValues(
  t: (key: string) => string,
  options: Array<{ value: string; label_key: string }> | undefined,
  rawAnswer: string | string[] | undefined
): string[] {
  if (Array.isArray(rawAnswer)) {
    return rawAnswer
      .map((item) => String(item).trim())
      .filter(Boolean)
      .map((item) => resolveOptionDisplay(t, options, item));
  }
  if (typeof rawAnswer === "string" && rawAnswer.trim()) {
    return [resolveOptionDisplay(t, options, rawAnswer.trim())];
  }
  return [];
}

interface AnsweredQuestionEntry {
  key: string;
  tabLabel: string;
  prompt: string;
  answers: string[];
}

function buildAnsweredEntries(
  answered: AgentAnsweredQuestion | undefined,
  t: (key: string) => string
): AnsweredQuestionEntry[] {
  if (!answered) return [];
  const schema = answered.response_schema as QuestionResponseSchema | undefined;
  if (schema?.type === "object" && Array.isArray(schema.questions)) {
    const answerMap =
      answered.answer && typeof answered.answer === "object" && !Array.isArray(answered.answer)
        ? (answered.answer as Record<string, string | string[]>)
        : {};
    return schema.questions.map((sub, idx) => {
      const subKey = sub.id?.trim() || `q${idx + 1}`;
      const rawVal = answerMap[subKey];
      return {
        key: subKey,
        tabLabel: sub.tab_label?.trim() || `${idx + 1}`,
        prompt: sub.prompt?.trim() || "",
        answers: formatAnswerValues(t, sub.options, rawVal),
      };
    });
  }
  const scalarAnswer =
    typeof answered.answer === "string" || Array.isArray(answered.answer)
      ? answered.answer
      : undefined;
  const values = formatAnswerValues(t, answered.options, scalarAnswer);
  if (values.length === 0) return [];
  return [
    {
      key: answered.id,
      tabLabel: "",
      prompt: answered.context_summary?.trim() || "",
      answers: values,
    },
  ];
}

const AnsweredQuestionDisclosureRow: React.FC<{
  questionId: string;
  answered?: AgentAnsweredQuestion;
  expanded: boolean;
  onToggle: () => void;
  t: (key: string) => string;
}> = ({ answered, expanded, onToggle, t }) => {
  const title = resolveQuestionText(t, answered?.title_key, "已确认创作方向");
  const entries = useMemo(() => buildAnsweredEntries(answered, t), [answered, t]);
  const hasDetails = entries.length > 0 || Boolean(answered?.context_summary?.trim());
  const previewSummary =
    entries.length > 1
      ? `已确认 ${entries.length} 项偏好`
      : entries[0]?.answers.join("、") || "";

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => hasDetails && onToggle()}
        aria-expanded={hasDetails ? expanded : undefined}
        className={cn(
          "group/aq flex w-full items-center justify-between gap-2 rounded px-1 py-1 text-left text-xs transition-colors",
          hasDetails ? "hover:bg-[var(--bg-subtle)]/35 cursor-pointer" : "cursor-default"
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <CheckCircle2
            size={12}
            className="shrink-0 text-[var(--status-success)]/85"
            aria-hidden="true"
          />
          <span className="shrink-0 font-medium text-[var(--text-secondary)]">
            {title}
          </span>
          <span className="shrink-0 rounded-full border border-[var(--status-success)]/25 bg-[var(--status-success)]/10 px-1.5 py-0 text-[10px] font-medium text-[var(--status-success)]">
            已回答
          </span>
          {!expanded && previewSummary ? (
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              · {previewSummary}
            </span>
          ) : null}
        </span>

        {hasDetails ? (
          <ChevronRight
            size={12}
            className={cn(
              "shrink-0 text-[var(--text-muted)]/75 transition-transform duration-150 group-hover/aq:text-[var(--text-secondary)]",
              expanded && "rotate-90"
            )}
            aria-hidden="true"
          />
        ) : null}
      </button>

      {expanded && hasDetails ? (
        <div className="ml-2.5 mt-0.5 border-l border-[var(--border-subtle)]/75 pl-3 pb-1.5 space-y-2">
          {answered?.context_summary?.trim() && entries.length > 1 ? (
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              {answered.context_summary.trim()}
            </p>
          ) : null}
          {entries.length > 0 ? (
            <div className="space-y-1.5">
              {entries.map((entry, idx) => (
                <div
                  key={entry.key}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-2.5 py-1.5 space-y-1"
                >
                  <div className="flex flex-wrap items-baseline gap-1.5 text-[11px]">
                    {entry.tabLabel ? (
                      <span className="inline-flex shrink-0 items-center rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] tabular-nums">
                        {entries.length > 1 ? `${idx + 1}. ` : ""}
                        {entry.tabLabel}
                      </span>
                    ) : null}
                    {entry.prompt ? (
                      <span className="text-[var(--text-secondary)] leading-snug">
                        {entry.prompt}
                      </span>
                    ) : null}
                  </div>
                  {entry.answers.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {entry.answers.map((ans, aIdx) => (
                        <span
                          key={`${entry.key}-${aIdx}`}
                          className="inline-flex items-center rounded border border-[var(--status-success)]/20 bg-[var(--status-success)]/[0.07] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)]"
                        >
                          {ans}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
