import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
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
  onSelect: (next: { modelId: string; thinkingEffort: ThinkingEffort; serviceTier: ServiceTier }) => void;
}

const ALL_THINK: ThinkingEffort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const ALL_TIERS: ServiceTier[] = ["standard", "fast", "ultrafast"];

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
  onSelect,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [hoverModelId, setHoverModelId] = useState(selectedModelId);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | undefined>(undefined);

  useEffect(() => {
    if (!open) {
      setPopoverStyle(undefined);
      return;
    }
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = Math.min(460, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
      const bottom = Math.max(12, window.innerHeight - rect.top + 7);
      setPopoverStyle({ position: "fixed", left, bottom, right: "auto", width, zIndex: 70 });
    };
    updatePosition();
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  if (models.length === 0) {
    return (
      <button
        type="button"
        disabled
        aria-disabled="true"
        title={loading ? t("agentWorkbench.loadingModels") : t("agentWorkbench.noModelsBlocked")}
        className="inline-flex h-6 cursor-not-allowed items-center gap-1.5 rounded-md border border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] px-2 text-[11px] font-semibold text-[var(--status-warning)] opacity-90"
      >
        <AlertTriangle size={11} aria-hidden="true" />
        <span>{loading ? t("agentWorkbench.loadingModels") : t("agentWorkbench.noModelsAvailable")}</span>
      </button>
    );
  }

  const currentModel = models.find((m) => m.id === selectedModelId) ?? null;
  const previewModel =
    models.find((m) => m.id === hoverModelId) ?? currentModel ?? models[0];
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

  const triggerLabel = currentModel
    ? `${currentModel.label} · ${thinkLabels[selectedThinking] ?? selectedThinking} · ${tierLabels[selectedTier] ?? selectedTier}`
    : selectionInvalid
      ? t("agentWorkbench.modelInvalidShort")
      : t("agentWorkbench.selectModelPrompt");

  const previewTernaryValid = isValidModelTernarySpec(previewModel);

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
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
        className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          currentModel
            ? "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-control)]"
            : selectionInvalid
              ? "border-[var(--status-danger)]/50 bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
              : "border-[var(--status-warning)]/50 bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
        }`}
        onClick={() => {
          setHoverModelId(currentModel?.id ?? models[0].id);
          setOpen((v) => !v);
        }}
      >
        {!currentModel ? (
          <AlertTriangle size={11} aria-hidden="true" />
        ) : currentModel.supportsVision ? (
          <Eye size={11} className="text-[var(--action-primary)]" aria-hidden="true" />
        ) : null}
        <span className="max-w-[220px] truncate">{triggerLabel}</span>
        <span aria-hidden="true">▴</span>
      </button>

      {open ? (
        <div
          className="ink-model-cascade"
          style={popoverStyle}
          role="listbox"
          aria-label={t("agentWorkbench.model")}
        >
          <div className="flex max-h-[280px] flex-col gap-0.5 overflow-y-auto border-r border-[var(--border-subtle)] p-1.5">
            {models.map((m) => (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={m.id === selectedModelId}
                className={`w-full rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                  m.id === selectedModelId
                    ? "bg-[var(--action-primary)]/12"
                    : m.id === hoverModelId
                      ? "bg-[var(--bg-subtle)]"
                      : "hover:bg-[var(--bg-subtle)]"
                }`}
                onMouseEnter={() => setHoverModelId(m.id)}
                onClick={() => commit(m, selectedThinking, selectedTier)}
              >
                <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <span className="truncate">{m.label}</span>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {m.supportsVision ? (
                      <span
                        className="inline-flex items-center gap-0.5 rounded bg-[var(--action-primary)]/10 px-1 py-0.5 text-[9.5px] font-medium text-[var(--action-primary)]"
                        title={t("agentWorkbench.visionSupported")}
                      >
                        <Eye size={9} aria-hidden="true" />
                        {t("agentWorkbench.visionSupported")}
                      </span>
                    ) : null}
                    {m.id === selectedModelId ? <span aria-hidden="true">✓</span> : null}
                  </span>
                </div>
                <div className="mt-0.5 text-[10px] tabular-nums text-[var(--text-muted)]">
                  {m.description}
                </div>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-3 bg-[var(--bg-paper)] p-2.5">
            <div>
              <div className="mb-1.5 text-[10.5px] font-bold text-[var(--text-muted)]">
                {`${previewModel.label} · ${thinkTitle}`}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_THINK.map((lvl) => {
                  const supported = previewModel.supportedThinkingEfforts.includes(lvl);
                  const active = isCurrentPreview && selectedThinking === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      disabled={!supported}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                        active
                          ? "border-[var(--accent-gold)] bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)]"
                          : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      } ${
                        !supported
                          ? "cursor-not-allowed line-through opacity-35"
                          : "hover:border-[var(--border-control)]"
                      }`}
                      onClick={() => commit(previewModel, lvl, selectedTier)}
                    >
                      {thinkLabels[lvl]}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[10.5px] font-bold text-[var(--text-muted)]">
                {tierTitle}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_TIERS.map((tier) => {
                  const supported = previewModel.supportedServiceTiers.includes(tier);
                  const active = isCurrentPreview && selectedTier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      disabled={!supported}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                        active
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                          : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      } ${
                        !supported
                          ? "cursor-not-allowed line-through opacity-35"
                          : "hover:border-[var(--border-control)]"
                      }`}
                      onClick={() => commit(previewModel, selectedThinking, tier)}
                    >
                      {tierLabels[tier]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-auto space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[10.5px] tabular-nums">
              <div className="flex items-center justify-between text-[var(--text-secondary)]">
                <span>{t("agentWorkbench.visionCapability")}</span>
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                  {previewModel.supportsVision ? (
                    <>
                      <Eye size={11} className="text-[var(--action-primary)]" aria-hidden="true" />
                      {t("agentWorkbench.visionSupported")}
                    </>
                  ) : (
                    <>
                      <EyeOff size={11} className="text-[var(--text-muted)]" aria-hidden="true" />
                      {t("agentWorkbench.visionUnsupported")}
                    </>
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between text-[var(--text-muted)]">
                <span>{t("agentWorkbench.maxInputTokens")}</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {previewModel.maxInputTokens.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between text-[var(--text-muted)]">
                <span>{t("agentWorkbench.maxOutputTokens")}</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {previewModel.maxOutputTokens.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between text-[var(--text-muted)]">
                <span>{t("agentWorkbench.contextWindow")}</span>
                <span className="font-mono text-[var(--text-primary)]">
                  {previewModel.contextWindow.toLocaleString()}
                </span>
              </div>
              {!previewTernaryValid ? (
                <div className="text-[10px] font-medium text-[var(--status-warning)]">
                  {t("agentWorkbench.tokenSpecsInvalid")}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
