/**
 * @inklore/ui - Shared FilterToolbar
 * IME-aware search with `/` shortcut, theme-synced FilterPopover (desktop menu / mobile bottom sheet),
 * active filter chips bar, sliding view mode toggle, and action slot.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Loader2, RotateCcw, Search, X } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { useImeComposition } from "../utils/ime";
import { usePopoverPresence } from "../hooks/usePopoverPresence";

export interface FilterOption {
  label: string;
  value: string;
  count?: number;
  icon?: React.ReactNode;
}

export interface FilterItem {
  id: string;
  label?: string;
  value: string;
  options: FilterOption[];
  onChange: (val: string) => void;
  multiple?: boolean;
  values?: string[];
  onChangeMultiple?: (vals: string[]) => void;
  searchable?: boolean;
  ariaLabel?: string;
}

export interface FilterViewOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
}

export interface FilterToolbarProps {
  searchQuery: string;
  onSearchChange: (val: string) => void;
  searchPlaceholder?: string;
  searching?: boolean;
  shortcutKey?: string;
  filters?: FilterItem[];
  onReset?: () => void;
  showReset?: boolean;
  viewOptions?: FilterViewOption[];
  viewMode?: string;
  onViewModeChange?: (mode: string) => void;
  actions?: React.ReactNode;
  className?: string;
}

function getResetValue(filter: FilterItem): string {
  if (filter.options.some((o) => o.value === "all")) return "all";
  if (filter.options.some((o) => o.value === "")) return "";
  return "all";
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

interface FilterPopoverProps {
  filter: FilterItem;
}

function getIsDesktopViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(min-width: 640px)").matches;
}

function FilterPopover({ filter }: FilterPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [optionQuery, setOptionQuery] = useState("");
  const [isDesktop, setIsDesktop] = useState<boolean>(getIsDesktopViewport);
  const [placement, setPlacement] = useState<{ align: "left" | "right"; openUpward: boolean }>({
    align: "left",
    openUpward: false,
  });
  const [desktopCoords, setDesktopCoords] = useState<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    minWidth: number;
    maxHeight: number;
    align: "left" | "right";
    openUpward: boolean;
  } | null>(null);
  const popover = usePopoverPresence(open);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const desktopPopoverRef = useRef<HTMLDivElement | null>(null);
  const optionSearchRef = useRef<HTMLInputElement | null>(null);
  const mobileSheetRef = useRef<HTMLDivElement | null>(null);
  const ime = useImeComposition();

  const showOptionSearch = Boolean(filter.searchable) || filter.options.length > 12;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 640px)");
    setIsDesktop(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const computeDesktopCoords = useCallback(() => {
    if (!triggerRef.current || typeof window === "undefined") return;
    const rect = triggerRef.current.getBoundingClientRect();
    const spaceRight = window.innerWidth - rect.left;
    const spaceLeft = rect.right;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const align: "left" | "right" = spaceRight < 220 && spaceLeft > spaceRight ? "right" : "left";
    const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;
    const minWidth = Math.max(rect.width, 168);
    const maxHeight = Math.max(120, Math.min(300, openUpward ? spaceAbove : spaceBelow));

    setPlacement({ align, openUpward });
    setDesktopCoords({
      ...(openUpward
        ? { bottom: Math.max(12, window.innerHeight - rect.top + 6) }
        : { top: Math.max(12, rect.bottom + 6) }),
      ...(align === "right"
        ? { right: Math.max(12, window.innerWidth - rect.right) }
        : { left: Math.max(12, Math.min(rect.left, window.innerWidth - minWidth - 12)) }),
      minWidth,
      maxHeight,
      align,
      openUpward,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open || !isDesktop) return;
    computeDesktopCoords();
    const handleScroll = (e: Event) => {
      if (desktopPopoverRef.current && e.target instanceof Node && desktopPopoverRef.current.contains(e.target)) {
        return;
      }
      computeDesktopCoords();
    };
    const handleResize = () => computeDesktopCoords();
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [open, isDesktop, computeDesktopCoords]);

  const selectedSet = useMemo(() => {
    if (filter.multiple) {
      return new Set((filter.values ?? []).filter((v) => v !== "all" && v !== ""));
    }
    return new Set(filter.value ? [filter.value] : []);
  }, [filter.multiple, filter.values, filter.value]);

  const isActive = useMemo(() => {
    if (filter.multiple) {
      return (filter.values ?? []).some((v) => v !== "all" && v !== "");
    }
    return Boolean(filter.value && filter.value !== "all");
  }, [filter.multiple, filter.values, filter.value]);

  const displayValue = useMemo(() => {
    if (filter.multiple) {
      const vals = (filter.values ?? []).filter((v) => v !== "all" && v !== "");
      if (vals.length === 0) {
        const allOpt = filter.options.find((o) => o.value === "all" || o.value === "");
        return allOpt?.label ?? filter.label ?? "";
      }
      if (vals.length === 1) {
        return filter.options.find((o) => o.value === vals[0])?.label ?? vals[0];
      }
      const firstLabel = filter.options.find((o) => o.value === vals[0])?.label ?? vals[0];
      return `${firstLabel} +${vals.length - 1}`;
    }
    const matched = filter.options.find((o) => o.value === filter.value);
    return matched?.label ?? filter.value;
  }, [filter.multiple, filter.values, filter.value, filter.options, filter.label]);

  const selectedOption = useMemo(() => {
    if (filter.multiple) return undefined;
    return filter.options.find((o) => o.value === filter.value);
  }, [filter.multiple, filter.options, filter.value]);

  const filteredOptions = useMemo(() => {
    const q = optionQuery.trim().toLowerCase();
    if (!q) return filter.options;
    return filter.options.filter(
      (opt) => opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q)
    );
  }, [filter.options, optionQuery]);

  // Close on click-outside & Escape
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        !containerRef.current?.contains(e.target as Node) &&
        !desktopPopoverRef.current?.contains(e.target as Node) &&
        !mobileSheetRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  // Focus option search box on open (when shown) and reset query after exit finishes
  useEffect(() => {
    if (open) {
      if (showOptionSearch) {
        requestAnimationFrame(() => optionSearchRef.current?.focus({ preventScroll: true }));
      }
    } else if (!popover.rendered) {
      setOptionQuery("");
    }
  }, [open, popover.rendered, showOptionSearch]);

  const handleOptionSelect = (optValue: string) => {
    if (filter.multiple) {
      if (optValue === "all" || optValue === "") {
        filter.onChangeMultiple?.([]);
        return;
      }
      const current = new Set((filter.values ?? []).filter((v) => v !== "all" && v !== ""));
      if (current.has(optValue)) {
        current.delete(optValue);
      } else {
        current.add(optValue);
      }
      filter.onChangeMultiple?.(Array.from(current));
    } else {
      filter.onChange(optValue);
      setOpen(false);
    }
  };

  const desktopOriginClass = placement.openUpward
    ? placement.align === "right"
      ? "inklore-popover-bottom-right"
      : "inklore-popover-bottom-left"
    : placement.align === "right"
      ? "inklore-popover-top-right"
      : "inklore-popover-top-left";

  const optionSearchSection = showOptionSearch && (
    <div className="px-3 sm:px-2.5 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 flex items-center gap-2 shrink-0">
      <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 pointer-events-none" />
      <input
        ref={optionSearchRef}
        type="text"
        value={optionQuery}
        onChange={(e) => setOptionQuery(e.target.value)}
        onCompositionStart={ime.handleCompositionStart}
        onCompositionEnd={ime.handleCompositionEnd}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !ime.shouldBlockKeyAction(e)) {
            e.stopPropagation();
            setOpen(false);
            triggerRef.current?.focus();
          }
        }}
        placeholder={t("ui.filterOptionsSearch")}
        className="w-full min-w-0 h-6 bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
      />
      {optionQuery && (
        <button
          type="button"
          onClick={() => setOptionQuery("")}
          aria-label={t("ui.close")}
          className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </div>
  );

  const optionsListSection = (
    <div className="p-1 overflow-y-auto flex-1 space-y-0.5">
      {filteredOptions.length === 0 ? (
        <div className="px-3 py-5 text-center text-xs text-[var(--text-muted)]">
          {t("ui.noOptions")}
        </div>
      ) : (
        filteredOptions.map((opt) => {
          const selected =
            filter.multiple && opt.value === "all"
              ? selectedSet.size === 0
              : selectedSet.has(opt.value);

          return (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => handleOptionSelect(opt.value)}
              className={cn(
                "w-full min-h-[44px] sm:min-h-[32px] px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg text-sm sm:text-xs flex items-center justify-between gap-3 text-left transition-[background-color,color,transform] duration-120 active:scale-[0.99] cursor-pointer focus-visible:outline-none focus-visible:bg-[var(--bg-subtle)]",
                selected
                  ? "bg-[var(--action-primary)]/10 text-[var(--action-primary)] font-semibold"
                  : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              )}
            >
              <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                {opt.icon && (
                  <span className="shrink-0 inline-flex items-center">{opt.icon}</span>
                )}
                <span className="truncate">{opt.label}</span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                {opt.count !== undefined && (
                  <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    {opt.count}
                  </span>
                )}
                {selected && (
                  <Check className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                )}
              </span>
            </button>
          );
        })
      )}
    </div>
  );

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={filter.ariaLabel || filter.label}
        className={cn(
          "h-9 px-3 rounded-lg border text-sm inline-flex items-center gap-2 transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-fluid)] active:scale-[0.97] cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
          isActive
            ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/35 text-[var(--action-primary)] font-medium"
            : open
              ? "bg-[var(--bg-subtle)]/75 border-[var(--action-primary)]/45 text-[var(--text-primary)]"
              : "bg-[var(--bg-paper)] border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]"
        )}
      >
        {filter.label && (
          <span className={cn("text-xs", isActive ? "text-[var(--action-primary)]/80" : "text-[var(--text-muted)]")}>
            {filter.label}
          </span>
        )}
        {selectedOption?.icon && (
          <span className="shrink-0 inline-flex items-center">{selectedOption.icon}</span>
        )}
        <span className="truncate max-w-[140px]">{displayValue}</span>
        <ChevronDown
          className={cn(
            "w-3.5 h-3.5 shrink-0 transition-transform duration-200 ease-[var(--ease-fluid)]",
            open && "rotate-180",
            isActive
              ? "text-[var(--action-primary)]"
              : open
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-muted)]"
          )}
        />
      </button>

      {popover.rendered &&
        (isDesktop ? (
          desktopCoords &&
          (() => {
            const desktopMenu = (
              <div
                ref={desktopPopoverRef}
                role="listbox"
                data-state={popover.state}
                aria-multiselectable={filter.multiple || undefined}
                aria-label={filter.ariaLabel || filter.label}
                aria-hidden={popover.state === "closed" || undefined}
                style={{
                  position: "fixed",
                  top: desktopCoords.top,
                  bottom: desktopCoords.bottom,
                  left: desktopCoords.left,
                  right: desktopCoords.right,
                  minWidth: desktopCoords.minWidth,
                  maxHeight: desktopCoords.maxHeight,
                  zIndex: 80,
                }}
                className={cn(
                  "inklore-glass-popover inklore-popover w-max max-w-[260px] rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_10px_28px_-6px_rgba(20,25,21,0.12),0_2px_6px_-1px_rgba(20,25,21,0.05)] text-[var(--text-primary)] flex flex-col overflow-hidden",
                  desktopOriginClass
                )}
              >
                {optionSearchSection}
                {optionsListSection}
              </div>
            );
            return typeof document !== "undefined"
              ? createPortal(desktopMenu, document.body)
              : desktopMenu;
          })()
        ) : (
          (() => {
            const mobileOverlay = (
              <>
                {/* Mobile backdrop (<640px) */}
                <div
                  className={cn(
                    "fixed inset-0 z-50 bg-[var(--overlay-backdrop)] backdrop-blur-xs",
                    popover.state === "closed"
                      ? "inklore-backdrop-exit pointer-events-none"
                      : "inklore-backdrop-enter"
                  )}
                  onClick={() => setOpen(false)}
                />

                {/* Mobile Bottom Sheet (<640px) */}
                <div
                  ref={mobileSheetRef}
                  role="listbox"
                  aria-multiselectable={filter.multiple || undefined}
                  aria-label={filter.ariaLabel || filter.label}
                  aria-hidden={popover.state === "closed" || undefined}
                  className={cn(
                    "fixed inset-x-0 bottom-0 z-50 rounded-t-2xl max-h-[75vh] bg-[var(--bg-surface)] border-t border-[var(--border-decorative)] shadow-2xl text-[var(--text-primary)] flex flex-col overflow-hidden",
                    popover.state === "closed"
                      ? "inklore-sheet-exit pointer-events-none"
                      : "inklore-sheet-enter"
                  )}
                >
                  <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)] shrink-0">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {filter.label || filter.ariaLabel || t("ui.activeFilters")}
                    </span>
                    <button
                      type="button"
                      onClick={() => setOpen(false)}
                      aria-label={t("ui.close")}
                      className="w-11 h-11 min-w-[44px] min-h-[44px] -mr-2 inline-flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  {optionSearchSection}
                  {optionsListSection}
                </div>
              </>
            );
            return typeof document !== "undefined"
              ? createPortal(mobileOverlay, document.body)
              : mobileOverlay;
          })()
        ))}
    </div>
  );
}

