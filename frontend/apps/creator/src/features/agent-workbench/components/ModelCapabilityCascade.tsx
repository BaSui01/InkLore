import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  Flame,
  Gauge,
  RotateCcw,
  Zap,
} from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { ModelBrandIcon } from "@inklore/ui";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";
import { formatTokenCount, isValidModelTernarySpec } from "../utils/modelSpecs";

export interface ModelCapabilityCascadeProps {
  models: ModelCapabilitySpec[];
  selectedModelId: string;
  selectedThinking: ThinkingEffort;
  selectedTier: ServiceTier;
  thinkTitle: string;
  tierTitle: string;
  thinkLabels: Record<ThinkingEffort, string>;
  tierLabels: Record<ServiceTier, string>;
  selectionInvalid?: boolean;
  loading?: boolean;
  disabled?: boolean;
  preferredPlacement?: "down" | "up";
  triggerClassName?: string;
  badgeText?: string;
  onResetToDefault?: () => void;
  resetLabel?: string;
  onSelect: (next: { modelId: string; thinkingEffort: ThinkingEffort; serviceTier: ServiceTier }) => void;
}

const ALL_THINK: ThinkingEffort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const ALL_TIERS: ServiceTier[] = ["standard", "fast", "ultrafast"];

function renderTierIcon(tier: ServiceTier) {
  if (tier === "fast") return <Zap size={11} aria-hidden="true" />;
  if (tier === "ultrafast") return <Flame size={11} aria-hidden="true" />;
  return <Gauge size={11} aria-hidden="true" />;
}

