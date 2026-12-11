import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, X } from "lucide-react";
import type { CatalogDefinition, CatalogWorkflow } from "@inklore/contracts";
import { useI18n } from "@inklore/i18n";
import { AgentAvatarIcon, ModelBrandIcon } from "@inklore/ui";
import { useDropdownController } from "../../../components/home/HomeComposerDropdowns";
import type { AgentModelOverridePref } from "../store/useWorkbenchPrefs";
import type { ModelCapabilitySpec } from "../types";
import { resolveAgentSpecialty } from "../utils/agentMeta";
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
  const [browseTab, setBrowseTab] = useState<"auto" | "agent" | "workflow">(
    mode === "workflow" ? "workflow" : mode === "manual" ? "agent" : "auto"
  );
  const popoverId = useId();
  const selectedOptionRef = useRef<HTMLButtonElement | null>(null);
  const scene: OrchestrationScene = hasChapterResource ? "chapter" : "workspace";

  const { containerRef, triggerRef, popoverRef, popoverStyle, placement } =
    useDropdownController(open, setOpen, 420, 460, preferredPlacement, 560);

  useEffect(() => {
    if (!open) return;
    setBrowseTab(
      mode === "workflow" && workflows.length > 0
        ? "workflow"
        : mode === "manual"
          ? "agent"
          : "auto"
    );
    const raf = window.requestAnimationFrame(() => {
      selectedOptionRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, mode, workflows.length]);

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

  // Exclude the lead orchestrator from the sub-agent tab so users never see a duplicate entry
  const specialistDefinitions = useMemo(() => {
    const specialists = sortedDefinitions.filter(
      (item) =>
        item.id !== autoOrchestrator?.id &&
        item.definition_key !== "chief_orchestrator" &&
        !isOrchestratorDefinition(item)
    );
    return specialists.length > 0 ? specialists : sortedDefinitions;
  }, [sortedDefinitions, autoOrchestrator?.id]);

  const compatibleSpecialists = useMemo(
    () => specialistDefinitions.filter((item) => isDefinitionCompatibleWithScene(item, scene)),
    [specialistDefinitions, scene]
  );

  const sortedWorkflows = useMemo(
    () => sortCatalogWorkflows(workflows, scene),
    [workflows, scene]
  );

  const modelMap = useMemo(() => {
    const map = new Map<string, ModelCapabilitySpec>();
    for (const m of models) map.set(m.id, m);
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

  const activeCustomModelId =
    mode === "manual" && activeDef ? agentModelPrefs?.[activeDef.id]?.modelId : undefined;
  const activeCustomModel = activeCustomModelId ? modelMap.get(activeCustomModelId) : undefined;
  const stackedSpecialists = compatibleSpecialists.slice(0, 3);
  const canQuickReset = !disabled && (mode === "manual" || mode === "workflow");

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
        <div
          className="home-composer-popover-tabs"
          data-cols={workflows.length > 0 ? "3" : "2"}
          role="tablist"
          aria-label={t("agentWorkbench.definition")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={browseTab === "auto"}
            className={`home-composer-popover-tab${browseTab === "auto" ? " is-active" : ""}`}
            onClick={() => setBrowseTab("auto")}
          >
            <AgentAvatarIcon definitionKey="chief_orchestrator" size={14} animated={false} />
            <span>{t("agentWorkbench.orchestrationAutoMode")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={browseTab === "agent"}
            className={`home-composer-popover-tab${browseTab === "agent" ? " is-active" : ""}`}
            onClick={() => setBrowseTab("agent")}
          >
            <AgentAvatarIcon definitionKey="chapter_writer" size={14} animated={false} />
            <span>{t("agentWorkbench.orchestrationManualTab")}</span>
            <span className="home-composer-popover-count">{specialistDefinitions.length}</span>
          </button>
          {workflows.length > 0 ? (
            <button
              type="button"
              role="tab"
              aria-selected={browseTab === "workflow"}
              className={`home-composer-popover-tab${browseTab === "workflow" ? " is-active" : ""}`}
              onClick={() => setBrowseTab("workflow")}
            >
              <AgentAvatarIcon definitionKey="workflow" size={14} animated={false} />
              <span>{t("agentWorkbench.orchestrationWorkflowTab")}</span>
              <span className="home-composer-popover-count">{workflows.length}</span>
            </button>
          ) : null}
        </div>

        <div className="home-composer-popover-list">
          {browseTab === "auto" ? (
            <div className="space-y-2.5 p-1">
              <button
                type="button"
                className={`home-composer-popover-option${mode === "auto" ? " is-selected" : ""}`}
                onClick={() => {
                  onSelectAutoMode();
                  setOpen(false);
                }}
              >
                <span className="shrink-0 pt-0.5">
                  <AgentAvatarIcon definitionKey="chief_orchestrator" size={32} animated={open} />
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
                  <span className="mt-1 block text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {autoWorkflow
                      ? `由总控编排官动态调度，默认联动「${autoWorkflow.title}」`
                      : "由总控编排官自动拆解任务并调度专职子代理；输入框敲 @ 可单轮点名"}
                  </span>
                </span>
              </button>

              {specialistDefinitions.length > 0 ? (
                <div className="border-t border-[var(--border-subtle)] pt-2">
                  <div className="mb-1.5 flex items-center justify-between px-1 text-[10.5px] font-semibold text-[var(--text-muted)]">
                    <span>编辑部待命子代理 ({specialistDefinitions.length})</span>
                    <span className="font-normal">点击直连锁定</span>
                  </div>
                  <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-1.5">
                    {specialistDefinitions.map((item) => {
                      const compatible = isDefinitionCompatibleWithScene(item, scene);
                      const isLocked = mode === "manual" && item.id === definitionId;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={!compatible}
                          onClick={() => {
                            onSelectDefinition(item.id);
                            setOpen(false);
                          }}
                          className={`flex items-start gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                            isLocked
                              ? "border-[var(--action-primary)]/40 bg-[var(--action-primary)]/8"
                              : "border-[var(--border-subtle)]/70 bg-[var(--bg-paper)]/65 hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]/60"
                          }${!compatible ? " opacity-45 cursor-not-allowed" : " cursor-pointer"}`}
                        >
                          <span className="shrink-0 pt-0.5">
                            <AgentAvatarIcon
                              definitionKey={item.definition_key}
                              taskKinds={item.task_kinds}
                              role={item.node_role}
                              size={20}
                              animated={false}
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                              {item.title}
                            </span>
                            <span className="block truncate text-[10px] text-[var(--text-muted)]">
                              {compatible ? resolveAgentSpecialty(item) : t("home.hub.agentChapterOnly")}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : browseTab === "workflow" && workflows.length > 0 ? (
            sortedWorkflows.map((wf) => {
              const selected = mode === "workflow" && wf.id === workflowId;
              const compatible = isWorkflowCompatibleWithScene(wf, scene);
              const chainPreview = (wf.nodes || [])
                .map((node) => node.definition_title || node.node_key)
                .filter(Boolean)
                .join(" → ");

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
                  <span className="shrink-0 pt-0.5">
                    <AgentAvatarIcon definitionKey="workflow" size={24} animated={false} />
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
                    <span className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
                      {wf.node_count ? (
                        <span>{t("agentWorkbench.workflowNodeCount", String(wf.node_count))}</span>
                      ) : null}
                      {!compatible ? <span>· {t("home.hub.agentChapterOnly")}</span> : null}
                    </span>
                    {chainPreview ? (
                      <span className="mt-0.5 block truncate text-[10.5px] text-[var(--text-secondary)]">
                        {chainPreview}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })
          ) : (
            specialistDefinitions.map((item) => {
              const selected = mode === "manual" && item.id === definitionId;
              const override = agentModelPrefs?.[item.id];
              const customModel = override?.modelId ? modelMap.get(override.modelId) : undefined;
              const compatible = isDefinitionCompatibleWithScene(item, scene);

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
                  <span className="shrink-0 pt-0.5">
                    <AgentAvatarIcon
                      definitionKey={item.definition_key}
                      taskKinds={item.task_kinds}
                      role={item.node_role}
                      size={24}
                      animated={false}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {item.title}
                        </span>
                        {customModel ? (
                          <span className="home-composer-option-model">
                            <ModelBrandIcon
                              name={customModel.upstreamName || customModel.label}
                              provider={customModel.provider}
                              size={10}
                            />
                            <span className="max-w-[96px] truncate">{customModel.label}</span>
                          </span>
                        ) : null}
                      </span>
                      {selected ? (
                        <Check size={14} className="shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-[10.5px] text-[var(--text-muted)]">
                      {compatible ? resolveAgentSpecialty(item) : t("home.hub.agentChapterOnly")}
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
    <div ref={containerRef} className="relative flex items-center">
      <div className="inline-flex items-center">
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled || (definitions.length === 0 && workflows.length === 0)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          aria-label={t("agentWorkbench.definition")}
          title={
            mode === "auto"
              ? `${triggerTitle} · 自动调度 ${compatibleSpecialists.length} 位专职子代理`
              : triggerTitle
          }
          onClick={() => setOpen((v) => !v)}
          className={`home-composer-dropdown-trigger${open ? " is-open" : ""}${
            canQuickReset ? " rounded-r-none border-r-0 pr-1.5" : ""
          }`}
        >
          <span className="home-composer-dropdown-icon">
            {mode === "auto" ? (
              <AgentAvatarIcon definitionKey="chief_orchestrator" size={17} animated={false} />
            ) : mode === "workflow" && activeWorkflow ? (
              <AgentAvatarIcon definitionKey="workflow" size={17} animated={false} />
            ) : activeDef ? (
              <AgentAvatarIcon
                definitionKey={activeDef.definition_key}
                taskKinds={activeDef.task_kinds}
                role={activeDef.node_role}
                size={17}
                animated={false}
              />
            ) : (
              <AgentAvatarIcon definitionKey="chief_orchestrator" size={17} animated={false} />
            )}
          </span>
          <span className="max-w-[132px] truncate">{triggerTitle}</span>
          {mode === "auto" && stackedSpecialists.length > 0 ? (
            <span className="hidden sm:inline-flex items-center pl-0.5" aria-hidden="true">
              {stackedSpecialists.map((sp, i) => (
                <span
                  key={sp.id}
                  className={`inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-surface)] ring-1 ring-[var(--border-subtle)] ${
                    i > 0 ? "-ml-1.5" : ""
                  }`}
                >
                  <AgentAvatarIcon
                    definitionKey={sp.definition_key}
                    taskKinds={sp.task_kinds}
                    role={sp.node_role}
                    size={12}
                    animated={false}
                  />
                </span>
              ))}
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

        {canQuickReset ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectAutoMode();
            }}
            aria-label="切回智能编排"
            title="切回智能编排"
            className="inline-flex h-[28px] items-center justify-center rounded-r-[8px] border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X size={11} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {popoverNode && typeof document !== "undefined"
        ? createPortal(popoverNode, document.body)
        : popoverNode}
    </div>
  );
};