interface ActiveChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export function FilterToolbar({
  searchQuery,
  onSearchChange,
  searchPlaceholder,
  searching = false,
  shortcutKey = "/",
  filters = [],
  onReset,
  showReset,
  viewOptions,
  viewMode,
  onViewModeChange,
  actions,
  className,
}: FilterToolbarProps) {
  const { t } = useTranslation();
  const ime = useImeComposition();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [localSearch, setLocalSearch] = useState(searchQuery);
  const [searchFocused, setSearchFocused] = useState(false);

  // Sync external searchQuery changes when not composing
  useEffect(() => {
    if (!ime.isComposingRef.current) {
      setLocalSearch(searchQuery);
    }
  }, [searchQuery, ime.isComposingRef]);

  // Global shortcut (`/`) to focus search input
  useEffect(() => {
    if (!shortcutKey) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (ime.shouldBlockKeyAction(e)) return;
      if (e.key !== shortcutKey) return;
      if (isEditableElement(document.activeElement) || isEditableElement(e.target)) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [shortcutKey, ime]);

  // Sliding view mode pill measurement
  const viewGroupRef = useRef<HTMLDivElement | null>(null);
  const viewButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pillStyle, setPillStyle] = useState<{ left: number; width: number } | null>(null);

  const updateViewPill = useCallback(() => {
    if (!viewOptions || viewOptions.length === 0) {
      setPillStyle(null);
      return;
    }
    const activeValue = viewMode ?? viewOptions[0]?.value;
    const activeBtn = activeValue ? viewButtonRefs.current[activeValue] : null;
    if (!activeBtn) {
      setPillStyle(null);
      return;
    }
    setPillStyle({
      left: activeBtn.offsetLeft,
      width: activeBtn.offsetWidth,
    });
  }, [viewOptions, viewMode]);

  useLayoutEffect(() => {
    updateViewPill();
  }, [updateViewPill]);

  useEffect(() => {
    if (!viewGroupRef.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => updateViewPill());
    observer.observe(viewGroupRef.current);
    return () => observer.disconnect();
  }, [updateViewPill]);

  const handleSearchInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setLocalSearch(val);
    if (!ime.isComposingRef.current) {
      onSearchChange(val);
    }
  };

  const handleSearchCompositionEnd = (e: React.CompositionEvent<HTMLInputElement>) => {
    ime.handleCompositionEnd(e);
    onSearchChange(e.currentTarget.value);
  };

  const handleClearSearch = () => {
    setLocalSearch("");
    onSearchChange("");
    searchInputRef.current?.focus();
  };

  const activeChips = useMemo<ActiveChip[]>(() => {
    const chips: ActiveChip[] = [];

    if (searchQuery.trim() !== "") {
      chips.push({
        key: "__search__",
        label: searchQuery.trim(),
        onRemove: () => {
          setLocalSearch("");
          onSearchChange("");
        },
      });
    }

    for (const filter of filters) {
      if (filter.multiple) {
        const vals = (filter.values ?? []).filter((v) => v !== "all" && v !== "");
        for (const val of vals) {
          const optLabel = filter.options.find((o) => o.value === val)?.label ?? val;
          chips.push({
            key: `${filter.id}:${val}`,
            label: filter.label ? `${filter.label}: ${optLabel}` : optLabel,
            onRemove: () => {
              const next = vals.filter((v) => v !== val);
              filter.onChangeMultiple?.(next);
            },
          });
        }
      } else if (filter.value && filter.value !== "all") {
        const optLabel = filter.options.find((o) => o.value === filter.value)?.label ?? filter.value;
        const resetVal = getResetValue(filter);
        chips.push({
          key: filter.id,
          label: filter.label ? `${filter.label}: ${optLabel}` : optLabel,
          onRemove: () => filter.onChange(resetVal),
        });
      }
    }

    return chips;
  }, [searchQuery, filters, onSearchChange]);

  const hasActiveFilters = activeChips.length > 0;

  const handleClearAll = () => {
    if (onReset) {
      onReset();
      setLocalSearch("");
      return;
    }
    setLocalSearch("");
    onSearchChange("");
    for (const filter of filters) {
      if (filter.multiple) {
        filter.onChangeMultiple?.([]);
      } else {
        filter.onChange(getResetValue(filter));
      }
    }
  };

  const shouldRenderResetButton = showReset === true || (showReset !== false && Boolean(onReset) && hasActiveFilters);

  return (
    <div className={cn("w-full space-y-2.5", className)}>
      {/* Main Toolbar Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          {/* Search Input */}
          <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
            <div className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none flex items-center">
              {searching ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--action-primary)]" />
              ) : (
                <Search className="w-4 h-4" />
              )}
            </div>

            <input
              ref={searchInputRef}
              type="text"
              value={localSearch}
              onChange={handleSearchInputChange}
              onCompositionStart={ime.handleCompositionStart}
              onCompositionEnd={handleSearchCompositionEnd}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !ime.shouldBlockKeyAction(e)) {
                  if (localSearch) {
                    setLocalSearch("");
                    onSearchChange("");
                  } else {
                    searchInputRef.current?.blur();
                  }
                }
              }}
              placeholder={searchPlaceholder ?? t("ui.searchPlaceholder")}
              aria-label={searchPlaceholder ?? t("ui.searchPlaceholder")}
              className="w-full h-11 sm:h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] pl-9 pr-11 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-control)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)] transition-colors"
            />

            {localSearch ? (
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label={t("ui.clearAll")}
                title={t("ui.clearAll")}
                className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              shortcutKey &&
              !searchFocused && (
                <kbd
                  title={t("ui.searchShortcutHint")}
                  className="hidden sm:inline-flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 min-w-[20px] h-5 px-1.5 rounded border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-[11px] font-mono text-[var(--text-muted)] pointer-events-none select-none"
                >
                  {shortcutKey}
                </kbd>
              )
            )}
          </div>

          {/* Filter Popovers */}
          {filters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {filters.map((filter) => (
                <FilterPopover key={filter.id} filter={filter} />
              ))}
            </div>
          )}

          {/* Optional Reset Button */}
          {shouldRenderResetButton && (
            <button
              type="button"
              onClick={handleClearAll}
              className="h-9 px-2.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t("ui.reset")}</span>
            </button>
          )}
        </div>

        {/* Right Side: View Toggle & Actions */}
        {(Boolean(viewOptions && viewOptions.length > 0) || actions) && (
          <div className="flex items-center gap-2 shrink-0">
            {viewOptions && viewOptions.length > 0 && (
              <div
                ref={viewGroupRef}
                role="radiogroup"
                className="relative inline-flex items-center p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] select-none"
              >
                {pillStyle && (
                  <span
                    aria-hidden="true"
                    style={{
                      width: `${pillStyle.width}px`,
                      transform: `translateX(${pillStyle.left - 4}px)`,
                    }}
                    className="absolute left-1 top-1 bottom-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)]/70 shadow-xs transition-[transform,width] duration-200 ease-out pointer-events-none"
                  />
                )}
                {viewOptions.map((opt) => {
                  const active = (viewMode ?? viewOptions[0]?.value) === opt.value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        viewButtonRefs.current[opt.value] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => onViewModeChange?.(opt.value)}
                      className={cn(
                        "relative z-10 h-7 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                        active
                          ? "text-[var(--text-primary)] font-semibold"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      )}
                    >
                      {opt.icon && <span className="shrink-0 flex items-center">{opt.icon}</span>}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {actions && <div className="flex items-center gap-2">{actions}</div>}
          </div>
        )}
      </div>

      {/* Active Filter Chips Bar */}
      {hasActiveFilters && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[var(--text-muted)] font-medium mr-0.5">
            {t("ui.activeFilters")}:
          </span>
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onRemove}
              className="group inline-flex items-center gap-1.5 h-7 pl-2.5 pr-1.5 rounded-full bg-[var(--action-primary)]/10 border border-[var(--action-primary)]/25 text-[var(--action-primary)] font-medium hover:bg-[var(--action-primary)]/15 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <span className="truncate max-w-[180px]">{chip.label}</span>
              <span className="w-4 h-4 rounded-full inline-flex items-center justify-center bg-[var(--action-primary)]/15 group-hover:bg-[var(--action-primary)]/25 transition-colors">
                <X className="w-2.5 h-2.5" />
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={handleClearAll}
            className="h-7 px-2 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            {t("ui.clearAll")}
          </button>
        </div>
      )}
    </div>
  );
}
