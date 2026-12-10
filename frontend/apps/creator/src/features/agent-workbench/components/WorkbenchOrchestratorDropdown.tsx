import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Crown,
  GitBranch,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { CatalogDefinition, CatalogWorkflow } from "@inklore/contracts";
import { useI18n } from "@inklore/i18n";
import { ModelBrandIcon } from "@inklore/ui";
import {
  renderAgentIcon,
  useDropdownController,
} from "../../../components/home/HomeComposerDropdowns";
import type { AgentModelOverridePref } from "../store/useWorkbenchPrefs";
import type { ModelCapabilitySpec } from "../types";
import {
  isDefinitionCompatibleWithScene,
  isOrchestratorDefinition,
  isWorkflowCompatibleWithScene,
  resolveDefaultOrchestrator,
  resolveDefaultWorkflow,
  sortCatalogDefinitions,
  sortCatalogWorkflows,
  type OrchestrationScene,
  type OrchestrationSelectionMode,
} from "../utils/orchestrationCatalog";

export interface WorkbenchOrchestratorDropdownProps {
  definitions: CatalogDefinition[];
  workflows: CatalogWorkflow[];
  mode: OrchestrationSelectionMode;
  definitionId: string;
  workflowId: string;
  models: ModelCapabilitySpec[];
  agentModelPrefs?: Record<string, AgentModelOverridePref>;
  hasChapterResource: boolean;
  preferredPlacement?: "up" | "down";
  disabled?: boolean;
  onSelectAutoMode: () => void;
  onSelectDefinition: (id: string) => void;
  onSelectWorkflow: (id: string) => void;
}

