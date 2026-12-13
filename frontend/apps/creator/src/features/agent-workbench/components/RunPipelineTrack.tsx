import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, GitBranch } from "lucide-react";
import type { CatalogDefinition, CatalogWorkflow, CatalogWorkflowNode } from "@inklore/contracts";
import { AgentAvatarIcon, ModelBrandIcon, cn } from "@inklore/ui";
import { DagTopologyView, type DagTopologyNodeInput } from "@inklore/run-ui";
import { useTranslation } from "@inklore/i18n";
import type { AgentMotionPack, ModelCapabilitySpec } from "../types";
import type { AgentModelOverridePref } from "../store/useWorkbenchPrefs";
import { AgentMotionIcon } from "./AgentMotionIcons";
import { normalizeRsiRounds } from "./RsiScoreTimeline";
import {
  resolveNodePhaseText,
  resolveNodeTitle,
  type WorkbenchNodeItem,
} from "./agentWorkbenchHelpers";

export interface RunPipelineTrackProps {
  workflow?: CatalogWorkflow | null;
  nodes: WorkbenchNodeItem[];
  definitions: CatalogDefinition[];
  leadDefinition?: CatalogDefinition | null;
  modelSpecs: ModelCapabilitySpec[];
  defaultModel?: ModelCapabilitySpec | null;
  agentModelPrefs?: Record<string, AgentModelOverridePref>;
  animPack: AgentMotionPack;
  activeTabId?: string;
  isBlueprint?: boolean;
  compactHeader?: boolean;
  onSelectNodeTab?: (nodeId: string) => void;
}

function matchModelSpec(
  modelSpecs: ModelCapabilitySpec[],
  key?: string | null
): ModelCapabilitySpec | null {
  if (!key) return null;
  return (
    modelSpecs.find((m) => m.id === key || m.upstreamName === key || m.label === key) ?? null
  );
}

function renderStatusGlyph(
  status: string,
  animPack: AgentMotionPack
): React.ReactNode {
  const isRunning =
    status === "running" || status === "retry_wait" || status === "queued";
  const isDone = status === "succeeded" || status === "completed";
  const isFail = status === "failed" || status === "cancelled";
  const isWarn =
    status === "waiting_approval" || status === "waiting_clarification";

  if (isRunning) {
    return (
      <AgentMotionIcon
        kind={status === "retry_wait" ? "retry" : "run"}
        pack={animPack}
      />
    );
  }
  if (isDone) {
    return (
      <CheckCircle2
        className="h-3 w-3 text-[var(--status-success)]"
        aria-hidden="true"
      />
    );
  }
  if (isFail) {
    return (
      <AlertTriangle
        className="h-3 w-3 text-[var(--status-danger)]"
        aria-hidden="true"
      />
    );
  }
  if (isWarn) {
    return <AgentMotionIcon kind="clarify" pack={animPack} />;
  }
  return <Clock className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />;
}

