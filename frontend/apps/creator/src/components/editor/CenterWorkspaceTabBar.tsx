import React from "react";
import {
  Activity,
  BookOpen,
  FileText,
  GitBranch,
  History,
  Image as ImageIcon,
  Layers,
  Network,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { getCenterSelectionKey, type CenterWorkspaceSelection } from "./workspaceSelection";

export interface CenterWorkspaceTabMeta {
  key: string;
  selection: CenterWorkspaceSelection;
  label: string;
  closable: boolean;
  dirty?: boolean;
}

export interface CenterWorkspaceTabBarProps {
  tabs: CenterWorkspaceTabMeta[];
  activeKey: string;
  onSelect: (selection: CenterWorkspaceSelection) => void;
  onClose: (key: string) => void;
  quickActions?: React.ReactNode;
}

function renderTabIcon(kind: CenterWorkspaceSelection["kind"]) {
  const cls = "h-3.5 w-3.5 shrink-0";
  switch (kind) {
    case "chapter":
      return <FileText className={cls} aria-hidden="true" />;
    case "character":
      return <User className={cls} aria-hidden="true" />;
    case "worldview_graph":
    case "relation":
      return <Network className={cls} aria-hidden="true" />;
    case "lore":
    case "book":
      return <BookOpen className={cls} aria-hidden="true" />;
    case "outline_node":
    case "outline_beat":
    case "scene":
    case "clue":
      return <GitBranch className={cls} aria-hidden="true" />;
    case "versions":
      return <History className={cls} aria-hidden="true" />;
    case "pacing_analysis":
      return <Activity className={cls} aria-hidden="true" />;
    case "inspiration":
      return <Sparkles className={cls} aria-hidden="true" />;
    case "media_asset":
      return <ImageIcon className={cls} aria-hidden="true" />;
    case "knowledge_doc":
    default:
      return <Layers className={cls} aria-hidden="true" />;
  }
}

export const CenterWorkspaceTabBar: React.FC<CenterWorkspaceTabBarProps> = ({
  tabs,
  activeKey,
  onSelect,
  onClose,
  quickActions,
}) => {
  const { t } = useTranslation();

  if (tabs.length === 0) return null;

  return (
    <div
      role="tablist"
      aria-label={t("workspaceTabs.ariaLabel")}
      className="flex min-h-[42px] md:min-h-[36px] md:h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5"
    >
      <div className="flex min-w-0 flex-1 snap-x items-center gap-1 overflow-x-auto py-1">
        {tabs.map((tab) => {
          const isActive = tab.key === activeKey;
          return (
            <div
              key={tab.key}
              className={cn(
                "group inline-flex min-h-[34px] md:min-h-0 md:h-7 shrink-0 snap-start items-center gap-1 rounded-lg border px-2 text-xs md:text-[11.5px] transition-colors",
                isActive
                  ? "border-[var(--border-decorative)] bg-[var(--bg-paper)] font-semibold text-[var(--text-primary)] shadow-[0_1px_2px_rgba(20,25,21,0.05)]"
                  : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/65 hover:text-[var(--text-primary)]"
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelect(tab.selection)}
                className="inline-flex min-h-[32px] md:min-h-0 min-w-0 items-center gap-1.5 cursor-pointer"
              >
                <span className={isActive ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"}>
                  {renderTabIcon(tab.selection.kind)}
                </span>
                <span className="max-w-[140px] truncate">{tab.label}</span>
                {tab.dirty ? (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warning)]"
                    title={t("editor.unsaved")}
                  />
                ) : null}
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  aria-label={t("workspaceTabs.closeTab", tab.label)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(tab.key);
                  }}
                  className="ml-0.5 inline-flex h-6 w-6 md:h-4 md:w-4 items-center justify-center rounded text-[var(--text-muted)] opacity-70 transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] hover:opacity-100 cursor-pointer"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {tabs.length > 2 ? (
          <select
            aria-label={t("workspaceTabs.moreTabs", tabs.length)}
            value={activeKey}
            onChange={(e) => {
              const target = tabs.find((item) => item.key === e.target.value);
              if (target) onSelect(target.selection);
            }}
            className="md:hidden h-8 max-w-[118px] truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] outline-none"
          >
            {tabs.map((tab) => (
              <option key={tab.key} value={tab.key}>
                {tab.label}
              </option>
            ))}
          </select>
        ) : null}
        {quickActions}
      </div>
    </div>
  );
};

export { getCenterSelectionKey };