export const ModelCapabilityCascade: React.FC<ModelCapabilityCascadeProps> = ({
  models,
  selectedModelId,
  selectedThinking,
  selectedTier,
  thinkTitle,
  tierTitle,
  thinkLabels,
  tierLabels,
  selectionInvalid = false,
  loading = false,
  disabled = false,
  preferredPlacement = "down",
  triggerClassName,
  badgeText,
  onResetToDefault,
  resetLabel,
  onSelect,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [hoverModelId, setHoverModelId] = useState(selectedModelId);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | undefined>(undefined);

  useLayoutEffect(() => {
    if (!open) {
      setPopoverStyle(undefined);
      return;
    }
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = Math.min(540, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const spaceAbove = rect.top - 12;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const openUp =
        preferredPlacement === "up"
          ? spaceAbove >= 260 || spaceAbove >= spaceBelow
          : spaceBelow < 260 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(200, (openUp ? spaceAbove : spaceBelow) - 8);
      if (openUp) {
        const bottom = Math.max(12, window.innerHeight - rect.top + 8);
        setPopoverStyle({ position: "fixed", left, bottom, top: "auto", right: "auto", width, maxHeight, zIndex: 70 });
      } else {
        const top = Math.max(12, rect.bottom + 8);
        setPopoverStyle({ position: "fixed", left, top, bottom: "auto", right: "auto", width, maxHeight, zIndex: 70 });
      }
    };
    updatePosition();
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleScroll = (event: Event) => {
      if (popoverRef.current && popoverRef.current.contains(event.target as Node)) {
        return;
      }
      updatePosition();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, preferredPlacement]);

  if (models.length === 0) {
    return (
      <button
        type="button"
        disabled
        aria-disabled="true"
        title={loading ? t("agentWorkbench.loadingModels") : t("agentWorkbench.noModelsBlocked")}
        className="inline-flex h-7 cursor-not-allowed items-center gap-1.5 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] px-2.5 text-[11.5px] font-semibold text-[var(--status-warning)] opacity-90"
      >
        <AlertTriangle size={12} aria-hidden="true" />
        <span>{loading ? t("agentWorkbench.loadingModels") : t("agentWorkbench.noModelsAvailable")}</span>
      </button>
    );
  }

  const currentModel = models.find((m) => m.id === selectedModelId) ?? null;
  const previewModel =
    models.find((m) => m.id === hoverModelId) ?? currentModel ?? models[0]!;
  const isCurrentPreview = Boolean(currentModel && previewModel.id === currentModel.id);

  const commit = (model: ModelCapabilitySpec, think: ThinkingEffort, tier: ServiceTier) => {
    const safeThink = model.supportedThinkingEfforts.includes(think)
      ? think
      : model.supportedThinkingEfforts[0] ?? "off";
    const safeTier = model.supportedServiceTiers.includes(tier)
      ? tier
      : model.supportedServiceTiers[0] ?? "standard";
    onSelect({ modelId: model.id, thinkingEffort: safeThink, serviceTier: safeTier });
    setOpen(false);
  };

  const triggerParts: string[] = [];
  if (currentModel) {
    triggerParts.push(currentModel.label);
    if (currentModel.supportedThinkingEfforts.length > 1 || selectedThinking !== "off") {
      triggerParts.push(thinkLabels[selectedThinking] ?? selectedThinking);
    }
    if (currentModel.supportedServiceTiers.length > 1 && selectedTier !== "standard") {
      triggerParts.push(tierLabels[selectedTier] ?? selectedTier);
    }
  }
  const triggerLabel = currentModel
    ? triggerParts.join(" · ")
    : selectionInvalid
      ? t("agentWorkbench.modelInvalidShort")
      : t("agentWorkbench.selectModelPrompt");

  const supportedEfforts = ALL_THINK.filter((lvl) =>
    previewModel.supportedThinkingEfforts.includes(lvl)
  );
  const supportedTiers = ALL_TIERS.filter((tier) =>
    previewModel.supportedServiceTiers.includes(tier)
  );
  const previewTernaryValid = isValidModelTernarySpec(previewModel);

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={selectionInvalid || undefined}
        title={
          currentModel
            ? t(
                "agentWorkbench.tokenSpecsSummary",
                formatTokenCount(currentModel.maxInputTokens),
                formatTokenCount(currentModel.maxOutputTokens),
                formatTokenCount(currentModel.contextWindow)
              )
            : selectionInvalid
              ? t("agentWorkbench.modelSelectionInvalid")
              : t("agentWorkbench.selectModelPrompt")
        }
        className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
          currentModel
            ? open
              ? "border-[var(--action-primary)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
              : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-surface)]"
            : selectionInvalid
              ? "border-[var(--status-danger)]/50 bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
              : "border-[var(--status-warning)]/50 bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
        } ${triggerClassName ?? ""}`}
        onClick={() => {
          setHoverModelId(currentModel?.id ?? models[0]!.id);
          setOpen((v) => !v);
        }}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {currentModel ? (
            <ModelBrandIcon
              name={currentModel.upstreamName || currentModel.label}
              provider={currentModel.provider}
              size={14}
            />
          ) : (
            <AlertTriangle size={12} aria-hidden="true" />
          )}
          <span className="max-w-[230px] truncate">{triggerLabel}</span>
          {badgeText ? (
            <span className="shrink-0 rounded-full bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--text-muted)]">
              {badgeText}
            </span>
          ) : null}
        </span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && popoverStyle ? (() => {
        const node = (
          <div
            ref={popoverRef}
            className="ink-model-cascade"
            style={popoverStyle}
            role="listbox"
            aria-label={t("agentWorkbench.model")}
          >
            {/* Left Column: Model List */}
            <div className="flex max-h-[320px] flex-col gap-1 overflow-y-auto border-r border-[var(--border-subtle)] p-2">
              {models.map((m) => {
                const selected = m.id === selectedModelId;
                const previewed = m.id === hoverModelId;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                      selected
                        ? "bg-[var(--action-primary)]/10 ring-1 ring-inset ring-[var(--action-primary)]/30"
                        : previewed
                          ? "bg-[var(--bg-subtle)]/75"
                          : "hover:bg-[var(--bg-subtle)]/65"
                    }`}
                    onMouseEnter={() => setHoverModelId(m.id)}
                    onClick={() => commit(m, selectedThinking, selectedTier)}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      <ModelBrandIcon
                        name={m.upstreamName || m.label}
                        provider={m.provider}
                        size={16}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {m.label}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1">
                          {m.supportsVision ? (
                            <span
                              className="inline-flex h-4 w-4 items-center justify-center rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                              title={t("agentWorkbench.visionSupported")}
                              aria-label={t("agentWorkbench.visionSupported")}
                            >
                              <Eye size={10} aria-hidden="true" />
                            </span>
                          ) : null}
                          {selected ? (
                            <Check size={13} className="text-[var(--action-primary)]" aria-hidden="true" />
                          ) : null}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        {m.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Right Column: Capability Inspector & Switching */}
            <div className="flex flex-col justify-between gap-3 bg-[var(--bg-paper)] p-3">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <ModelBrandIcon
                      name={previewModel.upstreamName || previewModel.label}
                      provider={previewModel.provider}
                      size={15}
                      className="shrink-0"
                    />
                    <span className="truncate text-xs font-bold text-[var(--text-primary)]">
                      {previewModel.label}
                    </span>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold ${
                      previewModel.supportsVision
                        ? "bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                        : "bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                    }`}
                  >
                    {previewModel.supportsVision ? (
                      <>
                        <Eye size={10} aria-hidden="true" />
                        <span>{t("agentWorkbench.visionSupported")}</span>
                      </>
                    ) : (
                      <>
                        <EyeOff size={10} aria-hidden="true" />
                        <span>{t("agentWorkbench.visionUnsupported")}</span>
                      </>
                    )}
                  </span>
                </div>

                {/* Thinking Effort */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1 text-[10.5px] font-bold text-[var(--text-muted)]">
                    <Brain size={11} className="text-[var(--accent-gold-text)]" aria-hidden="true" />
                    <span>{thinkTitle}</span>
                  </div>
                  {supportedEfforts.length > 1 ? (
                    <div className="grid grid-cols-4 gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                      {supportedEfforts.map((lvl) => {
                        const active = isCurrentPreview && selectedThinking === lvl;
                        return (
                          <button
                            key={lvl}
                            type="button"
                            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                              active
                                ? "bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)] shadow-2xs ring-1 ring-[var(--accent-gold)]/40"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                            }`}
                            onClick={() => commit(previewModel, lvl, selectedTier)}
                          >
                            {thinkLabels[lvl]}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {thinkLabels[supportedEfforts[0] ?? "off"]} · {t("home.model.effortFixed")}
                    </div>
                  )}
                </div>

                {/* Service Tier (hidden when model supports only a single tier) */}
                {supportedTiers.length > 1 ? (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1 text-[10.5px] font-bold text-[var(--text-muted)]">
                      <Zap size={11} className="text-[var(--action-primary)]" aria-hidden="true" />
                      <span>{tierTitle}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {supportedTiers.map((tier) => {
                        const active = isCurrentPreview && selectedTier === tier;
                        return (
                          <button
                            key={tier}
                            type="button"
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                              active
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                                : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
                            }`}
                            onClick={() => commit(previewModel, selectedThinking, tier)}
                          >
                            {renderTierIcon(tier)}
                            <span>{tierLabels[tier]}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Compact 3-Column Token Specs */}
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div
                    className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-1.5 py-1.5"
                    title={`${t("agentWorkbench.maxInputTokens")}: ${previewModel.maxInputTokens.toLocaleString()}`}
                  >
                    <div className="text-[9.5px] text-[var(--text-muted)]">最大输入</div>
                    <div className="mt-0.5 font-mono text-[11px] font-bold tabular-nums text-[var(--text-primary)]">
                      {formatTokenCount(previewModel.maxInputTokens)}
                    </div>
                  </div>
                  <div
                    className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-1.5 py-1.5"
                    title={`${t("agentWorkbench.maxOutputTokens")}: ${previewModel.maxOutputTokens.toLocaleString()}`}
                  >
                    <div className="text-[9.5px] text-[var(--text-muted)]">最大输出</div>
                    <div className="mt-0.5 font-mono text-[11px] font-bold tabular-nums text-[var(--text-primary)]">
                      {formatTokenCount(previewModel.maxOutputTokens)}
                    </div>
                  </div>
                  <div
                    className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-1.5 py-1.5"
                    title={`${t("agentWorkbench.contextWindow")}: ${previewModel.contextWindow.toLocaleString()}`}
                  >
                    <div className="text-[9.5px] text-[var(--text-muted)]">上下文</div>
                    <div className="mt-0.5 font-mono text-[11px] font-bold tabular-nums text-[var(--text-primary)]">
                      {formatTokenCount(previewModel.contextWindow)}
                    </div>
                  </div>
                </div>
                {!previewTernaryValid ? (
                  <div className="text-[10px] font-medium text-[var(--status-warning)]">
                    {t("agentWorkbench.tokenSpecsInvalid")}
                  </div>
                ) : null}
                {onResetToDefault ? (
                  <button
                    type="button"
                    onClick={() => {
                      onResetToDefault();
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--action-primary)]/40 hover:text-[var(--action-primary)] cursor-pointer"
                  >
                    <RotateCcw size={11} aria-hidden="true" />
                    <span>{resetLabel || "恢复全局默认"}</span>
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        );
        return typeof document !== "undefined" ? createPortal(node, document.body) : node;
      })() : null}
    </div>
  );
};
