import React, { useState } from "react";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";

export interface ModelCapabilityCascadeProps {
  models: ModelCapabilitySpec[];
  selectedModelId: string;
  selectedThinking: ThinkingEffort;
  selectedTier: ServiceTier;
  thinkTitle: string;
  tierTitle: string;
  thinkLabels: Record<ThinkingEffort, string>;
  tierLabels: Record<ServiceTier, string>;
  onSelect: (next: { modelId: string; thinkingEffort: ThinkingEffort; serviceTier: ServiceTier }) => void;
}

const ALL_THINK: ThinkingEffort[] = ["off", "low", "medium", "high", "xhigh"];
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
  onSelect,
}) => {
  const [open, setOpen] = useState(false);
  const [hoverModelId, setHoverModelId] = useState(selectedModelId);

  const currentModel = models.find((m) => m.id === selectedModelId) ?? models[0];
  const previewModel = models.find((m) => m.id === hoverModelId) ?? currentModel;
  if (!currentModel || !previewModel) return null;
  const isCurrentPreview = previewModel.id === currentModel.id;

  const commit = (model: ModelCapabilitySpec, think: ThinkingEffort, tier: ServiceTier) => {
    const safeThink = model.supportedThinkingEfforts.includes(think) ? think : model.supportedThinkingEfforts[0];
    const safeTier = model.supportedServiceTiers.includes(tier) ? tier : model.supportedServiceTiers[0];
    onSelect({ modelId: model.id, thinkingEffort: safeThink, serviceTier: safeTier });
  };

  return (
    <div className="relative">
      <button
        type="button"
        className="inline-flex h-6 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--border-control)]"
        onClick={() => {
          setHoverModelId(selectedModelId);
          setOpen((v) => !v);
        }}
      >
        <span>{`${currentModel.label} · ${thinkLabels[selectedThinking]} · ${tierLabels[selectedTier]}`}</span>
        <span>▴</span>
      </button>

      {open ? (
        <div className="ink-model-cascade">
          <div className="flex flex-col gap-0.5 border-r border-[var(--border-subtle)] p-1.5">
            {models.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`w-full rounded-lg px-2.5 py-1.5 text-left transition-colors ${m.id === selectedModelId ? "bg-[var(--action-primary)]/12" : m.id === hoverModelId ? "bg-[var(--bg-subtle)]" : "hover:bg-[var(--bg-subtle)]"}`}
                onMouseEnter={() => setHoverModelId(m.id)}
                onClick={() => commit(m, selectedThinking, selectedTier)}
              >
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                  <span>{m.label}</span>
                  {m.id === selectedModelId ? <span>✓</span> : null}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">{m.description}</div>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-3 bg-[var(--bg-paper)] p-2.5">
            <div>
              <div className="mb-1.5 text-[10.5px] font-bold text-[var(--text-muted)]">{`${previewModel.label} · ${thinkTitle}`}</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_THINK.map((lvl) => {
                  const supported = previewModel.supportedThinkingEfforts.includes(lvl);
                  const active = isCurrentPreview && selectedThinking === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      disabled={!supported}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${active ? "border-[var(--accent-gold)] bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)]" : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"} ${!supported ? "cursor-not-allowed line-through opacity-35" : "hover:border-[var(--border-control)]"}`}
                      onClick={() => commit(previewModel, lvl, selectedTier)}
                    >
                      {thinkLabels[lvl]}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[10.5px] font-bold text-[var(--text-muted)]">{tierTitle}</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_TIERS.map((tier) => {
                  const supported = previewModel.supportedServiceTiers.includes(tier);
                  const active = isCurrentPreview && selectedTier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      disabled={!supported}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${active ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]" : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"} ${!supported ? "cursor-not-allowed line-through opacity-35" : "hover:border-[var(--border-control)]"}`}
                      onClick={() => commit(previewModel, selectedThinking, tier)}
                    >
                      {tierLabels[tier]}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
