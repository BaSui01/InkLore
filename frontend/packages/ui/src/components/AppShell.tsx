/**
 * @inklore/ui - Shared AppShell
 * Resizable desktop sidebar, reorderable navigation pins, 1:1 swipe-to-dismiss mobile drawer,
 * and sticky translucent header shared across Creator and Admin consoles.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  X,
} from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { useModalOverlay } from "../hooks/useModalOverlay";

export interface AppNavItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  badge?: string | number;
  section?: string;
  onPrefetch?: () => void;
}

export interface AppShellProps {
  audience: "creator" | "admin";
  navItems: AppNavItem[];
  activeNavId: string;
  onSelectNav: (id: string) => void;
  brandTitle: React.ReactNode;
  brandSubtitle?: React.ReactNode;
  brandIcon?: React.ReactNode;
  onBrandClick?: () => void;
  navSectionTitle?: string;
  headerTitle: React.ReactNode;
  headerSubtitle?: React.ReactNode;
  headerCenter?: React.ReactNode;
  headerActions?: React.ReactNode;
  sidebarFooter?: React.ReactNode;
  mobileBottomSlot?: React.ReactNode;
  storageKeyPrefix?: string;
  defaultSidebarWidth?: number;
  minSidebarWidth?: number;
  maxSidebarWidth?: number;
  collapsedWidth?: number;
  collapseThreshold?: number;
  reorderable?: boolean;
  children: React.ReactNode;
  mainClassName?: string;
}

export interface AppShellContextValue {
  collapsed: boolean;
  toggleCollapse: () => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sidebarWidth: number;
}

const AppShellContext = createContext<AppShellContextValue>({
  collapsed: false,
  toggleCollapse: () => {},
  mobileNavOpen: false,
  setMobileNavOpen: () => {},
  sidebarWidth: 232,
});

export function useAppShell(): AppShellContextValue {
  return useContext(AppShellContext);
}

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function readStorageItem(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function removeStorageItem(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function reconcileOrder(items: AppNavItem[], storedOrder: string[] | null): AppNavItem[] {
  if (!storedOrder || storedOrder.length === 0) {
    return items;
  }
  const byId = new Map<string, AppNavItem>();
  for (const item of items) {
    byId.set(item.id, item);
  }
  const ordered: AppNavItem[] = [];
  const seen = new Set<string>();
  for (const id of storedOrder) {
    const match = byId.get(id);
    if (match && !seen.has(id)) {
      ordered.push(match);
      seen.add(id);
    }
  }
  for (const item of items) {
    if (!seen.has(item.id)) {
      ordered.push(item);
      seen.add(item.id);
    }
  }
  return ordered;
}

interface DragReorderState {
  dragId: string;
  dragIndex: number;
  targetIndex: number;
  deltaY: number;
  itemHeight: number;
}

export function AppShell({
  audience,
  navItems,
  activeNavId,
  onSelectNav,
  brandTitle,
  brandSubtitle,
  brandIcon,
  onBrandClick,
  navSectionTitle,
  headerTitle,
  headerSubtitle,
  headerCenter,
  headerActions,
  sidebarFooter,
  mobileBottomSlot,
  storageKeyPrefix,
  defaultSidebarWidth = 232,
  minSidebarWidth = 180,
  maxSidebarWidth = 360,
  collapsedWidth = 68,
  collapseThreshold = 140,
  reorderable = true,
  children,
  mainClassName,
}: AppShellProps) {
  const { t } = useTranslation();

  const keyPrefix = storageKeyPrefix ?? `inklore_${audience}_shell`;
  const widthStorageKey = `${keyPrefix}_sidebar_width`;
  const collapsedStorageKey = `${keyPrefix}_sidebar_collapsed`;
  const orderStorageKey = `${keyPrefix}_nav_order`;

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = readStorageItem(widthStorageKey);
    if (saved !== null) {
      const parsed = Number(saved);
      if (Number.isFinite(parsed)) {
        return clampWidth(Math.round(parsed), minSidebarWidth, maxSidebarWidth);
      }
    }
    return clampWidth(defaultSidebarWidth, minSidebarWidth, maxSidebarWidth);
  });

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    const saved = readStorageItem(collapsedStorageKey);
    if (saved !== null) {
      return saved === "true";
    }
    if (typeof window !== "undefined") {
      return window.innerWidth < 1024;
    }
    return false;
  });

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [resizePillTop, setResizePillTop] = useState<number | null>(null);

  const [storedOrder, setStoredOrder] = useState<string[] | null>(() => {
    const saved = readStorageItem(orderStorageKey);
    if (!saved) return null;
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === "string")) {
        return parsed;
      }
    } catch {
      // Ignore malformed stored order
    }
    return null;
  });

  const [reorderMode, setReorderMode] = useState(false);
  const [dragState, setDragState] = useState<DragReorderState | null>(null);

  const mainId = useId();
  const sidebarRef = useRef<HTMLElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerBackdropRef = useRef<HTMLDivElement | null>(null);
  const navRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const navButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const suppressClickRef = useRef(false);

  const orderedNavItems = useMemo(
    () => (reorderable ? reconcileOrder(navItems, storedOrder) : navItems),
    [navItems, storedOrder, reorderable]
  );

  const isCustomOrder = useMemo(() => {
    if (!reorderable || !storedOrder || orderedNavItems.length !== navItems.length) {
      return false;
    }
    return orderedNavItems.some((item, idx) => item.id !== navItems[idx]?.id);
  }, [reorderable, storedOrder, orderedNavItems, navItems]);

  const toggleCollapse = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      writeStorageItem(collapsedStorageKey, String(next));
      return next;
    });
  }, [collapsedStorageKey]);

  const commitOrder = useCallback(
    (nextItems: AppNavItem[]) => {
      const ids = nextItems.map((item) => item.id);
      setStoredOrder(ids);
      writeStorageItem(orderStorageKey, JSON.stringify(ids));
    },
    [orderStorageKey]
  );

  const handleResetOrder = useCallback(() => {
    setStoredOrder(null);
    removeStorageItem(orderStorageKey);
  }, [orderStorageKey]);

  const moveItemBy = useCallback(
    (index: number, delta: -1 | 1) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= orderedNavItems.length) return;
      const next = [...orderedNavItems];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      commitOrder(next);
      const movedId = moved.id;
      requestAnimationFrame(() => {
        navButtonRefs.current[movedId]?.focus();
      });
    },
    [orderedNavItems, commitOrder]
  );

  // Close mobile drawer when viewport expands >= 768px
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 768) {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useModalOverlay({
    open: mobileNavOpen,
    containerRef: drawerRef,
    initialFocusRef: drawerRef,
    onEscape: (e) => {
      e.preventDefault();
      setMobileNavOpen(false);
    },
  });

  // Reset inline swipe styles whenever mobile drawer opens/closes
  useEffect(() => {
    if (!mobileNavOpen) {
      if (drawerRef.current) {
        drawerRef.current.style.transform = "";
        drawerRef.current.style.transition = "";
      }
      if (drawerBackdropRef.current) {
        drawerBackdropRef.current.style.opacity = "";
      }
    }
  }, [mobileNavOpen]);

  // Desktop sidebar splitter pointer drag
  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const sidebarEl = sidebarRef.current;
      if (!sidebarEl) return;

      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = "none";
      setIsResizing(true);

      const updatePillPosition = (clientY: number) => {
        const rect = sidebarEl.getBoundingClientRect();
        const relY = Math.min(Math.max(48, clientY - rect.top), Math.max(48, rect.height - 48));
        setResizePillTop(relY);
      };
      updatePillPosition(e.clientY);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = sidebarEl.getBoundingClientRect();
        const rawWidth = moveEvent.clientX - rect.left;
        updatePillPosition(moveEvent.clientY);

        if (rawWidth < collapseThreshold) {
          setCollapsed(true);
          writeStorageItem(collapsedStorageKey, "true");
        } else {
          const nextWidth = clampWidth(Math.round(rawWidth), minSidebarWidth, maxSidebarWidth);
          setCollapsed(false);
          setSidebarWidth(nextWidth);
          writeStorageItem(collapsedStorageKey, "false");
          writeStorageItem(widthStorageKey, String(nextWidth));
        }
      };

      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
        setIsResizing(false);
        setResizePillTop(null);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [collapseThreshold, collapsedStorageKey, maxSidebarWidth, minSidebarWidth, widthStorageKey]
  );

  const handleSplitterDoubleClick = useCallback(() => {
    const resetWidth = clampWidth(defaultSidebarWidth, minSidebarWidth, maxSidebarWidth);
    setCollapsed(false);
    setSidebarWidth(resetWidth);
    writeStorageItem(collapsedStorageKey, "false");
    writeStorageItem(widthStorageKey, String(resetWidth));
  }, [collapsedStorageKey, defaultSidebarWidth, maxSidebarWidth, minSidebarWidth, widthStorageKey]);

  const handleSplitterKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (!collapsed) {
          const next = sidebarWidth - 16;
          if (next < collapseThreshold) {
            setCollapsed(true);
            writeStorageItem(collapsedStorageKey, "true");
          } else {
            const clamped = clampWidth(next, minSidebarWidth, maxSidebarWidth);
            setSidebarWidth(clamped);
            writeStorageItem(widthStorageKey, String(clamped));
          }
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (collapsed) {
          setCollapsed(false);
          writeStorageItem(collapsedStorageKey, "false");
        } else {
          const clamped = clampWidth(sidebarWidth + 16, minSidebarWidth, maxSidebarWidth);
          setSidebarWidth(clamped);
          writeStorageItem(widthStorageKey, String(clamped));
        }
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleSplitterDoubleClick();
      }
    },
    [
      collapsed,
      collapseThreshold,
      collapsedStorageKey,
      handleSplitterDoubleClick,
      maxSidebarWidth,
      minSidebarWidth,
      sidebarWidth,
      widthStorageKey,
    ]
  );

  // Pointer drag reorder on nav GripVertical handle
  const handleDragHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, index: number, itemId: string) => {
      if (!reorderable || e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();

      const startY = e.clientY;
      const itemSnapshots = orderedNavItems.map((item) => {
        const el = navRowRefs.current[item.id];
        const rect = el?.getBoundingClientRect();
        return {
          id: item.id,
          top: rect?.top ?? 0,
          height: rect?.height ?? 40,
          mid: rect ? rect.top + rect.height / 2 : 0,
        };
      });

      const draggedHeight = itemSnapshots[index]?.height ?? 40;
      const gapEstimate =
        itemSnapshots.length > 1 && index < itemSnapshots.length - 1
          ? Math.max(0, itemSnapshots[index + 1].top - (itemSnapshots[index].top + draggedHeight))
          : 4;

      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = "none";

      let latestTargetIndex = index;
      let movedEnough = false;

      setDragState({
        dragId: itemId,
        dragIndex: index,
        targetIndex: index,
        deltaY: 0,
        itemHeight: draggedHeight + gapEstimate,
      });

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaY = moveEvent.clientY - startY;
        if (Math.abs(deltaY) > 3) {
          movedEnough = true;
        }
        const draggedCenter = itemSnapshots[index].mid + deltaY;

        let nextTarget = index;
        for (let i = 0; i < itemSnapshots.length; i++) {
          if (i < index && draggedCenter < itemSnapshots[i].mid) {
            nextTarget = i;
            break;
          }
          if (i > index && draggedCenter > itemSnapshots[i].mid) {
            nextTarget = i;
          }
        }

        latestTargetIndex = nextTarget;
        setDragState({
          dragId: itemId,
          dragIndex: index,
          targetIndex: nextTarget,
          deltaY,
          itemHeight: draggedHeight + gapEstimate,
        });
      };

      const finishDrag = () => {
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);

        if (movedEnough) {
          suppressClickRef.current = true;
          requestAnimationFrame(() => {
            suppressClickRef.current = false;
          });
        }

        if (latestTargetIndex !== index) {
          const next = [...orderedNavItems];
          const [moved] = next.splice(index, 1);
          next.splice(latestTargetIndex, 0, moved);
          commitOrder(next);
        }
        setDragState(null);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", finishDrag);
      window.addEventListener("pointercancel", finishDrag);
    },
    [orderedNavItems, commitOrder, reorderable]
  );

  // Mobile drawer 1:1 touch pointer swipe-left-to-dismiss
  const swipeSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    axis: "x" | "y" | null;
    lastOffsetX: number;
  } | null>(null);

  const handleDrawerPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    swipeSessionRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      axis: null,
      lastOffsetX: 0,
    };
  }, []);

  const handleDrawerPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const session = swipeSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;

    const dx = e.clientX - session.startX;
    const dy = e.clientY - session.startY;

    if (session.axis === null) {
      if (Math.hypot(dx, dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.15 && dx < 0) {
        session.axis = "x";
        if (drawerRef.current) {
          drawerRef.current.style.transition = "none";
        }
      } else {
        session.axis = "y";
        return;
      }
    }

    if (session.axis === "x") {
      const clampedOffset = Math.min(0, dx);
      session.lastOffsetX = clampedOffset;
      const drawerEl = drawerRef.current;
      if (drawerEl) {
        drawerEl.style.transform = `translateX(${clampedOffset}px)`;
        const backdropEl = drawerBackdropRef.current;
        if (backdropEl) {
          const progress = Math.max(0, 1 - Math.abs(clampedOffset) / Math.max(1, drawerEl.offsetWidth));
          backdropEl.style.opacity = String(progress);
        }
      }
    }
  }, []);

  const handleDrawerPointerEnd = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const session = swipeSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    swipeSessionRef.current = null;

    const drawerEl = drawerRef.current;
    const backdropEl = drawerBackdropRef.current;

    if (session.axis !== "x") {
      if (drawerEl) {
        drawerEl.style.transition = "";
        drawerEl.style.transform = "";
      }
      if (backdropEl) {
        backdropEl.style.opacity = "";
      }
      return;
    }

    const drawerWidth = drawerEl?.getBoundingClientRect().width ?? 272;
    const elapsed = Math.max(1, performance.now() - session.startTime);
    const velocityX = session.lastOffsetX / elapsed; // px per ms (negative = left)
    const shouldDismiss =
      Math.abs(session.lastOffsetX) > drawerWidth * 0.35 || velocityX < -0.45;

    if (drawerEl) {
      drawerEl.style.transition = "";
      drawerEl.style.transform = "";
    }
    if (backdropEl) {
      backdropEl.style.opacity = "";
    }

    if (shouldDismiss) {
      setMobileNavOpen(false);
    }
  }, []);

  const handleSelectItem = useCallback(
    (id: string) => {
      if (suppressClickRef.current) return;
      onSelectNav(id);
      setMobileNavOpen(false);
    },
    [onSelectNav]
  );

  const effectiveDesktopWidth = collapsed ? collapsedWidth : sidebarWidth;

  const contextValue = useMemo<AppShellContextValue>(
    () => ({
      collapsed,
      toggleCollapse,
      mobileNavOpen,
      setMobileNavOpen,
      sidebarWidth: effectiveDesktopWidth,
    }),
    [collapsed, toggleCollapse, mobileNavOpen, effectiveDesktopWidth]
  );

  const renderSidebarBody = (isCompact: boolean, isMobileDrawer: boolean) => {
    const showReorderControls = !isCompact && !isMobileDrawer && reorderable;

    return (
      <>
        {/* Brand Header */}
        <div
          className={cn(
            "h-14 flex items-center border-b border-[var(--border-subtle)] shrink-0",
            isCompact ? "justify-center px-2" : "px-3.5 gap-2.5 justify-between"
          )}
        >
          {onBrandClick ? (
            <button
              type="button"
              onClick={() => {
                onBrandClick();
                if (isMobileDrawer) setMobileNavOpen(false);
              }}
              className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-lg p-1 -ml-1"
            >
              {brandIcon && (
                <span className="shrink-0 transition-transform duration-150 group-hover:scale-[1.03]">
                  {brandIcon}
                </span>
              )}
              {!isCompact && (
                <span className="min-w-0 flex-1">
                  <span className="font-bold text-sm text-[var(--text-primary)] truncate block leading-tight">
                    {brandTitle}
                  </span>
                  {brandSubtitle && (
                    <span className="text-[11px] text-[var(--text-muted)] truncate block leading-tight mt-0.5">
                      {brandSubtitle}
                    </span>
                  )}
                </span>
              )}
            </button>
          ) : (
            <div className="flex items-center gap-2.5 min-w-0">
              {brandIcon && <span className="shrink-0">{brandIcon}</span>}
              {!isCompact && (
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-sm text-[var(--text-primary)] truncate leading-tight">
                    {brandTitle}
                  </div>
                  {brandSubtitle && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                      {brandSubtitle}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label={t("ui.navMenuClose")}
              title={t("ui.navMenuClose")}
              className="w-11 h-11 min-w-[44px] min-h-[44px] -mr-1.5 inline-flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="w-5 h-5" />
            </button>
          ) : (
            !isCompact && (
              <button
                type="button"
                onClick={toggleCollapse}
                aria-label={t("ui.navCollapse")}
                title={t("ui.navCollapse")}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )
          )}
        </div>

        {/* Navigation Links */}
        <nav
          aria-label={navSectionTitle || (typeof brandTitle === "string" ? brandTitle : audience)}
          className={cn(
            "flex-1 py-3 overflow-y-auto overflow-x-hidden space-y-1",
            isCompact ? "px-2" : "px-2.5"
          )}
        >
          {!isCompact && (navSectionTitle || showReorderControls) && (
            <div className="flex items-center justify-between gap-1.5 px-2 pb-1.5 min-h-6">
              {navSectionTitle ? (
                <span className="text-[11px] font-medium text-[var(--text-muted)] tracking-wider truncate">
                  {navSectionTitle}
                </span>
              ) : (
                <span />
              )}

              {showReorderControls && orderedNavItems.length > 1 && (
                <div className="flex items-center gap-1 shrink-0">
                  {isCustomOrder && (
                    <button
                      type="button"
                      onClick={handleResetOrder}
                      title={t("ui.navReorderReset")}
                      aria-label={t("ui.navReorderReset")}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{t("ui.navReorderReset")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setReorderMode((prev) => !prev)}
                    title={reorderMode ? t("ui.navReorderDone") : t("ui.navReorderStart")}
                    aria-label={reorderMode ? t("ui.navReorderDone") : t("ui.navReorderStart")}
                    aria-pressed={reorderMode}
                    className={cn(
                      "inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium transition-colors cursor-pointer",
                      reorderMode
                        ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                    )}
                  >
                    {reorderMode ? (
                      <>
                        <Check className="w-3 h-3" />
                        <span>{t("ui.navReorderDone")}</span>
                      </>
                    ) : (
                      <>
                        <ArrowUpDown className="w-3 h-3" />
                        <span>{t("ui.navReorderStart")}</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {orderedNavItems.map((item, index) => {
            const active = item.id === activeNavId;
            const prevSection = index > 0 ? orderedNavItems[index - 1]?.section : undefined;
            const showSectionHeader =
              !isCompact &&
              !isCustomOrder &&
              !dragState &&
              item.section &&
              item.section !== prevSection;

            let rowTransform: string | undefined;
            let isDragged = false;
            if (!isMobileDrawer && dragState) {
              if (dragState.dragIndex === index) {
                isDragged = true;
                rowTransform = `translateY(${dragState.deltaY}px) scale(1.01)`;
              } else if (
                dragState.dragIndex < dragState.targetIndex &&
                index > dragState.dragIndex &&
                index <= dragState.targetIndex
              ) {
                rowTransform = `translateY(-${dragState.itemHeight}px)`;
              } else if (
                dragState.dragIndex > dragState.targetIndex &&
                index >= dragState.targetIndex &&
                index < dragState.dragIndex
              ) {
                rowTransform = `translateY(${dragState.itemHeight}px)`;
              }
            }

            return (
              <React.Fragment key={item.id}>
                {showSectionHeader && (
                  <div className="px-2.5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {item.section}
                  </div>
                )}
                <div
                  ref={(el) => {
                    if (!isMobileDrawer) {
                      navRowRefs.current[item.id] = el;
                    }
                  }}
                  style={{
                    transform: rowTransform,
                    transition: isDragged
                      ? "box-shadow 150ms ease, background-color 150ms ease"
                      : dragState
                      ? "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)"
                      : undefined,
                  }}
                  className={cn(
                    "group relative flex items-center rounded-xl",
                    isDragged &&
                      "z-20 bg-[var(--bg-paper)] shadow-md ring-1 ring-[var(--action-primary)]/30"
                  )}
                >
                  {showReorderControls && (
                    <button
                      type="button"
                      tabIndex={reorderMode ? 0 : -1}
                      aria-hidden={!reorderMode || undefined}
                      onPointerDown={(e) => handleDragHandlePointerDown(e, index, item.id)}
                      aria-label={t("ui.navReorderStart")}
                      title={t("ui.navReorderStart")}
                      className={cn(
                        "shrink-0 flex items-center justify-center w-5 h-7 -ml-0.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] touch-none cursor-grab active:cursor-grabbing transition-opacity",
                        reorderMode
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      )}
                    >
                      <GripVertical className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <button
                    ref={(el) => {
                      if (!isMobileDrawer) {
                        navButtonRefs.current[item.id] = el;
                      }
                    }}
                    type="button"
                    onClick={() => handleSelectItem(item.id)}
                    onMouseEnter={() => item.onPrefetch?.()}
                    onFocus={() => item.onPrefetch?.()}
                    onKeyDown={(e) => {
                      if (!showReorderControls) return;
                      if (e.altKey && e.key === "ArrowUp") {
                        e.preventDefault();
                        moveItemBy(index, -1);
                      } else if (e.altKey && e.key === "ArrowDown") {
                        e.preventDefault();
                        moveItemBy(index, 1);
                      }
                    }}
                    title={isCompact ? item.label : undefined}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex-1 min-w-0 flex items-center rounded-xl text-[13px] transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                      isCompact
                        ? "justify-center py-2.5 px-0 relative"
                        : isMobileDrawer
                        ? "gap-2.5 px-3 min-h-[44px] py-2"
                        : "gap-2.5 px-2.5 py-2",
                      active
                        ? "bg-[var(--action-primary)]/12 border border-[var(--action-primary)]/28 text-[var(--text-primary)] font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] font-medium"
                    )}
                  >
                    <span
                      className={cn(
                        "shrink-0 transition-colors",
                        active ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"
                      )}
                    >
                      {item.icon}
                    </span>

                    {!isCompact && (
                      <span className="truncate flex-1 text-left">{item.label}</span>
                    )}

                    {!isCompact && item.badge !== undefined && item.badge !== "" && (
                      <span
                        className={cn(
                          "shrink-0 px-1.5 py-0.5 rounded-md text-[11px] font-mono tabular-nums leading-none",
                          active
                            ? "bg-[var(--action-primary)]/15 text-[var(--action-primary)]"
                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        )}
                      >
                        {item.badge}
                      </span>
                    )}

                    {isCompact && item.badge !== undefined && item.badge !== "" && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--action-primary)]"
                      />
                    )}
                  </button>

                  {showReorderControls && reorderMode && (
                    <div className="flex items-center gap-0.5 pl-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveItemBy(index, -1)}
                        disabled={index === 0}
                        aria-label={t("ui.navMoveUp")}
                        title={t("ui.navMoveUp")}
                        className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItemBy(index, 1)}
                        disabled={index === orderedNavItems.length - 1}
                        aria-label={t("ui.navMoveDown")}
                        title={t("ui.navMoveDown")}
                        className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          })}
        </nav>

        {/* Footer & Compact Expand Trigger */}
        {(sidebarFooter || (isCompact && !isMobileDrawer)) && (
          <div
            className={cn(
              "border-t border-[var(--border-subtle)] shrink-0",
              isCompact ? "p-2 space-y-1.5" : "p-3 space-y-2"
            )}
          >
            {isCompact && !isMobileDrawer && (
              <button
                type="button"
                onClick={toggleCollapse}
                aria-label={t("ui.navExpand")}
                title={t("ui.navExpand")}
                className="w-full p-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            {sidebarFooter}
          </div>
        )}
      </>
    );
  };

  return (
    <AppShellContext.Provider value={contextValue}>
      <a
        href={`#${mainId}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[120] focus:px-3.5 focus:py-2 focus:rounded-xl focus:bg-[var(--action-primary)] focus:text-[var(--action-on-primary)] focus:text-xs focus:font-semibold focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
      >
        {t("ui.skipToContent")}
      </a>
      <div
        data-audience={audience}
        className="inklore-glass-canvas min-h-dvh w-full flex bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      >
        {/* Desktop Resizable Sidebar (>=768px) */}
        <aside
          ref={sidebarRef}
          style={{ width: `${effectiveDesktopWidth}px` }}
          className={cn(
            "inklore-glass-sidebar hidden md:flex flex-col shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-decorative)] select-none sticky top-0 h-dvh",
            isResizing ? "z-40 transition-none" : "z-20 transition-[width] duration-200 ease-out"
          )}
        >
          {renderSidebarBody(collapsed, false)}

          {/* 8px Right-Edge Splitter */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("ui.navResizeHint")}
            aria-valuemin={collapsedWidth}
            aria-valuemax={maxSidebarWidth}
            aria-valuenow={effectiveDesktopWidth}
            title={t("ui.navResizeHint")}
            tabIndex={0}
            onPointerDown={handleSplitterPointerDown}
            onDoubleClick={handleSplitterDoubleClick}
            onKeyDown={handleSplitterKeyDown}
            className={cn(
              "group/splitter absolute top-0 bottom-0 -right-1 w-2 z-30 cursor-col-resize flex items-center justify-center focus-visible:outline-none"
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "w-[2px] h-full transition-colors duration-150",
                isResizing
                  ? "bg-[var(--action-primary)]"
                  : "bg-transparent group-hover/splitter:bg-[var(--action-primary)] group-focus-visible/splitter:bg-[var(--action-primary)]"
              )}
            />
          </div>

          {/* Monospace Width Pill While Dragging */}
          {isResizing && (
            <div
              aria-live="polite"
              style={{ top: resizePillTop !== null ? `${resizePillTop}px` : "50%" }}
              className="absolute left-full ml-2 -translate-y-1/2 z-40 px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-control)] text-[var(--text-primary)] font-mono text-[11px] font-semibold tabular-nums shadow-md pointer-events-none whitespace-nowrap"
            >
              {effectiveDesktopWidth}px
            </div>
          )}
        </aside>

        {/* Mobile Drawer (<768px) */}
        {mobileNavOpen &&
          (() => {
            const mobileDrawer = (
              <div
                className="fixed inset-0 z-50 flex md:hidden overscroll-contain"
                role="dialog"
                aria-modal="true"
                aria-label={navSectionTitle || t("ui.navMenuOpen")}
              >
                <div
                  ref={drawerBackdropRef}
                  className="fixed inset-0 overflow-hidden overscroll-contain bg-[var(--overlay-backdrop)] backdrop-blur-xs transition-opacity"
                  onClick={() => setMobileNavOpen(false)}
                  aria-hidden="true"
                />
                <aside
                  ref={drawerRef}
                  tabIndex={-1}
                  onPointerDown={handleDrawerPointerDown}
                  onPointerMove={handleDrawerPointerMove}
                  onPointerUp={handleDrawerPointerEnd}
                  onPointerCancel={handleDrawerPointerEnd}
                  style={{
                    transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                  className="inklore-glass-sidebar relative z-10 w-72 max-w-[84vw] h-full bg-[var(--bg-surface)] border-r border-[var(--border-decorative)] flex flex-col shadow-2xl select-none touch-pan-y overscroll-contain focus:outline-none"
                >
                  {renderSidebarBody(false, true)}
                </aside>
              </div>
            );
            return typeof document !== "undefined"
              ? createPortal(mobileDrawer, document.body)
              : mobileDrawer;
          })()}

        {/* Main Viewport Column */}
        <div className="flex-1 min-w-0 flex flex-col min-h-dvh">
          {/* Sticky Translucent Header */}
          <header className="inklore-glass inklore-glass-header sticky top-0 z-30 min-h-[60px] px-4 sm:px-6 py-2.5 bg-[var(--bg-surface)]/85 backdrop-blur-md border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label={t("ui.navMenuOpen")}
                aria-expanded={mobileNavOpen}
                title={t("ui.navMenuOpen")}
                className="md:hidden w-11 h-11 min-w-[44px] min-h-[44px] -ml-1.5 inline-flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <div className="text-base font-semibold text-[var(--text-primary)] truncate leading-snug">
                  {headerTitle}
                </div>
                {headerSubtitle && (
                  <div className="text-xs text-[var(--text-muted)] truncate leading-tight">
                    {headerSubtitle}
                  </div>
                )}
              </div>
            </div>

            {headerCenter && (
              <div className="hidden lg:flex items-center justify-center flex-1 min-w-0 px-2">
                {headerCenter}
              </div>
            )}

            {headerActions && (
              <div className="flex items-center gap-2 shrink-0">{headerActions}</div>
            )}
          </header>

          {/* Main Content */}
          <main
            id={mainId}
            tabIndex={-1}
            className={cn("flex-1 min-w-0 flex flex-col focus:outline-none", mainClassName)}
          >
            {children}
          </main>

          {/* Optional Mobile Bottom Slot */}
          {mobileBottomSlot && (
            <div className="md:hidden sticky bottom-0 z-20 shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md">
              {mobileBottomSlot}
            </div>
          )}
        </div>
      </div>
    </AppShellContext.Provider>
  );
}
