/**
 * @inklore/admin-console - 通用管理端页面标题栏组件
 * 通过 AdminShellContext Portal 无缝接入统一 AppShell 吸顶标题栏，避免双顶栏叠层
 */

import React from "react";
import { createPortal } from "react-dom";
import { useAdminShell } from "./AdminShellContext";

export interface AdminHeaderProps {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}

export function AdminHeader({ title, subtitle, badge, actions }: AdminHeaderProps) {
  const { headerLeftEl, headerActionsEl } = useAdminShell();

  if (!headerLeftEl) {
    return null;
  }

  const leftContent = (
    <div className="min-w-0 whitespace-normal">
      <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
        <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] tracking-tight truncate">
          {title}
        </h2>
        {badge}
      </div>
      {subtitle && (
        <p className="text-xs font-normal text-[var(--text-muted)] truncate mt-0.5 hidden sm:block">
          {subtitle}
        </p>
      )}
    </div>
  );

  return (
    <>
      {createPortal(leftContent, headerLeftEl)}
      {actions && headerActionsEl ? createPortal(actions, headerActionsEl) : null}
    </>
  );
}
