/**
 * @inklore/ui - 统一状态横幅 (StatusBanner)
 * 严格遵循纯净排版与零 Emoji 铁律
 */

import React from "react";
import { X } from "lucide-react";
import {
  StatusSuccessIcon,
  StatusWarningIcon,
  StatusDangerIcon,
  StatusInfoIcon,
} from "@inklore/i18n";

export type BannerTone = "info" | "success" | "warning" | "danger";

export interface StatusBannerProps {
  tone?: BannerTone;
  title?: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  onClose?: () => void;
}

export function StatusBanner({
  tone = "info",
  title,
  children,
  action,
  onClose,
}: StatusBannerProps) {
  const toneConfig = {
    success: {
      border: "border-[var(--status-success)]/35",
      bg: "bg-[var(--status-success)]/8",
      text: "text-[var(--status-success)]",
      icon: <StatusSuccessIcon size={17} />,
    },
    warning: {
      border: "border-[var(--status-warning)]/35",
      bg: "bg-[var(--status-warning)]/8",
      text: "text-[var(--status-warning)]",
      icon: <StatusWarningIcon size={17} />,
    },
    danger: {
      border: "border-[var(--status-danger)]/35",
      bg: "bg-[var(--status-danger)]/8",
      text: "text-[var(--status-danger)]",
      icon: <StatusDangerIcon size={17} />,
    },
    info: {
      border: "border-[var(--status-info)]/35",
      bg: "bg-[var(--status-info)]/8",
      text: "text-[var(--status-info)]",
      icon: <StatusInfoIcon size={17} />,
    },
  }[tone];

  return (
    <div
      role="status"
      className={`status-banner status-banner-${tone} my-2 flex items-center justify-between gap-3 rounded-xl border ${toneConfig.border} ${toneConfig.bg} px-4 py-2.5 text-sm text-[var(--text-primary)]`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className={`${toneConfig.text} flex shrink-0`}>{toneConfig.icon}</span>
        <div className="min-w-0">
          {title && <span className="font-semibold mr-2">{title}</span>}
          <span>{children}</span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {action}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close banner"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}
