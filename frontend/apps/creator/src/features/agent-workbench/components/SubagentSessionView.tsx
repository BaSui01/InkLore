import React, { useState } from "react";
import { AlertTriangle, ArrowLeft, AtSign, CheckCircle2 } from "lucide-react";
import type { ArtifactView, CatalogDefinition, ToolGuardDecidedPayload } from "@inklore/contracts";
import type { RunTimelineSubagentItem } from "@inklore/transport";
import { AgentAvatarIcon, Button, ModelBrandIcon, cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { MarkdownPreview } from "../../../components/editor/MarkdownPreview";
import { formatCnyFromMicros } from "../../../api/llm";
import type { AgentMotionPack, ModelCapabilitySpec } from "../types";
import { formatTokenCount, THINK_LABELS } from "../utils/modelSpecs";
import { AgentMotionIcon } from "./AgentMotionIcons";
import { RsiScoreTimeline } from "./RsiScoreTimeline";
import {
  splitProseAndSyntheticSteps,
  ThinkingRow,
  type ChronologicalNodeMeta,
} from "./RunChronologicalStream";
import { formatDurationLabel } from "./RunTelemetryStrip";
import {
  resolveActionFromPreviews,
  resolveToolMotionKind,
  ToolExecutionTimeline,
  type ActiveToolItem,
} from "./ToolExecutionTimeline";

export interface SubagentSessionViewProps {
  subagent: RunTimelineSubagentItem;
  nodeMeta?: ChronologicalNodeMeta;
  guardDecisions?: ToolGuardDecidedPayload[];
  definitions: CatalogDefinition[];
  modelSpecs: ModelCapabilitySpec[];
  selectedModel?: ModelCapabilitySpec | null;
  artifacts?: ArtifactView[];
  seenTools?: Map<string, { key?: string; title?: string }>;
  animPack: AgentMotionPack;
  isRunActive: boolean;
  resolveToolLabel: (toolKey?: string | null, toolTitle?: string | null) => string;
  resolveNodeTitle: (
    node: ChronologicalNodeMeta,
    definitions: CatalogDefinition[],
    fallbackDef: CatalogDefinition | undefined,
    index: number
  ) => string;
  resolveNodePhaseText: (status: string, phase?: string) => string;
  onNavigateRelation?: (relationId?: string) => void;
  onBackToLead: () => void;
  onFollowUp?: (agentKey: string) => void;
}

export const SubagentSessionView: React.FC<SubagentSessionViewProps> = ({
  subagent,
  nodeMeta,
  guardDecisions = [],
  definitions,
  modelSpecs,
  selectedModel,
  artifacts = [],
  seenTools,
  animPack,
  isRunActive,
  resolveToolLabel,
  resolveNodeTitle,
  resolveNodePhaseText,
  onNavigateRelation,
  onBackToLead,
  onFollowUp,
}) => {
  const { t } = useTranslation();
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});

  const effectiveStatus = nodeMeta?.status ?? subagent.status;
  const effectivePhase = nodeMeta?.phase ?? subagent.phase;
  const isNodeRunning =
    isRunActive &&
    (effectiveStatus === "running" ||
      effectiveStatus === "queued" ||
      effectiveStatus === "pending" ||
      effectiveStatus === "ready" ||
      effectiveStatus === "retry_wait");
  const isNodeDone = effectiveStatus === "succeeded" || effectiveStatus === "completed";
  const isNodeFail = effectiveStatus === "failed" || effectiveStatus === "cancelled";

  const title = nodeMeta
    ? resolveNodeTitle(nodeMeta, definitions, undefined, 0)
    : subagent.agentTitle ||
      definitions.find((d) => d.definition_key === subagent.agentKey)?.title ||
      subagent.agentKey ||
      "专职子代理";

  const phaseText = resolveNodePhaseText(effectiveStatus, effectivePhase);
  const subActive: Array<[string, ActiveToolItem]> = isNodeRunning
    ? subagent.activeTools.map((tool) => [
        tool.invocationId,
        {
          toolName: tool.toolName,
          toolKey: tool.toolKey,
          toolTitle: tool.toolTitle,
          agentKey: tool.agentKey,
          agentTitle: tool.agentTitle,
          startedAt: tool.startedAt,
          argumentsSummary: tool.argumentsSummary,
          argumentsPreview: tool.argumentsPreview,
        },
      ])
    : [];

  const subArtifacts = artifacts.filter((a) => a.node_id === subagent.nodeId);
  const artifactText = subArtifacts
    .map((art) => (art.text_content ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
  const subProse = (subagent.textBuffer || "").trim() || artifactText || (subagent.outputSummary || "").trim();

  const modelKey = subagent.modelUsed || nodeMeta?.model_used || nodeMeta?.model_id;
  const modelSpec =
    (modelKey
      ? modelSpecs.find(
          (m) => m.id === modelKey || m.upstreamName === modelKey || m.label === modelKey
        )
      : undefined) ?? selectedModel;
  const effortLabel = nodeMeta?.reasoning_effort
    ? THINK_LABELS[nodeMeta.reasoning_effort as keyof typeof THINK_LABELS] ?? nodeMeta.reasoning_effort
    : "";

  const durSec =
    subagent.endedAtMs && subagent.endedAtMs > subagent.startedAtMs
      ? (subagent.endedAtMs - subagent.startedAtMs) / 1000
      : 0;
  const durationText = durSec >= 0.1 ? formatDurationLabel(durSec) : null;
  const inputTok = subagent.inputTokens > 0 ? subagent.inputTokens : nodeMeta?.input_tokens ?? 0;
  const outputTok = subagent.outputTokens > 0 ? subagent.outputTokens : nodeMeta?.output_tokens ?? 0;
  const totalTok = inputTok + outputTok;
  const costMicros = subagent.costMicros > 0 ? subagent.costMicros : nodeMeta?.cost_micros ?? 0;
  const followUpKey = subagent.agentKey ?? nodeMeta?.definition_key;

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/75 pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <AgentAvatarIcon
            definitionKey={nodeMeta?.definition_key ?? subagent.agentKey}
            role={nodeMeta?.role ?? "subagent"}
            nodeKey={nodeMeta?.node_key}
            size={26}
            animated={isNodeRunning}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate text-xs font-bold text-[var(--text-primary)]">{title}</h3>
              {modelSpec ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                  <ModelBrandIcon
                    name={modelSpec.upstreamName || modelSpec.label}
                    provider={modelSpec.provider}
                    size={11}
                  />
                  <span>{modelSpec.label}</span>
                  {effortLabel ? <span className="text-[var(--text-muted)]">· {effortLabel}</span> : null}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular-nums">
              {isNodeRunning ? (
                <AgentMotionIcon
                  kind={
                    subActive.length > 0
                      ? resolveToolMotionKind(
                          subActive[0][1].toolKey ?? subActive[0][1].toolName,
                          resolveActionFromPreviews(subActive[0][1].argumentsPreview)
                        )
                      : "run"
                  }
                  pack={animPack}
                />
              ) : isNodeDone ? (
                <CheckCircle2 className="h-3 w-3 text-[var(--status-success)]" aria-hidden="true" />
              ) : isNodeFail ? (
                <AlertTriangle className="h-3 w-3 text-[var(--status-danger)]" aria-hidden="true" />
              ) : null}
              <span className={cn(isNodeRunning && "font-medium ink-shimmer-text")}>{phaseText}</span>
              {durationText ? <span>· {durationText}</span> : null}
              {totalTok > 0 ? <span>· {formatTokenCount(totalTok)} tok</span> : null}
              {costMicros > 0 ? <span>· {formatCnyFromMicros(costMicros)}</span> : null}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {followUpKey && onFollowUp ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<AtSign className="h-3 w-3" />}
              onClick={() => onFollowUp(followUpKey)}
            >
              {t("agentWorkbench.followUpSubagent")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={<ArrowLeft className="h-3 w-3" />}
            onClick={onBackToLead}
          >
            {t("agentWorkbench.backToLead")}
          </Button>
        </div>
      </div>

      {subagent.taskSummary ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-2 text-xs leading-relaxed text-[var(--text-secondary)]">
          <div className="mb-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
            {t("agentWorkbench.subagentTaskBrief")}
          </div>
          <div>{subagent.taskSummary}</div>
        </div>
      ) : null}

      {(nodeMeta?.rsi_rounds || (nodeMeta?.rsi_scores && nodeMeta.rsi_scores.length > 0)) ? (
        <RsiScoreTimeline rsiRounds={nodeMeta.rsi_rounds} rsiScores={nodeMeta.rsi_scores} />
      ) : null}

      {subagent.thinkingItems.length > 0 ? (
        <div className="space-y-1">
          {subagent.thinkingItems.map((th) => {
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
        </div>
      ) : null}

      {subActive.length > 0 || subagent.completedTools.length > 0 ? (
        <ToolExecutionTimeline
          hideHeader
          hideAgentPrefix
          activeTools={subActive}
          completedTools={subagent.completedTools}
          guardDecisions={guardDecisions}
          seenTools={seenTools}
          animPack={animPack}
          resolveToolLabel={resolveToolLabel}
          onNavigateRelation={onNavigateRelation}
        />
      ) : null}

      {subProse ? (
        <div className="space-y-1.5 pt-1">
          <div className="text-[11px] font-semibold text-[var(--text-muted)]">
            {t("agentWorkbench.subagentOutputTitle")}
          </div>
          {splitProseAndSyntheticSteps(subProse).map((chunk, idx) =>
            chunk.kind === "step" ? (
              <div key={idx} className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                <AgentMotionIcon kind="run" pack={animPack} />
                <span>步骤 {chunk.step}</span>
              </div>
            ) : (
              <MarkdownPreview
                key={idx}
                content={chunk.text}
                className="text-[13px] leading-relaxed text-[var(--text-primary)] [&_p]:mb-2 [&_p:last-child]:mb-0"
              />
            )
          )}
        </div>
      ) : isNodeRunning ? (
        <p className="text-xs text-[var(--text-muted)] italic">{t("agentWorkbench.subagentRunningEmpty")}</p>
      ) : null}

      {isNodeFail || subagent.errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]"
        >
          {subagent.errorMessage || "该专员子任务未能正常完成。"}
        </div>
      ) : null}
    </div>
  );
};
