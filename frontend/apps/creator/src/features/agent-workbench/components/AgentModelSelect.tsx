import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Brain, Check, ChevronDown, Cpu, Eye, Search } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { ModelBrandIcon } from "@inklore/ui";
import type { ModelCapabilitySpec } from "../types";
import { formatTokenCount } from "../utils/modelSpecs";

export interface AgentModelSelectProps {
  ariaLabel: string;
  value: string;
  models: ModelCapabilitySpec[];
  globalModel: ModelCapabilitySpec | null;
  disabled?: boolean;
  lang: "zh" | "en";
  onChange: (nextModelId: string) => void;
}

export const AgentModelSelect: React.FC<AgentModelSelectProps> = ({
  ariaLabel,
  value,
  models,
  globalModel,
  disabled = false,
  lang,
  onChange,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | undefined>(undefined);

  const selectedCustomModel = useMemo(
    () => (value ? models.find((m) => m.id === value) ?? null : null),
    [models, value]
  );
  const displayModel = selectedCustomModel ?? globalModel;
  const isFollowingGlobal = !value;

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => {
      const haystack = `${m.label} ${m.upstreamName ?? ""} ${m.provider ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [models, query]);

  useEffect(() => {
    if (!open) {
      setPopoverStyle(undefined);
      setQuery("");
      return;
    }

    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 320), window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const spaceAbove = rect.top - 12;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const preferBelow = spaceBelow >= 260 || spaceBelow >= spaceAbove;
      if (preferBelow) {
        const top = Math.max(12, rect.bottom + 6);
        setPopoverStyle({
          position: "fixed",
          left,
          top,
          bottom: "auto",
          width,
          zIndex: 80,
        });
      } else {
        const bottom = Math.max(12, window.innerHeight - rect.top + 6);
        setPopoverStyle({
          position: "fixed",
          left,
          bottom,
          top: "auto",
          width,
          zIndex: 80,
        });
      }
    };

    updatePosition();
    if (models.length > 6) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }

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

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, models.length]);

  const reasoningCount = (m: ModelCapabilitySpec) =>
    m.supportedThinkingEfforts.filter((e) => e !== "off").length;

  const displayReasoningCount = displayModel ? reasoningCount(displayModel) : 0;

  const popoverNode = open ? (
    <div
      ref={popoverRef}
      id={listboxId}
      role="listbox"
      aria-label={ariaLabel}
      style={popoverStyle}
      className="flex flex-col overflow-hidden rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] shadow-2xl"
    >
      {models.length > 6 ? (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="flex items-center gap-2 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1.5 focus-within:border-[var(--action-primary)]">
            <Search size={13} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("agentWorkbench.agentModelSearchPlaceholder")}
              className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>
        </div>
      ) : null}

      <div className="max-h-[300px] overflow-y-auto p-1.5">
        <button
          type="button"
          role="option"
          aria-selected={isFollowingGlobal}
          onClick={() => {
            onChange("");
            setOpen(false);
          }}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
            isFollowingGlobal
              ? "bg-[var(--action-primary)]/10 ring-1 ring-inset ring-[var(--action-primary)]/25"
              : "hover:bg-[var(--bg-subtle)]"
          }`}
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            {globalModel ? (
              <ModelBrandIcon
                name={globalModel.upstreamName || globalModel.label}
                provider={globalModel.provider}
                size={16}
              />
            ) : (
              <Cpu size={14} className="text-[var(--text-muted)]" aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {t("agentWorkbench.followGlobal")}
                </span>
                <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--text-muted)]">
                  {t("agentWorkbench.agentGlobalBadge")}
                </span>
              </span>
              {isFollowingGlobal ? (
                <Check size={13} className="shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
              ) : null}
            </span>
            <span className="mt-0.5 block truncate text-[10.5px] tabular-nums text-[var(--text-muted)]">
              {globalModel
                ? `${globalModel.label}${
                    globalModel.contextWindow > 0
                      ? ` · ${formatTokenCount(globalModel.contextWindow)}`
                      : ""
                  }`
                : t("agentWorkbench.selectModelPrompt")}
            </span>
          </span>
        </button>

        <div className="my-1.5 border-t border-[var(--border-subtle)]" />

        {filteredModels.length === 0 ? (
          <div className="px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
            {t("agentWorkbench.agentModelNoMatch")}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {filteredModels.map((m) => {
              const selected = value === m.id;
              const thinkCount = reasoningCount(m);
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onChange(m.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? "bg-[var(--action-primary)]/10 ring-1 ring-inset ring-[var(--action-primary)]/25"
                      : "hover:bg-[var(--bg-subtle)]"
                  }`}
                >
                  <ModelBrandIcon
                    name={m.upstreamName || m.label}
                    provider={m.provider}
                    size={16}
                    withTile
                    tileClassName="h-7 w-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        {m.label}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        {m.supportsVision ? (
                          <span
                            className="inline-flex items-center gap-0.5 rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--action-primary)]"
                            title={t("agentWorkbench.visionSupported")}
                          >
                            <Eye size={9} aria-hidden="true" />
                            <span>{t("agentWorkbench.visionSupported")}</span>
                          </span>
                        ) : null}
                        {thinkCount > 0 ? (
                          <span
                            className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-gold-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent-gold-text)]"
                            title={t("agentWorkbench.agentThinkingLevelCount", String(thinkCount))}
                          >
                            <Brain size={9} aria-hidden="true" />
                            <span>{t("agentWorkbench.agentThinkingLevelCount", String(thinkCount))}</span>
                          </span>
                        ) : null}
                        {selected ? (
                          <Check size={13} className="text-[var(--action-primary)]" aria-hidden="true" />
                        ) : null}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[10.5px] tabular-nums text-[var(--text-muted)]">
                      {m.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || models.length === 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-xl border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
          open
            ? "border-[var(--action-primary)] bg-[var(--bg-surface)] ring-2 ring-[var(--focus-ring)]/20"
            : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:border-[var(--border-control)]"
        }`}
      >
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          {displayModel ? (
            <ModelBrandIcon
              name={displayModel.upstreamName || displayModel.label}
              provider={displayModel.provider}
              size={16}
            />
          ) : (
            <Cpu size={14} className="text-[var(--text-muted)]" aria-hidden="true" />
          )}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
              {displayModel
                ? displayModel.label
                : models.length === 0
                  ? t("agentWorkbench.noModelsAvailable")
                  : t("agentWorkbench.followGlobal")}
            </span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                isFollowingGlobal
                  ? "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  : "bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
              }`}
            >
              {isFollowingGlobal
                ? t("agentWorkbench.agentGlobalBadge")
                : lang === "en"
                  ? "Custom"
                  : "独立"}
            </span>
          </span>
          {displayModel ? (
            <span className="mt-0.5 flex items-center gap-2 truncate text-[10.5px] tabular-nums text-[var(--text-muted)]">
              {displayModel.contextWindow > 0 ? (
                <span>
                  {lang === "en"
                    ? `${formatTokenCount(displayModel.contextWindow)} ctx`
                    : `窗口 ${formatTokenCount(displayModel.contextWindow)}`}
                </span>
              ) : null}
              {displayModel.supportsVision ? (
                <span className="inline-flex items-center gap-0.5 text-[var(--text-secondary)]">
                  <Eye size={10} aria-hidden="true" />
                  <span>{t("agentWorkbench.visionSupported")}</span>
                </span>
              ) : null}
              {displayReasoningCount > 0 ? (
                <span className="inline-flex items-center gap-0.5 text-[var(--accent-gold-text)]">
                  <Brain size={10} aria-hidden="true" />
                  <span>
                    {t("agentWorkbench.agentThinkingLevelCount", String(displayReasoningCount))}
                  </span>
                </span>
              ) : null}
            </span>
          ) : null}
        </span>

        <ChevronDown
          size={14}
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
