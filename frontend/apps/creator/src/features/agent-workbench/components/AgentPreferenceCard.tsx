import React from "react";
import { RotateCcw } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import type { CatalogDefinition } from "@inklore/contracts";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";
import type { AgentModelOverridePref, resolveEffectiveAgentModel } from "../store/useWorkbenchPrefs";
import { getAgentTaskKindLabel, renderAgentRoleIcon } from "../utils/agentMeta";
import {
  formatTokenCount,
  THINK_LABELS,
  TIER_LABELS,
} from "../utils/modelSpecs";
import { ModelCapabilityCascade } from "./ModelCapabilityCascade";

export interface AgentPreferenceCardProps {
  definition: CatalogDefinition;
  rowPref: AgentModelOverridePref;
  effective: ReturnType<typeof resolveEffectiveAgentModel>;
  globalModel: ModelCapabilitySpec | null;
  globalThinkingEffort: ThinkingEffort;
  globalServiceTier: ServiceTier;
  models: ModelCapabilitySpec[];
  disabled: boolean;
  lang: "zh" | "en";
  onChange: (patch: Partial<AgentModelOverridePref>) => void;
  onReset: () => void;
}

export const AgentPreferenceCard: React.FC<AgentPreferenceCardProps> = ({
  definition,
  rowPref,
  effective,
  globalModel,
  globalThinkingEffort,
  globalServiceTier,
  models,
  disabled,
  lang,
  onChange,
  onReset,
}) => {
  const { t } = useTranslation();

  const isCustomized = Boolean(
    rowPref.modelId || rowPref.thinkingEffort || rowPref.serviceTier
  );
  const taskKinds = (definition.task_kinds ?? []).slice(0, 3);
  const zh = lang === "zh";

  return (
    <div
      className={`flex flex-col gap-3 rounded-xl border p-3.5 transition-colors ${
        isCustomized
          ? "border-[var(--action-primary)]/35 bg-[var(--bg-surface)] shadow-xs"
          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-decorative)]"
      }`}
    >
      {/* Card Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-1 shadow-2xs">
            {renderAgentRoleIcon(definition, 30)}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-bold text-[var(--text-primary)]">
              {definition.title}
            </div>
            {taskKinds.length > 0 ? (
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {taskKinds.map((kind) => (
                  <span
                    key={kind}
                    className="rounded-md bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]"
                  >
                    {getAgentTaskKindLabel(t, kind)}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        {isCustomized ? (
          <div className="flex shrink-0 items-center">
            <button
              type="button"
              disabled={disabled}
              onClick={onReset}
              title={t("agentWorkbench.agentResetOne")}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw size={10} aria-hidden="true" />
              <span>{t("agentWorkbench.agentResetOne")}</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* Unified Model + Thinking + Service Tier Cascade Selector */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
            {t("agentWorkbench.agentDefaultModelLabel")}
          </span>
          {effective.model ? (
            <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
              {zh
                ? `窗口 ${formatTokenCount(effective.model.contextWindow)}${
                    effective.model.supportsVision ? " · 视觉" : ""
                  }`
                : `${formatTokenCount(effective.model.contextWindow)} ctx${
                    effective.model.supportsVision ? " · Vision" : ""
                  }`}
            </span>
          ) : null}
        </div>
        <ModelCapabilityCascade
          models={models}
          selectedModelId={effective.modelId}
          selectedThinking={effective.thinkingEffort}
          selectedTier={effective.serviceTier}
          thinkTitle={t("agentWorkbench.agentDefaultThinkingLabel")}
          tierTitle={t("agentWorkbench.agentDefaultTierLabel")}
          thinkLabels={THINK_LABELS}
          tierLabels={TIER_LABELS}
          disabled={disabled}
          triggerClassName="w-full h-9 justify-between px-3 bg-[var(--bg-paper)]"
          onResetToDefault={isCustomized ? onReset : undefined}
          resetLabel={t("agentWorkbench.agentResetOne")}
          onSelect={({ modelId, thinkingEffort, serviceTier }) => {
            const nextModelId =
              !rowPref.modelId && globalModel && modelId === globalModel.id
                ? ""
                : modelId;
            const nextThinking =
              !rowPref.thinkingEffort && thinkingEffort === globalThinkingEffort
                ? ""
                : thinkingEffort;
            const nextTier =
              !rowPref.serviceTier && serviceTier === globalServiceTier
                ? ""
                : serviceTier;
            onChange({
              modelId: nextModelId,
              thinkingEffort: nextThinking,
              serviceTier: nextTier,
            });
          }}
        />
      </div>
    </div>
  );
};
