import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { useUnsavedGuard } from "../hooks/useUnsavedGuard";
import { useModalOverlay } from "../hooks/useModalOverlay";

export type DrawerSize = "sm" | "md" | "lg" | "xl";

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: DrawerSize;
  dirty?: boolean;
  className?: string;
  "data-testid"?: string;
}

const EXIT_DURATION_MS = 190;
const DISMISS_DISTANCE_PX = 110;
const DISMISS_VELOCITY_PX_PER_MS = 0.45;
const DRAG_START_THRESHOLD_PX = 4;

const DESKTOP_SIZE_CLASSES: Record<DrawerSize, string> = {
  sm: "sm:max-w-[420px]",
  md: "sm:max-w-[540px]",
  lg: "sm:max-w-[660px]",
  xl: "sm:max-w-[820px]",
};

function useIsDesktop(): boolean {
  const getMatches = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 640px)").matches
      : true;

  const [isDesktop, setIsDesktop] = useState<boolean>(getMatches);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(min-width: 640px)");
    const update = () => setIsDesktop(mq.matches);
    update();

    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);

  return isDesktop;
}

interface DragSession {
  pointerId: number;
  startY: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  fromHandle: boolean;
  active: boolean;
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = "md",
  dirty = false,
  className,
  "data-testid": testId,
}: DrawerProps) {
  const { t } = useTranslation();
  const isDesktop = useIsDesktop();
  const titleId = useId();
  const subtitleId = useId();

  const [rendered, setRendered] = useState(open);
  const [exiting, setExiting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapBackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const dragOffsetRef = useRef(0);

  const {
    shake,
    confirmingDiscard,
    attemptClose,
    confirmDiscard,
    cancelDiscard,
  } = useUnsavedGuard({ dirty, onClose });

  const clearExitTimer = useCallback(() => {
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  const clearSnapBackTimer = useCallback(() => {
    if (snapBackTimerRef.current !== null) {
      clearTimeout(snapBackTimerRef.current);
      snapBackTimerRef.current = null;
    }
  }, []);

  const clearPanelDragStyles = useCallback(() => {
    clearSnapBackTimer();
    dragOffsetRef.current = 0;
    const panel = panelRef.current;
    if (panel) {
      panel.style.transform = "";
      panel.style.transition = "";
    }
  }, [clearSnapBackTimer]);

  // Presence lifecycle: stay mounted ~190ms for exit animation
  useEffect(() => {
    if (open) {
      clearExitTimer();
      clearPanelDragStyles();
      setRendered(true);
      setExiting(false);
      setIsDragging(false);
    } else if (rendered) {
      clearPanelDragStyles();
      setExiting(true);
      setIsDragging(false);
      clearExitTimer();
      exitTimerRef.current = setTimeout(() => {
        setRendered(false);
        setExiting(false);
        exitTimerRef.current = null;
      }, EXIT_DURATION_MS);
    }
  }, [open, rendered, clearExitTimer, clearPanelDragStyles]);

  useEffect(() => {
    return () => {
      clearExitTimer();
      clearSnapBackTimer();
    };
  }, [clearExitTimer, clearSnapBackTimer]);

  useModalOverlay({
    open,
    containerRef: panelRef,
    initialFocusRef: panelRef,
    onEscape: (e) => {
      e.stopPropagation();
      e.preventDefault();
      attemptClose();
    },
  });

  // Mobile 1:1 Pointer Events drag-to-dismiss (direct DOM transform, zero React re-render per frame)
  const endDragSession = useCallback(
    (shouldDismiss: boolean) => {
      dragRef.current = null;
      setIsDragging(false);
      if (shouldDismiss) {
        clearPanelDragStyles();
        attemptClose();
        return;
      }

      const hadOffset = dragOffsetRef.current > 0;
      dragOffsetRef.current = 0;
      const panel = panelRef.current;
      if (panel && hadOffset) {
        panel.style.transition = "transform 220ms var(--ease-fluid)";
        panel.style.transform = "translateY(0px)";
        clearSnapBackTimer();
        snapBackTimerRef.current = setTimeout(() => {
          if (panelRef.current) {
            panelRef.current.style.transform = "";
            panelRef.current.style.transition = "";
          }
          snapBackTimerRef.current = null;
        }, 230);
      } else {
        clearPanelDragStyles();
      }
    },
    [attemptClose, clearPanelDragStyles, clearSnapBackTimer]
  );

  useEffect(() => {
    if (!rendered || isDesktop) {
      dragRef.current = null;
      setIsDragging(false);
      clearPanelDragStyles();
      return;
    }

    const handlePointerMove = (e: PointerEvent) => {
      const session = dragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      const dy = e.clientY - session.startY;

      if (!session.active) {
        if (session.fromHandle) {
          if (Math.abs(dy) >= 1) {
            session.active = true;
            setIsDragging(true);
          }
        } else {
          const scrollEl = contentRef.current;
          const atTop = !scrollEl || scrollEl.scrollTop <= 0;
          if (atTop && dy > DRAG_START_THRESHOLD_PX) {
            session.active = true;
            session.startY = e.clientY;
            session.lastY = e.clientY;
            session.lastTime = performance.now();
            setIsDragging(true);
            return;
          }
          if (dy < -DRAG_START_THRESHOLD_PX) {
            dragRef.current = null;
            return;
          }
        }
      }

      if (!session.active) return;

      const now = performance.now();
      const dt = Math.max(1, now - session.lastTime);
      const instantVelocity = (e.clientY - session.lastY) / dt;
      session.velocity = session.velocity * 0.4 + instantVelocity * 0.6;
      session.lastY = e.clientY;
      session.lastTime = now;

      const clampedDy = Math.max(0, e.clientY - session.startY);
      dragOffsetRef.current = clampedDy;
      const panel = panelRef.current;
      if (panel) {
        panel.style.transition = "none";
        panel.style.transform = `translateY(${clampedDy}px)`;
      }
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const session = dragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      if (!session.active) {
        dragRef.current = null;
        return;
      }

      const finalDy = Math.max(0, e.clientY - session.startY);
      const shouldDismiss =
        e.type === "pointerup" &&
        (finalDy > DISMISS_DISTANCE_PX || session.velocity > DISMISS_VELOCITY_PX_PER_MS);

      endDragSession(shouldDismiss);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUpOrCancel);
    window.addEventListener("pointercancel", handlePointerUpOrCancel);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUpOrCancel);
      window.removeEventListener("pointercancel", handlePointerUpOrCancel);
    };
  }, [rendered, isDesktop, endDragSession, clearPanelDragStyles]);

  const startDrag = useCallback(
    (e: React.PointerEvent, fromHandle: boolean) => {
      if (isDesktop || !open || exiting) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (!fromHandle) {
        const scrollEl = contentRef.current;
        if (scrollEl && scrollEl.scrollTop > 0) return;
      }
      clearSnapBackTimer();
      dragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        lastY: e.clientY,
        lastTime: performance.now(),
        velocity: 0,
        fromHandle,
        active: fromHandle,
      };
      if (fromHandle) {
        setIsDragging(true);
      }
    },
    [isDesktop, open, exiting, clearSnapBackTimer]
  );

  if (!rendered) return null;

  const backdropAnimClass = exiting ? "inklore-backdrop-exit" : "inklore-backdrop-enter";

  const panelAnimClass = exiting
    ? isDesktop
      ? "inklore-drawer-exit"
      : "inklore-sheet-exit"
    : shake
      ? "inklore-shake"
      : isDragging
        ? ""
        : isDesktop
          ? "inklore-drawer-enter"
          : "inklore-sheet-enter";

  const drawerContent = (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end overscroll-contain"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      aria-describedby={subtitle ? subtitleId : undefined}
      data-testid={testId}
    >
      {/* Backdrop */}
      <div
        className={cn(
          "fixed inset-0 overflow-hidden overscroll-contain bg-[var(--overlay-backdrop)] backdrop-blur-xs",
          backdropAnimClass
        )}
        onClick={attemptClose}
        aria-hidden="true"
      />

      {/* Drawer / Bottom Sheet Panel */}
      <div
        ref={panelRef}
        tabIndex={-1}
        className={cn(
          "inklore-glass-modal relative z-10 w-full flex flex-col bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.28)] overflow-hidden overscroll-contain focus:outline-none",
          // Mobile Bottom Sheet
          "max-h-[88dvh] rounded-t-2xl border-t border-x",
          // Desktop Right Slide-Over
          "sm:h-full sm:max-h-none sm:rounded-none sm:rounded-l-2xl sm:border-t-0 sm:border-r-0 sm:border-l",
          DESKTOP_SIZE_CLASSES[size],
          panelAnimClass,
          className
        )}
      >
        {/* Mobile Drag Handle */}
        <div
          onPointerDown={(e) => startDrag(e, true)}
          className="sm:hidden flex items-center justify-center pt-2.5 pb-1.5 shrink-0 cursor-grab active:cursor-grabbing touch-none select-none"
          data-drawer-drag-handle="true"
        >
          <span
            aria-hidden="true"
            className="block w-[36px] h-[4px] rounded-full bg-[var(--border-decorative)]"
          />
        </div>

        {/* Header */}
        {(title || subtitle || true) && (
          <div className="flex items-start justify-between gap-3 px-5 sm:px-6 pt-2.5 sm:pt-4 pb-3.5 border-b border-[var(--border-decorative)]/70 shrink-0">
            <div className="min-w-0 flex-1">
              {title && (
                <h2
                  id={titleId}
                  className="text-base font-semibold tracking-tight text-[var(--text-primary)] leading-snug"
                >
                  {title}
                </h2>
              )}
              {subtitle && (
                <p
                  id={subtitleId}
                  className="mt-0.5 text-xs text-[var(--text-muted)] leading-relaxed"
                >
                  {subtitle}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={attemptClose}
              aria-label={t("ui.dismiss")}
              className="min-w-[36px] min-h-[36px] w-9 h-9 -mr-1.5 -mt-1 flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Inline Unsaved Confirm Bar */}
        {confirmingDiscard && (
          <div
            role="alert"
            className="px-5 sm:px-6 py-3 bg-[var(--bg-subtle)] border-b border-[var(--status-warning)]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle
                className="w-4 h-4 text-[var(--status-warning)] shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  {t("ui.unsavedTitle")}
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {t("ui.unsavedDesc")}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={cancelDiscard}
                className="min-h-[32px] px-3 py-1 rounded-lg text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                {t("ui.unsavedKeepEditing")}
              </button>
              <button
                type="button"
                onClick={confirmDiscard}
                className="min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold bg-[var(--status-warning)] text-white hover:opacity-90 transition-opacity cursor-pointer"
              >
                {t("ui.unsavedDiscard")}
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Content */}
        <div
          ref={contentRef}
          onPointerDown={(e) => startDrag(e, false)}
          className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 text-[var(--text-primary)]"
        >
          {children}
        </div>

        {/* Footer */}
        {footer && (
          <div className="flex items-center justify-end gap-2 px-5 sm:px-6 py-3.5 border-t border-[var(--border-decorative)]/70 bg-[var(--bg-subtle)]/50 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(drawerContent, document.body) : drawerContent;
}
