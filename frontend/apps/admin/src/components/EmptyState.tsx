/**
 * @inklore/admin-console - 通用空数据展示组件
 * 严格遵循 Zero Hardcoding Contract 与 No Emoji Policy
 */

import React from "react";
import { FolderOpen } from "lucide-react";
import { useTranslation } from "@inklore/i18n";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title?: string;
  description?: string;
  action?: React.ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  const { t } = useTranslation();

  return (
    <div className="inklore-glass-card w-full max-w-lg mx-auto flex flex-col items-center justify-center px-8 py-12 text-center space-y-3.5 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-2xl">
      <div className="w-12 h-12 rounded-2xl bg-[var(--action-primary)]/10 border border-[var(--action-primary)]/20 flex items-center justify-center text-[var(--action-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        {icon || <FolderOpen className="w-5 h-5" />}
      </div>
      <div className="space-y-1 max-w-sm">
        <h3 className="text-sm font-semibold text-[var(--text-primary)] tracking-tight">
          {title || t("admin.components.empty_title")}
        </h3>
        <p className="text-xs text-[var(--text-muted)] leading-relaxed">
          {description || t("admin.components.empty_desc")}
        </p>
      </div>
      {action && <div className="pt-2 whitespace-nowrap">{action}</div>}
    </div>
  );
}