export const WorkbenchOrchestratorDropdown: React.FC<WorkbenchOrchestratorDropdownProps> = ({
  definitions,
  workflows,
  mode,
  definitionId,
  workflowId,
  models,
  agentModelPrefs,
  hasChapterResource,
  preferredPlacement = "up",
  disabled = false,
  onSelectAutoMode,
  onSelectDefinition,
  onSelectWorkflow,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [browseTab, setBrowseTab] = useState<"agent" | "workflow">(
    mode === "workflow" ? "workflow" : "agent"
  );
  const popoverId = useId();
  const selectedOptionRef = useRef<HTMLButtonElement | null>(null);
  const scene: OrchestrationScene = hasChapterResource ? "chapter" : "workspace";

  const { containerRef, triggerRef, popoverRef, popoverStyle, placement } =
    useDropdownController(open, setOpen, 404, 460, preferredPlacement, 560);

  useEffect(() => {
    if (!open) return;
    setBrowseTab(mode === "workflow" && workflows.length > 0 ? "workflow" : "agent");
    const raf = window.requestAnimationFrame(() => {
      selectedOptionRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, mode, workflows.length]);

  const resolveKindLabel = (kind: string): string => {
    const i18nKey = `home.hub.taskKind.${kind}`;
    const translated = t(i18nKey);
    return translated === i18nKey ? kind : translated;
  };

  const autoOrchestrator = useMemo(
    () => resolveDefaultOrchestrator(definitions, scene),
    [definitions, scene]
  );

  const autoWorkflow = useMemo(
    () => resolveDefaultWorkflow(workflows, autoOrchestrator, scene),
    [workflows, autoOrchestrator, scene]
  );

  const activeDef = useMemo(
    () => definitions.find((d) => d.id === definitionId) ?? autoOrchestrator ?? null,
    [definitions, definitionId, autoOrchestrator]
  );

  const activeWorkflow = useMemo(
    () => (workflowId ? workflows.find((w) => w.id === workflowId) ?? null : null),
    [workflows, workflowId]
  );

  const sortedDefinitions = useMemo(
    () => sortCatalogDefinitions(definitions, scene),
    [definitions, scene]
  );

  const sortedWorkflows = useMemo(
    () => sortCatalogWorkflows(workflows, scene),
    [workflows, scene]
  );

  const modelMap = useMemo(() => {
    const map = new Map<string, ModelCapabilitySpec>();
    for (const m of models) {
      map.set(m.id, m);
    }
    return map;
  }, [models]);

  const triggerTitle =
    mode === "auto"
      ? t("agentWorkbench.orchestrationAutoMode")
      : mode === "workflow" && activeWorkflow
        ? activeWorkflow.title
        : activeDef
          ? activeDef.title
          : t("agentWorkbench.orchestrationAutoMode");

  const triggerSub =
    mode === "auto"
      ? autoWorkflow?.title ?? autoOrchestrator?.title ?? t("agentWorkbench.orchestrationAutoSub")
      : mode === "workflow" && activeWorkflow
        ? activeWorkflow.node_count
          ? t("agentWorkbench.workflowNodeCount", String(activeWorkflow.node_count))
          : undefined
        : undefined;

  const activeCustomModelId =
    mode === "manual" && activeDef ? agentModelPrefs?.[activeDef.id]?.modelId : undefined;
  const activeCustomModel = activeCustomModelId ? modelMap.get(activeCustomModelId) : undefined;

  const popoverNode =
    open && popoverStyle ? (
      <div
        ref={popoverRef}
        id={popoverId}
        role="dialog"
        aria-label={t("agentWorkbench.definition")}
        data-placement={placement}
        style={popoverStyle}
        className="home-composer-popover"
      >
        <div className="home-composer-popover-head">
          <span>{t("agentWorkbench.definition")}</span>
          <span className="home-composer-popover-count">
            {browseTab === "workflow" ? workflows.length : definitions.length}
          </span>
        </div>

        {/* Auto Orchestration Mode Card (always anchored at top) */}
        <div className="home-composer-popover-auto-wrap">
          <button
            type="button"
            className={`home-composer-popover-option${mode === "auto" ? " is-selected" : ""}`}
            onClick={() => {
              onSelectAutoMode();
              setOpen(false);
            }}
          >
            <span className={`home-composer-option-tile${mode === "auto" ? " is-selected" : ""}`}>
              <Sparkles size={15} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                    {t("agentWorkbench.orchestrationAutoMode")}
                  </span>
                  <span className="home-approval-tag is-emerald">
                    {t("home.hub.agentAutoBadge")}
                  </span>
                </span>
                {mode === "auto" ? (
                  <Check size={14} className="shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
                ) : null}
              </span>
              {autoOrchestrator ? (
                <span className="mt-1 flex flex-wrap items-center gap-1">
                  <span className="home-composer-option-tag inline-flex items-center gap-1">
                    <Crown size={10} aria-hidden="true" />
                    <span>{autoOrchestrator.title}</span>
                  </span>
                  {autoOrchestrator.can_delegate ? (
                    <span className="home-composer-option-tag inline-flex items-center gap-1">
                      <Wrench size={10} aria-hidden="true" />
                      <span>{t("agentWorkbench.orchestrationToolsBadge")}</span>
                    </span>
                  ) : null}
                  {autoWorkflow ? (
                    <span className="home-composer-option-tag inline-flex items-center gap-1">
                      <GitBranch size={10} aria-hidden="true" />
                      <span>{autoWorkflow.title}</span>
                    </span>
                  ) : null}
                </span>
              ) : null}
            </span>
          </button>
        </div>

        {/* Mode Tabs: Single Agent vs Workflow */}
        {workflows.length > 0 ? (
          <div className="home-composer-popover-tabs" role="tablist" aria-label={t("agentWorkbench.definition")}>
            <button
              type="button"
              role="tab"
              aria-selected={browseTab === "agent"}
              className={`home-composer-popover-tab${browseTab === "agent" ? " is-active" : ""}`}
              onClick={() => setBrowseTab("agent")}
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>{t("agentWorkbench.orchestrationManualTab")}</span>
              <span className="home-composer-popover-count">{definitions.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={browseTab === "workflow"}
              className={`home-composer-popover-tab${browseTab === "workflow" ? " is-active" : ""}`}
              onClick={() => setBrowseTab("workflow")}
            >
              <GitBranch size={12} aria-hidden="true" />
              <span>{t("agentWorkbench.orchestrationWorkflowTab")}</span>
              <span className="home-composer-popover-count">{workflows.length}</span>
            </button>
          </div>
        ) : null}

        {/* Scrollable List */}
        <div className="home-composer-popover-list">
          {browseTab === "workflow" && workflows.length > 0 ? (
            sortedWorkflows.map((wf) => {
              const selected = mode === "workflow" && wf.id === workflowId;
              const compatible = isWorkflowCompatibleWithScene(wf, scene);
              const chainPreview = (wf.nodes || [])
                .map((node) => node.definition_title || node.node_key)
                .filter(Boolean)
                .join(" → ");
              const sceneKey =
                wf.scene === "workspace" || wf.scene === "chapter" ? wf.scene : "general";

              return (
                <button
                  key={wf.id}
                  ref={selected ? selectedOptionRef : undefined}
                  type="button"
                  disabled={!compatible}
                  className={`home-composer-popover-option${selected ? " is-selected" : ""}${
                    !compatible ? " opacity-45 cursor-not-allowed" : ""
                  }`}
                  onClick={() => {
                    onSelectWorkflow(wf.id);
                    setOpen(false);
                  }}
                >
                  <span className={`home-composer-option-tile${selected ? " is-selected" : ""}`}>
                    <GitBranch size={15} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {wf.title}
                        </span>
                        {wf.is_default ? (
                          <span className="home-approval-tag is-emerald">
                            {t("agentWorkbench.workflowDefaultBadge")}
                          </span>
                        ) : null}
                      </span>
                      {selected ? (
                        <Check size={14} className="shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
                      ) : null}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-1">
                      {wf.node_count ? (
                        <span className="home-composer-option-tag">
                          {t("agentWorkbench.workflowNodeCount", String(wf.node_count))}
                        </span>
                      ) : null}
                      <span className="home-composer-option-tag">
                        {t(`agentWorkbench.workflowScene.${sceneKey}`)}
                      </span>
                      {!compatible ? (
                        <span className="home-composer-option-tag">
                          {t("home.hub.agentChapterOnly")}
                        </span>
                      ) : null}
                    </span>
                    {chainPreview ? (
                      <span className="mt-1 block truncate text-[10.5px] text-[var(--text-muted)]">
                        {chainPreview}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })
          ) : (
            sortedDefinitions.map((item) => {
              const selected = mode === "manual" && item.id === definitionId;
              const override = agentModelPrefs?.[item.id];
              const customModel = override?.modelId ? modelMap.get(override.modelId) : undefined;
              const compatible = isDefinitionCompatibleWithScene(item, scene);
              const orchestrator = isOrchestratorDefinition(item);

              return (
                <button
                  key={item.id}
                  ref={selected ? selectedOptionRef : undefined}
                  type="button"
                  disabled={!compatible}
                  className={`home-composer-popover-option${selected ? " is-selected" : ""}${
                    !compatible ? " opacity-45 cursor-not-allowed" : ""
                  }`}
                  onClick={() => {
                    onSelectDefinition(item.id);
                    setOpen(false);
                  }}
                >
                  <span className={`home-composer-option-tile${selected ? " is-selected" : ""}`}>
                    {renderAgentIcon(item, 22)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {item.title}
                        </span>
                        {item.is_default_orchestrator ? (
                          <span className="home-approval-tag is-emerald inline-flex items-center gap-0.5">
                            <Crown size={9} aria-hidden="true" />
                            <span>{t("agentWorkbench.defaultOrchestratorBadge")}</span>
                          </span>
                        ) : orchestrator ? (
                          <span className="home-approval-tag">
                            {t("agentWorkbench.orchestratorBadge")}
                          </span>
                        ) : null}
                      </span>
                      {selected ? (
                        <Check size={14} className="shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
                      ) : null}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-1">
                      {item.task_kinds.slice(0, 3).map((kind) => (
                        <span key={kind} className="home-composer-option-tag">
                          {resolveKindLabel(kind)}
                        </span>
                      ))}
                      {item.can_delegate ? (
                        <span className="home-composer-option-tag">
                          {t("agentWorkbench.canDelegateBadge")}
                        </span>
                      ) : null}
                      {!compatible ? (
                        <span className="home-composer-option-tag">
                          {t("home.hub.agentChapterOnly")}
                        </span>
                      ) : null}
                      {customModel ? (
                        <span className="home-composer-option-model">
                          <ModelBrandIcon
                            name={customModel.upstreamName || customModel.label}
                            provider={customModel.provider}
                            size={11}
                          />
                          <span className="max-w-[110px] truncate">{customModel.label}</span>
                        </span>
                      ) : null}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    ) : null;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || (definitions.length === 0 && workflows.length === 0)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={t("agentWorkbench.definition")}
        title={triggerSub ? `${triggerTitle} · ${triggerSub}` : triggerTitle}
        onClick={() => setOpen((v) => !v)}
        className={`home-composer-dropdown-trigger${open ? " is-open" : ""}`}
      >
        <span className="home-composer-dropdown-icon">
          {mode === "auto" ? (
            <Sparkles size={13} aria-hidden="true" />
          ) : mode === "workflow" && activeWorkflow ? (
            <GitBranch size={13} aria-hidden="true" />
          ) : activeDef ? (
            renderAgentIcon(activeDef, 17)
          ) : (
            <Sparkles size={13} aria-hidden="true" />
          )}
        </span>
        <span className="max-w-[152px] truncate">{triggerTitle}</span>
        {triggerSub ? (
          <span className="hidden sm:inline shrink-0 max-w-[116px] truncate rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
            {triggerSub}
          </span>
        ) : null}
        {activeCustomModel ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--action-primary)]"
            title={`${t("home.hub.agentCustomModel")}: ${activeCustomModel.label}`}
          />
        ) : null}
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {popoverNode && typeof document !== "undefined"
        ? createPortal(popoverNode, document.body)
        : popoverNode}
    </div>
  );
};
