import React from "react";
import { CornerDownRight, X } from "lucide-react";
import type { CatalogDefinition } from "@inklore/contracts";
import { AgentAvatarIcon, ModelBrandIcon, cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { AgentMotionPack, ModelCapabilitySpec } from "../types";
import { AgentMotionIcon } from "./AgentMotionIcons";

export interface AgentSessionTabItem {
  id: string; // "lead" | nodeId
  nodeId?: string;
  parentId?: string | null;
  parentTitle?: string;
  depth?: number;
  title: string;
  definitionKey?: string;
  role?: string;
  nodeKey?: string;
  status?: string;
  modelSpec?: ModelCapabilitySpec | null;
  closable: boolean;
}

export interface AgentSessionTabBarProps {
  tabs: AgentSessionTabItem[];
  activeTabId: string;
  animPack: AgentMotionPack;
  leadDefinition?: CatalogDefinition | null;
  variant?: "bar" | "inline";
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
}

export const AgentSessionTabBar: React.FC<AgentSessionTabBarProps> = ({
  tabs,
  activeTabId,
  animPack,
  leadDefinition,
  variant = "bar",
  onSelectTab,
  onCloseTab,
}) => {
  const { t } = useTranslation();

  if (variant === "bar" && tabs.length <= 1) return null;
  if (tabs.length === 0) return null;

  const parentIds = new Set(
    tabs.map((tab) => tab.parentId).filter((id): id is string => Boolean(id))
  );
  const showExplicitParentBadge = parentIds.size > 1 || tabs.some((tab) => (tab.depth ?? 0) >= 2);

  return (
    <div
      role="tablist"
      aria-label={t("agentWorkbench.sessionTabsLabel")}
      className={cn(
        "flex shrink-0 snap-x items-center gap-1 overflow-x-auto no-scrollbar",
        variant === "inline"
          ? "min-w-0 flex-1 py-0.5"
          : "min-h-[40px] md:min-h-[36px] md:h-9 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3"
      )}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        const depth = tab.depth ?? (tab.id === "lead" ? 0 : 1);
        const isRoot = depth === 0;
        const isRunning =
          tab.status === "running" ||
          tab.status === "retry_wait" ||
          tab.status === "queued" ||
          tab.status === "pending" ||
          tab.status === "ready";
        const isWarn =
          tab.status === "waiting_approval" || tab.status === "waiting_clarification";
        const isFail = tab.status === "failed" || tab.status === "cancelled";

        const tooltip =
          !isRoot && tab.parentTitle ? `${tab.parentTitle} → ${tab.title}` : tab.title;

        return (
          <React.Fragment key={tab.id}>
            {!isRoot ? (
              <span
                aria-hidden="true"
                title={tooltip}
                className={cn(
                  "inline-flex shrink-0 items-center text-[var(--text-muted)]/75",
                  depth >= 2 && "pl-0.5"
                )}
              >
                <CornerDownRight className="h-3 w-3" />
              </span>
            ) : null}
            <div
              className={cn(
                "group inline-flex min-h-[30px] md:min-h-0 md:h-7 shrink-0 snap-start items-center gap-1 rounded-lg border px-2 text-xs md:text-[11px] transition-colors",
                isActive
                  ? "border-[var(--action-primary)]/40 bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-[0_1px_2px_rgba(20,25,21,0.05)]"
                  : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                title={tooltip}
                onClick={() => onSelectTab(tab.id)}
                className="inline-flex min-h-[28px] md:min-h-0 min-w-0 items-center gap-1.5 cursor-pointer"
              >
                <AgentAvatarIcon
                  definitionKey={tab.definitionKey ?? (tab.id === "lead" ? leadDefinition?.definition_key : undefined)}
                  role={tab.role ?? (tab.id === "lead" ? "supervisor" : "subagent")}
                  nodeKey={tab.nodeKey}
                  size={13}
                  animated={isRunning}
                />
                {isRoot && tabs.length > 1 ? (
                  <span className="rounded bg-[var(--action-primary)]/10 px-1 py-px text-[9.5px] font-semibold text-[var(--action-primary)]">
                    主控
                  </span>
                ) : null}
                {!isRoot && showExplicitParentBadge && tab.parentTitle ? (
                  <span className="max-w-[56px] truncate text-[9.5px] font-normal text-[var(--text-muted)]">
                    {tab.parentTitle} ▸
                  </span>
                ) : null}
                <span className={cn("truncate", variant === "inline" ? "max-w-[112px]" : "max-w-[120px]")}>
                  {tab.title}
                </span>
                {tab.modelSpec ? (
                  <ModelBrandIcon
                    name={tab.modelSpec.upstreamName || tab.modelSpec.label}
                    provider={tab.modelSpec.provider}
                    size={10}
                  />
                ) : null}
                {isRunning ? (
                  <AgentMotionIcon kind={tab.status === "retry_wait" ? "retry" : "run"} pack={animPack} />
                ) : isWarn ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warning)]" />
                ) : isFail ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]" />
                ) : null}
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  aria-label={t("agentWorkbench.closeSessionTab", tab.title)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  className="ml-0.5 inline-flex h-6 w-6 md:h-4 md:w-4 items-center justify-center rounded text-[var(--text-muted)] opacity-70 transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] hover:opacity-100 cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};
