import React from "react";
import { Brain, Flame, Gauge, RotateCcw, Zap } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import type { CatalogDefinition } from "@inklore/contracts";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";
import type { AgentModelOverridePref, resolveEffectiveAgentModel } from "../store/useWorkbenchPrefs";
import { getAgentTaskKindLabel, renderAgentRoleIcon } from "../utils/agentMeta";
import {
  getServiceTierLabel,
  getThinkingEffortDesc,
  getThinkingEffortLabel,
  THINK_LEVEL_INDEX,
} from "../utils/modelSpecs";
import { AgentModelSelect } from "./AgentModelSelect";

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

function getFilledSignalBars(effort: ThinkingEffort): number {
  const idx = THINK_LEVEL_INDEX[effort] ?? 0;
  if (idx <= 0) return 0;
  if (idx <= 2) return 1;
  if (idx === 3) return 2;
  if (idx === 4) return 3;
  return 4;
}

const SIGNAL_BAR_HEIGHTS = [6, 8, 10, 12];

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
  const efforts = effective.model?.supportedThinkingEfforts ?? [
    "off",
    "low",
    "medium",
    "high",
  ];
  const tiers = effective.model?.supportedServiceTiers ?? ["standard"];
  const taskKinds = (definition.task_kinds ?? []).slice(0, 3);

  const filledBars = getFilledSignalBars(effective.thinkingEffort);
  const effectiveThinkLabel = getThinkingEffortLabel(effective.thinkingEffort, lang);
  const globalThinkLabel = getThinkingEffortLabel(globalThinkingEffort, lang);
  const isFollowingGlobalThinking = rowPref.thinkingEffort === "";
  const isGlobalThinkingUnsupported =
    isFollowingGlobalThinking &&
    Boolean(effective.model) &&
    !effective.model!.supportedThinkingEfforts.includes(globalThinkingEffort);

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
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-full bg-[var(--action-primary)]/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
              {t("agentWorkbench.agentCustomTag")}
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={onReset}
              title={t("agentWorkbench.agentResetOne")}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <RotateCcw size={10} aria-hidden="true" />
              <span>{t("agentWorkbench.agentResetOne")}</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* Model Selector */}
      <div className="flex flex-col gap-1">
        <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
          {t("agentWorkbench.agentDefaultModelLabel")}
        </span>
        <AgentModelSelect
          ariaLabel={`${definition.title} ${t("agentWorkbench.agentDefaultModelLabel")}`}
          value={rowPref.modelId}
          models={models}
          globalModel={globalModel}
          disabled={disabled}
          lang={lang}
          onChange={(nextModelId) => {
            const targetModel = models.find((m) => m.id === nextModelId) ?? globalModel;
            let nextEffort: ThinkingEffort | "" = rowPref.thinkingEffort;
            if (
              nextEffort &&
              targetModel &&
              !targetModel.supportedThinkingEfforts.includes(nextEffort as ThinkingEffort)
            ) {
              nextEffort = "";
            }
            let nextTier: ServiceTier | "" = rowPref.serviceTier;
            if (
              nextTier &&
              targetModel &&
              !targetModel.supportedServiceTiers.includes(nextTier as ServiceTier)
            ) {
              nextTier = "";
            }
            onChange({
              modelId: nextModelId,
              thinkingEffort: nextEffort,
              serviceTier: nextTier,
            });
          }}
        />
      </div>

      {/* Thinking Effort Section */}
      <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Brain size={12} className="text-[var(--accent-gold-text)]" aria-hidden="true" />
            <span className="text-[11px] font-semibold text-[var(--text-primary)]">
              {t("agentWorkbench.agentDefaultThinkingLabel")}
            </span>
            <span
              className="ml-0.5 inline-flex items-end gap-[2px]"
              aria-hidden="true"
              title={effectiveThinkLabel}
            >
              {SIGNAL_BAR_HEIGHTS.map((height, idx) => (
                <span
                  key={height}
                  style={{ height: `${height}px` }}
                  className={`w-[3px] rounded-full transition-colors ${
                    idx < filledBars
                      ? "bg-[var(--accent-gold)]"
                      : "bg-[var(--border-decorative)]"
                  }`}
                />
              ))}
            </span>
          </div>

          <button
            type="button"
            disabled={disabled}
            aria-pressed={isFollowingGlobalThinking}
            onClick={() => onChange({ thinkingEffort: "" })}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors disabled:opacity-50 ${
              isFollowingGlobalThinking
                ? "border-[var(--action-primary)]/40 bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>{t("agentWorkbench.agentFollowGlobalShort")}</span>
            <span>·</span>
            <span>{effectiveThinkLabel}</span>
          </button>
        </div>

        {efforts.length <= 1 ? (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {efforts[0] === "off"
              ? t("agentWorkbench.agentNoThinkingSupport")
              : t(
                  "agentWorkbench.agentThinkingFixed",
                  getThinkingEffortLabel(efforts[0] ?? "off", lang)
                )}
          </div>
        ) : (
          <div
            role="group"
            aria-label={`${definition.title} ${t("agentWorkbench.agentDefaultThinkingLabel")}`}
            className="flex flex-wrap gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            {efforts.map((effort) => {
              const isCustomSelected = rowPref.thinkingEffort === effort;
              const isGlobalEffective =
                isFollowingGlobalThinking && effective.thinkingEffort === effort;
              const label = getThinkingEffortLabel(effort, lang);
              const desc = getThinkingEffortDesc(effort, lang);

              return (
                <button
                  key={effort}
                  type="button"
                  disabled={disabled}
                  title={desc}
                  aria-pressed={isCustomSelected}
                  onClick={() => onChange({ thinkingEffort: effort })}
                  className={`inline-flex flex-1 min-w-[44px] items-center justify-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                    isCustomSelected
                      ? effort === "off"
                        ? "border-[var(--border-control)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "border-[var(--accent-gold)]/45 bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)] shadow-xs"
                      : isGlobalEffective
                        ? "border-[var(--action-primary)]/30 bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                        : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]/70 hover:text-[var(--text-primary)]"
                  }`}
                >
                  {isGlobalEffective ? (
                    <span
                      className="h-[5px] w-[5px] shrink-0 rounded-full bg-[var(--action-primary)]"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )}

        <div
          className={`text-[10.5px] leading-snug ${
            isGlobalThinkingUnsupported
              ? "font-medium text-[var(--status-warning)]"
              : "text-[var(--text-muted)]"
          }`}
        >
          {isGlobalThinkingUnsupported
            ? t(
                "agentWorkbench.agentThinkingFallbackHint",
                globalThinkLabel,
                effectiveThinkLabel
              )
            : getThinkingEffortDesc(effective.thinkingEffort, lang)}
        </div>
      </div>

      {/* Service Tier Row (only when model supports >1 tiers) */}
      {tiers.length > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            <Zap size={11} aria-hidden="true" />
            <span>{t("agentWorkbench.agentDefaultTierLabel")}</span>
          </span>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={rowPref.serviceTier === ""}
              onClick={() => onChange({ serviceTier: "" })}
              className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors disabled:opacity-50 ${
                rowPref.serviceTier === ""
                  ? "border-[var(--action-primary)]/40 bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {`${t("agentWorkbench.agentFollowGlobalShort")} (${getServiceTierLabel(globalServiceTier, lang)})`}
            </button>
            {tiers.map((tier) => {
              const active = rowPref.serviceTier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => onChange({ serviceTier: tier })}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors disabled:opacity-50 ${
                    active
                      ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tier === "fast" ? (
                    <Zap size={10} aria-hidden="true" />
                  ) : tier === "ultrafast" ? (
                    <Flame size={10} aria-hidden="true" />
                  ) : (
                    <Gauge size={10} aria-hidden="true" />
                  )}
                  <span>{getServiceTierLabel(tier, lang)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};
