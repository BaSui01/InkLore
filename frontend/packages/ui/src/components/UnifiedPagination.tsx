/**
 * @inklore/ui - UnifiedPagination
 * Supports both Total mode and Cursor mode, theme-synced pageSize popover (no native <select>),
 * IME-safe clamped jump-to-page input with inklore-shake on invalid bounds,
 * smooth scroll-to-top on page change, and 44x44px mobile thumb controls with quick capsule modal.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { useImeComposition } from "../utils/ime";
import { usePopoverPresence } from "../hooks/usePopoverPresence";

export interface UnifiedPaginationProps {
  /** Total item count. When provided, uses Total mode; when omitted, uses Cursor mode. */
  total?: number;
  /** Current page number (1-indexed). */
  page: number;
  /** Items per page. */
  pageSize: number;
  /** Page change handler (used in Total mode, and as fallback in Cursor mode). */
  onPageChange?: (page: number) => void;
  /** Page size change handler. */
  onPageSizeChange?: (pageSize: number) => void;
  /** Available page sizes (defaults to [10, 20, 50, 100]). */
  pageSizeOptions?: number[];
  /** Cursor mode: whether a next page exists. */
  hasMore?: boolean;
  /** Cursor mode: whether a previous page exists. */
  hasPrev?: boolean;
  /** Cursor mode: previous page handler. */
  onPrevPage?: () => void;
  /** Cursor mode: next page handler. */
  onNextPage?: () => void;
  /** Loading / busy state. */
  loading?: boolean;
  /** Disabled alias for compatibility. */
  disabled?: boolean;
  /** Optional ref to scroll smoothly to top on page change. */
  scrollTargetRef?: React.RefObject<HTMLElement | null>;
  className?: string;
}

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let current = el?.parentElement ?? null;
  while (current) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

