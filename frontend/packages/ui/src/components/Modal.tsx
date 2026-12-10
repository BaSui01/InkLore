import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { Button } from "./Button";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode | ((actions: { requestClose: () => void }) => React.ReactNode);
  maxWidth?: "sm" | "md" | "lg" | "xl" | "2xl" | "4xl";
  className?: string;
  dirty?: boolean;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidth = "md",
  className,
  dirty = false,
}: ModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [shaking, setShaking] = useState(false);

  const triggerShake = useCallback(() => {
    setShaking(false);
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    window.requestAnimationFrame(() => {
      setShaking(true);
      shakeTimerRef.current = window.setTimeout(() => {
        setShaking(false);
        shakeTimerRef.current = null;
      }, 260);
    });
  }, []);

  const requestClose = useCallback(() => {
    if (dirty) {
      setConfirmDiscard(true);
      triggerShake();
      return;
    }
    onClose();
  }, [dirty, onClose, triggerShake]);

  useEffect(() => {
    if (!dirty) {
      setConfirmDiscard(false);
    }
  }, [dirty]);

  // Handle mount/unmount with exit animation
  useEffect(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }

    if (open) {
      setRendered(true);
      setClosing(false);
      setConfirmDiscard(false);
      return;
    }

    if (rendered) {
      setClosing(true);
      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      exitTimerRef.current = window.setTimeout(
        () => {
          setRendered(false);
          setClosing(false);
          exitTimerRef.current = null;
        },
        reducedMotion ? 100 : 190
      );
    }
  }, [open, rendered]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
      if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    };
  }, []);

  // Focus capture & restoration on close
  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;

      const raf = window.requestAnimationFrame(() => {
        const dialogEl = dialogRef.current;
        if (!dialogEl) return;
        if (dialogEl.contains(document.activeElement)) return;
        const firstFocusable = dialogEl.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (firstFocusable) {
          firstFocusable.focus();
        } else {
          dialogEl.focus();
        }
      });

      return () => {
        window.cancelAnimationFrame(raf);
      };
    }

    if (previousFocusRef.current && previousFocusRef.current.isConnected) {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [open]);

  // Keyboard handling (Escape + Focus Trap)
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
        return;
      }

      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);

        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, requestClose]);

  if (!rendered) return null;

  const maxWidths = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
    "2xl": "max-w-2xl",
    "4xl": "max-w-4xl",
  };

  const modalContent = (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4",
        closing && "pointer-events-none"
      )}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
    >
      {/* Backdrop */}
      <div
        className={cn(
          "fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs",
          closing ? "inklore-backdrop-exit opacity-0 transition-opacity duration-[190ms]" : "inklore-backdrop-enter"
        )}
        onClick={requestClose}
      />
      {/* Modal Dialog */}
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={cn(
          "inklore-glass-modal relative z-10 w-full bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.28)] overflow-hidden flex flex-col max-h-[90dvh] text-[var(--text-primary)] outline-none",
          closing
            ? "opacity-0 translate-y-1.5 scale-[0.985] transition-[opacity,transform] duration-[190ms] ease-[var(--ease-exit)] motion-reduce:translate-y-0 motion-reduce:scale-100"
            : "inklore-modal-surface",
          shaking && "inklore-shake",
          maxWidths[maxWidth],
          className
        )}
      >
        {(title || subtitle) && (
          <div className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-[var(--border-subtle)] shrink-0">
            <div className="min-w-0 flex-1">
              {title && (
                <div
                  id={titleId}
                  className="font-semibold text-[var(--text-primary)] text-base tracking-tight min-w-0"
                >
                  {title}
                </div>
              )}
              {subtitle && (
                <div className="text-xs text-[var(--text-muted)] mt-0.5 truncate">
                  {subtitle}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label={t("ui.close")}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] rounded-lg p-1.5 transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="px-4 py-3.5 sm:px-6 sm:py-4 overflow-y-auto flex-1 text-[var(--text-primary)]">
          {children}
        </div>

        {confirmDiscard && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-6 border-t border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 text-xs sm:text-sm shrink-0"
          >
            <div className="flex items-center gap-2 text-[var(--status-warning)] font-medium min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{t("ui.unsavedTitle")}</span>
            </div>
            <div className="flex items-center gap-2 ml-auto">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmDiscard(false)}
              >
                {t("ui.unsavedKeepEditing")}
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
              >
                {t("ui.unsavedDiscard")}
              </Button>
            </div>
          </div>
        )}

        {footer && (
          <div className="flex items-center justify-end gap-2 px-4 py-3 sm:px-6 sm:py-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 shrink-0">
            {typeof footer === "function" ? footer({ requestClose }) : footer}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
}
