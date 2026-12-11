import React, { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, AlertCircle, HelpCircle, X } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { useModalOverlay } from "../hooks/useModalOverlay";
import { Button } from "./Button";

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title?: React.ReactNode;
  description?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "warning" | "primary";
  loading?: boolean;
  confirmDisabled?: boolean;
  icon?: React.ReactNode;
  className?: string;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title = "确认操作",
  description,
  confirmText = "确认执行",
  cancelText = "取消",
  variant = "danger",
  loading = false,
  confirmDisabled = false,
  icon,
  className,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);

  useModalOverlay({
    open,
    containerRef: dialogRef,
    initialFocusRef: variant === "danger" || confirmDisabled ? cancelButtonRef : confirmButtonRef,
    onEscape: (e) => {
      if (!loading) {
        e.preventDefault();
        onClose();
      }
    },
  });

  if (!open) return null;

  const getVariantStyles = () => {
    switch (variant) {
      case "danger":
        return {
          iconBg: "bg-[var(--status-danger)]/15 border-[var(--status-danger)]/30 text-[var(--status-danger)]",
          defaultIcon: <AlertTriangle className="w-6 h-6" />,
          buttonVariant: "danger" as const,
        };
      case "warning":
        return {
          iconBg: "bg-[var(--status-warning)]/15 border-[var(--status-warning)]/30 text-[var(--status-warning)]",
          defaultIcon: <AlertCircle className="w-6 h-6" />,
          buttonVariant: "primary" as const,
        };
      case "primary":
      default:
        return {
          iconBg: "bg-[var(--action-primary)]/15 border-[var(--action-primary)]/30 text-[var(--action-primary)]",
          defaultIcon: <HelpCircle className="w-6 h-6" />,
          buttonVariant: "primary" as const,
        };
    }
  };

  const currentStyles = getVariantStyles();

  const dialogContent = (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 select-none overscroll-contain"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 overflow-hidden overscroll-contain bg-[var(--overlay-backdrop)] backdrop-blur-xs inklore-backdrop-enter"
        onClick={() => {
          if (!loading) onClose();
        }}
      />

      {/* Centered Dialog Modal */}
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={cn(
          "inklore-glass-modal inklore-modal-surface relative z-10 w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.28)] p-5 sm:p-6 text-[var(--text-primary)] outline-none",
          className
        )}
      >
        {/* Close Button Top Right */}
        <button
          type="button"
          onClick={onClose}
          disabled={loading}
          aria-label={t("ui.close")}
          title={t("ui.close")}
          className="absolute top-3.5 right-3.5 sm:top-4 sm:right-4 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] rounded-lg p-1.5 transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Dialog Content */}
        <div className="flex flex-col items-center text-center space-y-3.5 pt-2 pb-1">
          {/* Top Icon Badge */}
          <div
            className={cn(
              "w-12 h-12 rounded-2xl border flex items-center justify-center shadow-xs shrink-0",
              currentStyles.iconBg
            )}
          >
            {icon || currentStyles.defaultIcon}
          </div>

          {/* Title & Description */}
          <div className="space-y-2 px-1">
            <h3 id={titleId} className="text-base sm:text-lg font-bold text-[var(--text-primary)] tracking-tight">
              {title}
            </h3>
            {description && (
              <div id={descriptionId} className="text-sm text-[var(--text-secondary)] leading-relaxed max-w-sm">
                {description}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-center gap-2.5 sm:gap-3 pt-5 sm:pt-6 mt-4 border-t border-[var(--border-decorative)]">
          <Button
            ref={cancelButtonRef}
            type="button"
            variant="outline"
            size="md"
            disabled={loading}
            onClick={onClose}
            className="sm:flex-1"
          >
            {cancelText}
          </Button>
          <Button
            ref={confirmButtonRef}
            type="button"
            variant={currentStyles.buttonVariant}
            size="md"
            loading={loading}
            disabled={confirmDisabled}
            onClick={onConfirm}
            className="sm:flex-1"
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialogContent, document.body) : dialogContent;
}