export function UnifiedPagination({
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50, 100],
  hasMore = false,
  hasPrev,
  onPrevPage,
  onNextPage,
  loading = false,
  disabled = false,
  scrollTargetRef,
  className,
}: UnifiedPaginationProps) {
  const { t } = useTranslation();
  const ime = useImeComposition();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pageSizeRef = useRef<HTMLDivElement | null>(null);

  const [jumpInput, setJumpInput] = useState("");
  const [jumpShaking, setJumpShaking] = useState(false);
  const [sizePopoverOpen, setSizePopoverOpen] = useState(false);
  const sizePopover = usePopoverPresence(sizePopoverOpen);
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [mobileJumpInput, setMobileJumpInput] = useState("");
  const [mobileJumpShaking, setMobileJumpShaking] = useState(false);

  const isBusy = loading || disabled;
  const isTotalMode = typeof total === "number";
  const safePageSize = Math.max(1, pageSize);
  const totalCount = isTotalMode ? Math.max(0, total) : 0;
  const totalPages = isTotalMode ? Math.max(1, Math.ceil(totalCount / safePageSize)) : 1;
  const safePage = isTotalMode ? Math.min(Math.max(1, page), totalPages) : Math.max(1, page);

  const startItem = totalCount === 0 ? 0 : (safePage - 1) * safePageSize + 1;
  const endItem = Math.min(totalCount, safePage * safePageSize);

  const scrollOnPageChange = useCallback(() => {
    if (typeof window === "undefined") return;
    const target = scrollTargetRef?.current;
    if (target) {
      if (target.scrollHeight > target.clientHeight) {
        target.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }
    const scrollable = findScrollableAncestor(rootRef.current);
    if (scrollable) {
      scrollable.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [scrollTargetRef]);

  const triggerPageChange = useCallback(
    (nextPage: number) => {
      if (isBusy) return;
      onPageChange?.(nextPage);
      scrollOnPageChange();
    },
    [isBusy, onPageChange, scrollOnPageChange]
  );

  // Close desktop pageSize popover on click-outside & Escape
  useEffect(() => {
    if (!sizePopoverOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (!pageSizeRef.current?.contains(e.target as Node)) {
        setSizePopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSizePopoverOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [sizePopoverOpen]);

  // Close mobile modal on Escape
  useEffect(() => {
    if (!mobileModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileModalOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileModalOpen]);

  const pageNumbers = useMemo(() => {
    if (!isTotalMode) return [];
    const pages: (number | "ellipsis")[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      pages.push(1);
      if (safePage > 3) {
        pages.push("ellipsis");
      }
      const startPage = Math.max(2, safePage - 1);
      const endPage = Math.min(totalPages - 1, safePage + 1);
      for (let i = startPage; i <= endPage; i++) {
        pages.push(i);
      }
      if (safePage < totalPages - 2) {
        pages.push("ellipsis");
      }
      pages.push(totalPages);
    }
    return pages;
  }, [isTotalMode, totalPages, safePage]);

  const canGoPrev = isTotalMode
    ? !isBusy && safePage > 1
    : !isBusy && (hasPrev !== undefined ? hasPrev : safePage > 1);

  const canGoNext = isTotalMode
    ? !isBusy && safePage < totalPages
    : !isBusy && Boolean(hasMore);

  const handlePrev = () => {
    if (!canGoPrev) return;
    if (!isTotalMode && onPrevPage) {
      onPrevPage();
      scrollOnPageChange();
    } else if (onPrevPage && !onPageChange) {
      onPrevPage();
      scrollOnPageChange();
    } else {
      triggerPageChange(safePage - 1);
    }
  };

  const handleNext = () => {
    if (!canGoNext) return;
    if (!isTotalMode && onNextPage) {
      onNextPage();
      scrollOnPageChange();
    } else if (onNextPage && !onPageChange) {
      onNextPage();
      scrollOnPageChange();
    } else {
      triggerPageChange(safePage + 1);
    }
  };

  const triggerShake = (which: "desktop" | "mobile") => {
    if (which === "desktop") {
      setJumpShaking(false);
      requestAnimationFrame(() => setJumpShaking(true));
    } else {
      setMobileJumpShaking(false);
      requestAnimationFrame(() => setMobileJumpShaking(true));
    }
  };

  useEffect(() => {
    if (!jumpShaking) return;
    const timer = setTimeout(() => setJumpShaking(false), 260);
    return () => clearTimeout(timer);
  }, [jumpShaking]);

  useEffect(() => {
    if (!mobileJumpShaking) return;
    const timer = setTimeout(() => setMobileJumpShaking(false), 260);
    return () => clearTimeout(timer);
  }, [mobileJumpShaking]);

  const handleJumpSubmit = (
    e: React.FormEvent,
    value: string,
    setValue: React.Dispatch<React.SetStateAction<string>>,
    which: "desktop" | "mobile",
    closeMobileOnSuccess?: boolean
  ) => {
    e.preventDefault();
    if (isBusy || !onPageChange) return;
    const trimmed = value.trim();
    if (!trimmed) {
      triggerShake(which);
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isNaN(parsed)) {
      triggerShake(which);
      setValue("");
      return;
    }
    if (parsed < 1 || parsed > totalPages) {
      const clamped = Math.min(Math.max(1, parsed), totalPages);
      setValue(String(clamped));
      triggerShake(which);
      return;
    }
    if (parsed !== safePage) {
      triggerPageChange(parsed);
    }
    setValue("");
    if (closeMobileOnSuccess) {
      setMobileModalOpen(false);
    }
  };

  return (
    <nav
      ref={rootRef}
      aria-label="Pagination"
      className={cn(
        "w-full select-none text-[var(--text-secondary)] tabular-nums",
        className
      )}
    >
      {/* Desktop Layout (>=640px) */}
      <div className="hidden sm:flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs">
        {/* Summary & Page Size Popover */}
        <div className="flex flex-wrap items-center gap-2.5">
          {isTotalMode ? (
            <div className="flex items-center gap-2 font-medium">
              {totalCount > 0 && (
                <>
                  <span className="text-[var(--text-primary)] font-semibold">
                    {t("ui.paginationRange", startItem, endItem)}
                  </span>
                  <span className="text-[var(--border-control)]">/</span>
                </>
              )}
              <span>{t("ui.paginationTotal", totalCount)}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 font-medium">
              <span className="text-[var(--text-primary)] font-semibold">
                {t("ui.paginationPageSimple", safePage)}
              </span>
              {!hasMore && (
                <>
                  <span className="text-[var(--border-control)]">/</span>
                  <span className="text-[var(--text-muted)]">
                    {t("ui.paginationReachedEnd")}
                  </span>
                </>
              )}
            </div>
          )}

          {onPageSizeChange && (
            <div className="pl-2.5 border-l border-[var(--border-decorative)]">
              <div ref={pageSizeRef} className="relative">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setSizePopoverOpen((prev) => !prev)}
                  aria-haspopup="listbox"
                  aria-expanded={sizePopoverOpen}
                  className={cn(
                    "h-8 px-2.5 rounded-lg border bg-[var(--bg-paper)] text-xs font-medium text-[var(--text-primary)] disabled:opacity-50 disabled:pointer-events-none inline-flex items-center gap-1.5 transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-fluid)] active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                    sizePopoverOpen
                      ? "border-[var(--action-primary)]/45 bg-[var(--bg-subtle)]/75"
                      : "border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]"
                  )}
                >
                  <span>{t("ui.paginationPerPage", safePageSize)}</span>
                  <ChevronDown
                    className={cn(
                      "w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-200 ease-[var(--ease-fluid)]",
                      sizePopoverOpen && "rotate-180 text-[var(--text-primary)]"
                    )}
                  />
                </button>

                {sizePopover.rendered && (
                  <div
                    role="listbox"
                    data-state={sizePopover.state}
                    className="inklore-glass-popover inklore-popover inklore-popover-bottom-left absolute left-0 bottom-full mb-1.5 z-40 min-w-[128px] p-1 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] shadow-[0_16px_40px_-10px_rgba(20,25,21,0.22)] space-y-0.5"
                  >
                    {pageSizeOptions.map((opt) => {
                      const selected = opt === safePageSize;
                      return (
                        <button
                          key={opt}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            setSizePopoverOpen(false);
                            if (opt !== safePageSize) {
                              onPageSizeChange(opt);
                            }
                          }}
                          className={cn(
                            "w-full h-8 px-2.5 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer",
                            selected
                              ? "bg-[var(--action-primary)]/10 text-[var(--action-primary)] font-semibold"
                              : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                          )}
                        >
                          <span>{t("ui.paginationPerPage", opt)}</span>
                          {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Page Navigation Controls */}
        {(!isTotalMode || totalCount > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handlePrev}
              disabled={!canGoPrev}
              aria-label={t("ui.paginationPrev")}
              className="h-8 px-2.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] hover:border-[var(--border-control)] disabled:opacity-40 disabled:pointer-events-none inline-flex items-center gap-1 transition-all active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
              <span>{t("ui.paginationPrev")}</span>
            </button>

            {isTotalMode ? (
              <div className="flex items-center gap-1 mx-0.5">
                {pageNumbers.map((p, idx) => {
                  if (p === "ellipsis") {
                    return (
                      <span
                        key={`ellipsis-${idx}`}
                        className="h-8 min-w-[26px] inline-flex items-center justify-center text-xs text-[var(--text-muted)]"
                      >
                        ...
                      </span>
                    );
                  }
                  const active = p === safePage;
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        if (p !== safePage) {
                          triggerPageChange(p);
                        }
                      }}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "h-8 min-w-[32px] px-2 rounded-lg text-xs font-mono font-semibold inline-flex items-center justify-center transition-all active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none",
                        active
                          ? "bg-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                          : "border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] hover:border-[var(--border-control)]"
                      )}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="h-8 min-w-[32px] px-2.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] font-mono text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center">
                {safePage}
              </span>
            )}

            <button
              type="button"
              onClick={handleNext}
              disabled={!canGoNext}
              aria-label={t("ui.paginationNext")}
              className="h-8 px-2.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] hover:border-[var(--border-control)] disabled:opacity-40 disabled:pointer-events-none inline-flex items-center gap-1 transition-all active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <span>{t("ui.paginationNext")}</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
            </button>

            {isTotalMode && totalPages > 1 && onPageChange && (
              <form
                onSubmit={(e) => handleJumpSubmit(e, jumpInput, setJumpInput, "desktop")}
                className="flex items-center gap-1.5 pl-2 ml-0.5 border-l border-[var(--border-decorative)] text-xs text-[var(--text-muted)]"
              >
                <span>{t("ui.paginationJumpTo")}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={jumpInput}
                  disabled={isBusy}
                  onChange={(e) => setJumpInput(e.target.value.replace(/[^0-9]/g, ""))}
                  onCompositionStart={ime.handleCompositionStart}
                  onCompositionEnd={ime.handleCompositionEnd}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && ime.shouldBlockKeyAction(e)) {
                      e.preventDefault();
                    }
                  }}
                  placeholder={String(safePage)}
                  aria-label={t("ui.paginationJumpTo")}
                  className={cn(
                    "w-11 h-8 px-1.5 text-center font-mono text-xs rounded-lg bg-[var(--bg-paper)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)] transition-colors",
                    jumpShaking && "inklore-shake border-[var(--status-danger)]"
                  )}
                />
                <span>{t("ui.paginationPageUnit")}</span>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Mobile Layout (<640px) */}
      <div className="flex sm:hidden flex-col items-center gap-2 py-2 px-1">
        <div className="w-full flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handlePrev}
            disabled={!canGoPrev}
            aria-label={t("ui.paginationPrev")}
            className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-40 disabled:pointer-events-none inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          <button
            type="button"
            disabled={isBusy || (!isTotalMode && !onPageSizeChange)}
            onClick={() => {
              setMobileJumpInput("");
              setMobileModalOpen(true);
            }}
            className="h-11 px-4 rounded-full border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-70 inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <span>
              {isTotalMode
                ? t("ui.paginationMobileSummary", safePage, totalPages)
                : t("ui.paginationPageSimple", safePage)}
            </span>
            {(isTotalMode || onPageSizeChange) && (
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            )}
          </button>

          <button
            type="button"
            onClick={handleNext}
            disabled={!canGoNext}
            aria-label={t("ui.paginationNext")}
            className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-40 disabled:pointer-events-none inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>

        {/* Summary Line Underneath */}
        <div className="text-xs text-[var(--text-muted)] flex items-center justify-center gap-1.5">
          {isTotalMode ? (
            <>
              {totalCount > 0 && (
                <>
                  <span>{t("ui.paginationRange", startItem, endItem)}</span>
                  <span className="text-[var(--border-control)]">/</span>
                </>
              )}
              <span>{t("ui.paginationTotal", totalCount)}</span>
            </>
          ) : (
            !hasMore && <span>{t("ui.paginationReachedEnd")}</span>
          )}
        </div>
      </div>

      {/* Mobile Quick Jump & PageSize Modal */}
      {mobileModalOpen &&
        (() => {
          const mobileModal = (
            <div
              className="sm:hidden fixed inset-0 z-50 flex items-end justify-center"
              role="dialog"
              aria-modal="true"
            >
              <div
                className="fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs"
                onClick={() => setMobileModalOpen(false)}
              />
              <div className="inklore-sheet-enter relative z-10 w-full rounded-t-2xl bg-[var(--bg-surface)] border-t border-[var(--border-decorative)] p-4 pb-6 space-y-4 shadow-2xl text-[var(--text-primary)]">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">
                    {isTotalMode
                      ? t("ui.paginationMobileSummary", safePage, totalPages)
                      : t("ui.paginationPageSimple", safePage)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setMobileModalOpen(false)}
                    aria-label={t("ui.close")}
                    className="w-11 h-11 min-w-[44px] min-h-[44px] -mr-2 inline-flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {isTotalMode && totalPages > 1 && onPageChange && (
                  <form
                    onSubmit={(e) =>
                      handleJumpSubmit(e, mobileJumpInput, setMobileJumpInput, "mobile", true)
                    }
                    className="flex items-center gap-2"
                  >
                    <span className="text-xs text-[var(--text-secondary)] shrink-0">
                      {t("ui.paginationJumpTo")}
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={mobileJumpInput}
                      onChange={(e) => setMobileJumpInput(e.target.value.replace(/[^0-9]/g, ""))}
                      onCompositionStart={ime.handleCompositionStart}
                      onCompositionEnd={ime.handleCompositionEnd}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && ime.shouldBlockKeyAction(e)) {
                          e.preventDefault();
                        }
                      }}
                      placeholder={String(safePage)}
                      className={cn(
                        "flex-1 h-11 px-3 text-center font-mono text-sm rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)]",
                        mobileJumpShaking && "inklore-shake border-[var(--status-danger)]"
                      )}
                    />
                    <span className="text-xs text-[var(--text-secondary)] shrink-0">
                      {t("ui.paginationPageUnit")}
                    </span>
                    <button
                      type="submit"
                      className="h-11 px-4 rounded-xl bg-[var(--action-primary)] text-[var(--action-on-primary)] text-xs font-semibold cursor-pointer"
                    >
                      {t("ui.confirm")}
                    </button>
                  </form>
                )}

                {onPageSizeChange && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {pageSizeOptions.map((opt) => {
                      const selected = opt === safePageSize;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => {
                            setMobileModalOpen(false);
                            if (opt !== safePageSize) {
                              onPageSizeChange(opt);
                            }
                          }}
                          className={cn(
                            "h-11 px-3 rounded-xl border text-xs font-medium flex items-center justify-between transition-colors cursor-pointer",
                            selected
                              ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/35 text-[var(--action-primary)] font-semibold"
                              : "bg-[var(--bg-paper)] border-[var(--border-decorative)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                          )}
                        >
                          <span>{t("ui.paginationPerPage", opt)}</span>
                          {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
          return typeof document !== "undefined"
            ? createPortal(mobileModal, document.body)
            : mobileModal;
        })()}
    </nav>
  );
}