export const RunPipelineTrack: React.FC<RunPipelineTrackProps> = ({
  workflow,
  nodes,
  definitions,
  leadDefinition,
  modelSpecs,
  defaultModel = null,
  agentModelPrefs,
  animPack,
  activeTabId = "lead",
  isBlueprint = false,
  compactHeader = false,
  onSelectNodeTab,
}) => {
  const { t } = useTranslation();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const compactContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        compactContainerRef.current &&
        event.target instanceof Node &&
        !compactContainerRef.current.contains(event.target)
      ) {
        setPopoverOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPopoverOpen(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [popoverOpen]);

  const { topologyNodes, clickableMap } = useMemo<{
    topologyNodes: DagTopologyNodeInput[];
    clickableMap: Map<string, string>;
  }>(() => {
    const clickTargets = new Map<string, string>();

    if (isBlueprint && workflow?.nodes && workflow.nodes.length > 0) {
      const items: DagTopologyNodeInput[] = workflow.nodes.map((n, idx) => {
        const matchedDef =
          (n.definition_id
            ? definitions.find((d) => d.id === n.definition_id)
            : undefined) ??
          (n.definition_key
            ? definitions.find((d) => d.definition_key === n.definition_key)
            : undefined);
        const prefModelId = matchedDef
          ? agentModelPrefs?.[matchedDef.id]?.modelId
          : undefined;
        const modelSpec = matchModelSpec(modelSpecs, prefModelId) ?? defaultModel;
        const title =
          n.definition_title ||
          matchedDef?.title ||
          resolveNodeTitle(
            {
              id: n.node_key,
              node_key: n.node_key,
              role: n.role,
              definition_key: n.definition_key,
              status: "pending",
            },
            definitions,
            matchedDef,
            idx
          );

        return {
          id: n.node_key,
          key: n.node_key,
          title,
          dependsOn: n.depends_on,
          status: "pending",
          disabled: true,
          tooltip: title,
          leadingIcon: (
            <AgentAvatarIcon
              definitionKey={n.definition_key ?? matchedDef?.definition_key}
              role={n.role}
              nodeKey={n.node_key}
              size={15}
              animated={false}
            />
          ),
          statusIcon: renderStatusGlyph("pending", animPack),
          footerLeft: modelSpec ? (
            <span className="inline-flex min-w-0 items-center gap-1">
              <ModelBrandIcon
                name={modelSpec.upstreamName || modelSpec.label}
                provider={modelSpec.provider}
                size={10}
              />
              <span className="truncate">{modelSpec.label}</span>
            </span>
          ) : (
            <span>{n.role}</span>
          ),
        };
      });
      return { topologyNodes: items, clickableMap: clickTargets };
    }

    if (nodes.length === 0) {
      return { topologyNodes: [], clickableMap: clickTargets };
    }

    const wfByKey = new Map<string, CatalogWorkflowNode>();
    for (const wn of workflow?.nodes ?? []) wfByKey.set(wn.node_key, wn);
    const keyToId = new Map<string, string>();
    const nodeById = new Map<string, WorkbenchNodeItem>();
    for (const n of nodes) {
      nodeById.set(n.id, n);
      if (n.node_key) keyToId.set(n.node_key, n.id);
    }
    const lead =
      nodes.find((x) => x.node_key === "root") ??
      nodes.find((x) => !x.parent_node_id && !x.node_key?.startsWith("sub_")) ??
      nodes[0];

    const items: DagTopologyNodeInput[] = nodes.map((n, idx) => {
      const isLead = Boolean(lead && n.id === lead.id);
      const tabTarget = isLead ? "lead" : n.id;
      clickTargets.set(n.id, tabTarget);

      const matchedDef = n.definition_key
        ? definitions.find((d) => d.definition_key === n.definition_key)
        : undefined;
      const prefModelId = matchedDef
        ? agentModelPrefs?.[matchedDef.id]?.modelId
        : undefined;
      const modelSpec =
        matchModelSpec(modelSpecs, n.model_used) ??
        matchModelSpec(modelSpecs, n.model_id) ??
        matchModelSpec(modelSpecs, prefModelId) ??
        defaultModel;

      const wfSpec = n.node_key ? wfByKey.get(n.node_key) : undefined;
      const dependsOn: string[] = [];
      if (wfSpec && wfSpec.depends_on.length > 0) {
        for (const depKey of wfSpec.depends_on) {
          const depId = keyToId.get(depKey);
          if (depId) dependsOn.push(depId);
        }
      } else if (n.parent_node_id && nodeById.has(n.parent_node_id)) {
        dependsOn.push(n.parent_node_id);
      } else if (!isLead && lead) {
        dependsOn.push(lead.id);
      }

      const rsiList = normalizeRsiRounds(n.rsi_scores, n.rsi_rounds);
      const latestRsi = rsiList.length > 0 ? rsiList[rsiList.length - 1] : null;
      const title = resolveNodeTitle(
        n,
        definitions,
        isLead ? leadDefinition ?? undefined : undefined,
        idx
      );
      const isRunning =
        n.status === "running" || n.status === "retry_wait" || n.status === "queued";

      return {
        id: n.id,
        key: n.node_key ?? n.id,
        title,
        dependsOn,
        status: n.status,
        selected: activeTabId === tabTarget,
        disabled: !onSelectNodeTab,
        tooltip: `${title} · ${resolveNodePhaseText(n.status, n.phase)}`,
        leadingIcon: (
          <AgentAvatarIcon
            definitionKey={n.definition_key ?? (isLead ? leadDefinition?.definition_key : undefined)}
            role={n.role}
            nodeKey={n.node_key}
            size={15}
            animated={isRunning}
          />
        ),
        statusIcon: renderStatusGlyph(n.status, animPack),
        footerLeft: modelSpec ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            <ModelBrandIcon
              name={modelSpec.upstreamName || modelSpec.label}
              provider={modelSpec.provider}
              size={10}
            />
            <span className="truncate">{modelSpec.label}</span>
          </span>
        ) : (
          <span>{resolveNodePhaseText(n.status, n.phase)}</span>
        ),
        footerRight: latestRsi ? (
          <span
            className={cn(
              "rounded px-1 py-px font-mono text-[10px] font-semibold tabular-nums",
              latestRsi.passed
                ? "bg-[var(--status-success-bg)] text-[var(--status-success)]"
                : "bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
            )}
          >
            {latestRsi.score}分
          </span>
        ) : undefined,
      };
    });

    return { topologyNodes: items, clickableMap: clickTargets };
  }, [
    isBlueprint,
    workflow,
    nodes,
    definitions,
    leadDefinition,
    modelSpecs,
    defaultModel,
    agentModelPrefs,
    animPack,
    activeTabId,
    onSelectNodeTab,
  ]);

  if (topologyNodes.length === 0) return null;

  const title = isBlueprint
    ? `${t("agentWorkbench.pipelineBlueprint")}${workflow?.title ? ` · ${workflow.title}` : ""}`
    : `${t("agentWorkbench.pipelineLiveTitle")}${workflow?.title ? ` · ${workflow.title}` : ""}`;

  if (compactHeader) {
    return (
      <div ref={compactContainerRef} className="relative flex shrink-0 items-center">
        <button
          type="button"
          aria-expanded={popoverOpen}
          aria-label={title}
          title={title}
          onClick={() => setPopoverOpen((v) => !v)}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 font-mono text-[11px] font-medium tabular-nums transition-colors cursor-pointer",
            popoverOpen
              ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          )}
        >
          <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{topologyNodes.length}</span>
          <ChevronDown
            className={cn("h-3 w-3 transition-transform duration-150", popoverOpen && "rotate-180")}
            aria-hidden="true"
          />
        </button>

        {popoverOpen ? (
          <div
            role="region"
            aria-label={t("agentWorkbench.pipelineLiveTitle")}
            className="absolute right-0 top-full z-50 mt-2 w-fit min-w-[340px] max-w-[min(92vw,680px)] rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/98 p-1 shadow-2xl backdrop-blur-xl"
          >
            <DagTopologyView
              title={title}
              subtitle={`${topologyNodes.length}`}
              nodes={topologyNodes}
              stageLabel={(stageNum) => t("agentWorkbench.pipelineStage", stageNum)}
              onNodeClick={
                onSelectNodeTab && !isBlueprint
                  ? (nodeId) => {
                      const target = clickableMap.get(nodeId);
                      if (target) {
                        onSelectNodeTab(target);
                        setPopoverOpen(false);
                      }
                    }
                  : undefined
              }
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <DagTopologyView
      title={title}
      subtitle={`${topologyNodes.length}`}
      nodes={topologyNodes}
      stageLabel={(stageNum) => t("agentWorkbench.pipelineStage", stageNum)}
      onNodeClick={
        onSelectNodeTab && !isBlueprint
          ? (nodeId) => {
              const target = clickableMap.get(nodeId);
              if (target) onSelectNodeTab(target);
            }
          : undefined
      }
    />
  );
};
