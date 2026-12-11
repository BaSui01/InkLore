/**
 * @inklore/ui - 文本差异比对组件 (DiffView)
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.7
 * 
 * 核心契约与红线：
 * 1. 差异计算纯函数，行级与块级高亮。
 * 2. 新增除底色外必须显式标注「+ 新增」，删除除底色外必须显式标注「- 删除」，符合 WCAG 无障碍规范。
 * 3. 严格禁止出现任何 Unicode Emoji。
 * 4. 任何一侧未 loaded 禁止当做空字符串计算。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Columns2, FoldVertical, Rows3, UnfoldVertical } from "lucide-react";
import { LoadingSpinner, useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { Button } from "./Button";

export interface TextSnapshot {
  resourceId: string;
  revision: number;
  contentHash: string;
  text: string;
  status: "loaded" | "error" | "loading";
}

export interface DiffHunk {
  type: "added" | "removed" | "unchanged";
  line: string;
  leftLineNumber?: number;
  rightLineNumber?: number;
}

export interface DiffViewProps {
  left: TextSnapshot;
  right: TextSnapshot;
  leftLabel?: string;
  rightLabel?: string;
  onSelectResolution?: (resolvedText: string) => void;
  readOnly?: boolean;
  hideSnapshotHeader?: boolean;
  fullBleed?: boolean;
}

/** 纯函数：逐行简单 LCS 差异比较算法 */
export function computeLineDiff(original: string, modified: string): DiffHunk[] {
  const origLines = original.split(/\r?\n/);
  const modLines = modified.split(/\r?\n/);
  const hunks: DiffHunk[] = [];

  let i = 0;
  let j = 0;
  let origLineNum = 1;
  let modLineNum = 1;

  while (i < origLines.length || j < modLines.length) {
    if (i < origLines.length && j < modLines.length && origLines[i] === modLines[j]) {
      hunks.push({
        type: "unchanged",
        line: origLines[i],
        leftLineNumber: origLineNum++,
        rightLineNumber: modLineNum++,
      });
      i++;
      j++;
    } else if (j < modLines.length && (i >= origLines.length || !origLines.slice(i).includes(modLines[j]))) {
      hunks.push({
        type: "added",
        line: modLines[j],
        rightLineNumber: modLineNum++,
      });
      j++;
    } else {
      hunks.push({
        type: "removed",
        line: origLines[i],
        leftLineNumber: origLineNum++,
      });
      i++;
    }
  }

  return hunks;
}

const CONTEXT_LINES = 3;

interface IndexedHunk {
  hunk: DiffHunk;
  index: number;
  changeGroupIndex: number | null;
  isFirstInGroup: boolean;
}

interface SplitRow {
  kind: "unchanged" | "change";
  left: DiffHunk | null;
  right: DiffHunk | null;
  changeGroupIndex: number | null;
  isFirstInGroup: boolean;
  key: string;
}

type UnifiedDisplayItem =
  | { kind: "hunk"; item: IndexedHunk }
  | { kind: "fold"; count: number; key: string };

type SplitDisplayItem =
  | { kind: "row"; row: SplitRow }
  | { kind: "fold"; count: number; key: string };

export function DiffView({
  left,
  right,
  leftLabel,
  rightLabel,
  onSelectResolution: _onSelectResolution,
  readOnly: _readOnly = true,
  hideSnapshotHeader = false,
  fullBleed = false,
}: DiffViewProps) {
  const { t } = useTranslation();
  const [viewMode, setViewMode] = useState<"split" | "unified">("split");
  const [foldUnchanged, setFoldUnchanged] = useState(false);
  const [activeChangeIndex, setActiveChangeIndex] = useState<number>(0);
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(max-width: 639px)").matches;
  });

  const hunkRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const isReady = left.status === "loaded" && right.status === "loaded";

  const diffHunks = useMemo(() => {
    if (!isReady) return [];
    return computeLineDiff(left.text, right.text);
  }, [left.text, right.text, isReady]);

  const { indexedHunks, changeCount, addedCount, removedCount } = useMemo(() => {
    const items: IndexedHunk[] = [];
    let groupIdx = -1;
    let inChange = false;
    let adds = 0;
    let removes = 0;

    diffHunks.forEach((hunk, index) => {
      if (hunk.type === "added") adds++;
      if (hunk.type === "removed") removes++;

      if (hunk.type === "unchanged") {
        inChange = false;
        items.push({ hunk, index, changeGroupIndex: null, isFirstInGroup: false });
      } else {
        const isFirst = !inChange;
        if (isFirst) {
          groupIdx++;
          inChange = true;
        }
        items.push({ hunk, index, changeGroupIndex: groupIdx, isFirstInGroup: isFirst });
      }
    });

    return {
      indexedHunks: items,
      changeCount: groupIdx + 1,
      addedCount: adds,
      removedCount: removes,
    };
  }, [diffHunks]);

  useEffect(() => {
    if (changeCount === 0) {
      setActiveChangeIndex(0);
    } else if (activeChangeIndex >= changeCount) {
      setActiveChangeIndex(0);
    }
  }, [changeCount, activeChangeIndex]);

  const visibleMask = useMemo(() => {
    if (!foldUnchanged) {
      return indexedHunks.map(() => true);
    }
    if (changeCount === 0) {
      return indexedHunks.map((_, idx) => idx < CONTEXT_LINES);
    }
    const visible = indexedHunks.map(() => false);
    indexedHunks.forEach((item, idx) => {
      if (item.changeGroupIndex !== null) {
        const start = Math.max(0, idx - CONTEXT_LINES);
        const end = Math.min(indexedHunks.length - 1, idx + CONTEXT_LINES);
        for (let k = start; k <= end; k++) {
          visible[k] = true;
        }
      }
    });
    return visible;
  }, [foldUnchanged, indexedHunks, changeCount]);

  const unifiedItems = useMemo<UnifiedDisplayItem[]>(() => {
    const out: UnifiedDisplayItem[] = [];
    let hiddenRun = 0;

    indexedHunks.forEach((item, idx) => {
      if (visibleMask[idx]) {
        if (hiddenRun > 0) {
          out.push({ kind: "fold", count: hiddenRun, key: `fold-u-${idx}` });
          hiddenRun = 0;
        }
        out.push({ kind: "hunk", item });
      } else {
        hiddenRun++;
      }
    });

    if (hiddenRun > 0) {
      out.push({ kind: "fold", count: hiddenRun, key: "fold-u-end" });
    }
    return out;
  }, [indexedHunks, visibleMask]);

  const splitItems = useMemo<SplitDisplayItem[]>(() => {
    const rows: SplitRow[] = [];
    let i = 0;

    while (i < indexedHunks.length) {
      const current = indexedHunks[i];
      if (current.hunk.type === "unchanged") {
        if (visibleMask[i]) {
          rows.push({
            kind: "unchanged",
            left: current.hunk,
            right: current.hunk,
            changeGroupIndex: null,
            isFirstInGroup: false,
            key: `row-${i}`,
          });
          i++;
        } else {
          let hiddenCount = 0;
          const startIdx = i;
          while (i < indexedHunks.length && !visibleMask[i]) {
            hiddenCount++;
            i++;
          }
          rows.push({
            kind: "unchanged",
            left: null,
            right: null,
            changeGroupIndex: -hiddenCount,
            isFirstInGroup: false,
            key: `fold-marker-${startIdx}`,
          });
        }
        continue;
      }

      const groupIdx = current.changeGroupIndex;
      const removedList: DiffHunk[] = [];
      const addedList: DiffHunk[] = [];

      while (i < indexedHunks.length && indexedHunks[i].hunk.type !== "unchanged") {
        if (indexedHunks[i].hunk.type === "removed") {
          removedList.push(indexedHunks[i].hunk);
        } else {
          addedList.push(indexedHunks[i].hunk);
        }
        i++;
      }

      const maxLen = Math.max(removedList.length, addedList.length);
      for (let k = 0; k < maxLen; k++) {
        rows.push({
          kind: "change",
          left: removedList[k] ?? null,
          right: addedList[k] ?? null,
          changeGroupIndex: groupIdx,
          isFirstInGroup: k === 0,
          key: `change-${groupIdx}-${k}`,
        });
      }
    }

    return rows.map((row) => {
      if (row.kind === "unchanged" && row.left === null && row.changeGroupIndex !== null && row.changeGroupIndex < 0) {
        return { kind: "fold", count: -row.changeGroupIndex, key: row.key };
      }
      return { kind: "row", row };
    });
  }, [indexedHunks, visibleMask]);

  const scrollToChange = useCallback((targetIndex: number) => {
    const el = hunkRefs.current[targetIndex];
    if (!el) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      block: "center",
    });
  }, []);

  const handleNavigateChange = useCallback(
    (direction: -1 | 1) => {
      if (changeCount === 0) return;
      const nextIndex = (activeChangeIndex + direction + changeCount) % changeCount;
      setActiveChangeIndex(nextIndex);
      window.requestAnimationFrame(() => scrollToChange(nextIndex));
    },
    [activeChangeIndex, changeCount, scrollToChange]
  );

  const effectiveMode = isMobile ? "unified" : viewMode;

  if (!isReady) {
    const hasError = left.status === "error" || right.status === "error";
    return (
      <div
        role="status"
        className={cn(
          "p-8 text-center text-sm text-[var(--text-secondary)] flex flex-col items-center justify-center gap-3",
          fullBleed
            ? "flex-1 min-h-0 w-full bg-[var(--bg-paper)]"
            : "rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]"
        )}
      >
        {!hasError && <LoadingSpinner size={20} className="text-[var(--action-primary)]" />}
        <span>{hasError ? t("common.failed") : t("common.loading")}</span>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "diff-view-container overflow-hidden text-[var(--text-primary)]",
        fullBleed
          ? "flex-1 min-h-0 flex flex-col w-full h-full bg-[var(--bg-paper)]"
          : "rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]"
      )}
    >
      {/* Toolbar & Snapshot Labels */}
      <div
        className={cn(
          "flex flex-col gap-2.5 shrink-0",
          fullBleed
            ? "px-4 py-2 bg-[var(--bg-surface)]/45 border-b border-[var(--border-subtle)]"
            : "px-3.5 py-2.5 sm:px-4 sm:py-3 bg-[var(--bg-subtle)] border-b border-[var(--border-decorative)]"
        )}
      >
        {!hideSnapshotHeader && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-[13px] font-semibold">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-[var(--text-primary)] truncate">
                {leftLabel || t("diff.base")}{" "}
                <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                  (rev: {left.revision})
                </span>
              </span>
              <span className="text-[var(--text-muted)]" aria-hidden="true">/</span>
              <span className="text-[var(--text-primary)] truncate">
                {rightLabel || t("diff.proposed")}{" "}
                <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                  (rev: {right.revision})
                </span>
              </span>
            </div>

            {/* Summary counts */}
            <div className="flex items-center gap-2 font-mono text-xs tabular-nums shrink-0">
              <span className="px-1.5 py-0.5 rounded bg-[var(--diff-add-bg)] text-[var(--status-success)] font-semibold">
                +{addedCount}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-[var(--diff-remove-bg)] text-[var(--status-danger)] font-semibold">
                -{removedCount}
              </span>
            </div>
          </div>
        )}

        {/* Interactive Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            {/* Desktop Split / Unified Toggle (hidden on <640px where Unified is automatic) */}
            <div
              className="hidden sm:inline-flex items-center rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-0.5"
              role="group"
              aria-label={t("diff.title")}
            >
              <button
                type="button"
                onClick={() => setViewMode("split")}
                aria-pressed={viewMode === "split"}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer",
                  viewMode === "split"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                <Columns2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t("ui.diffSplit")}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("unified")}
                aria-pressed={viewMode === "unified"}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer",
                  viewMode === "unified"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                <Rows3 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t("ui.diffUnified")}</span>
              </button>
            </div>

            {hideSnapshotHeader && (
              <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums shrink-0">
                <span className="px-1.5 py-0.5 rounded bg-[var(--diff-add-bg)] text-[var(--status-success)] font-semibold">
                  +{addedCount}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--diff-remove-bg)] text-[var(--status-danger)] font-semibold">
                  -{removedCount}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 ml-auto">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setFoldUnchanged((prev) => !prev)}
              icon={
                foldUnchanged ? (
                  <UnfoldVertical className="w-3.5 h-3.5" />
                ) : (
                  <FoldVertical className="w-3.5 h-3.5" />
                )
              }
              className="h-7 px-2 text-xs"
            >
              {foldUnchanged ? t("ui.diffExpandAll") : t("ui.diffCollapseUnchanged")}
            </Button>

            <div className="inline-flex items-center gap-1">
              {changeCount > 0 && (
                <span className="text-xs font-mono tabular-nums text-[var(--text-muted)] px-1.5">
                  {activeChangeIndex + 1}/{changeCount}
                </span>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={changeCount === 0}
                onClick={() => handleNavigateChange(-1)}
                icon={<ChevronUp className="w-3.5 h-3.5" />}
                className="h-7 px-2 text-xs"
                title={t("ui.diffPrevChange")}
              >
                <span className="hidden sm:inline">{t("ui.diffPrevChange")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={changeCount === 0}
                onClick={() => handleNavigateChange(1)}
                icon={<ChevronDown className="w-3.5 h-3.5" />}
                className="h-7 px-2 text-xs"
                title={t("ui.diffNextChange")}
              >
                <span className="hidden sm:inline">{t("ui.diffNextChange")}</span>
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Diff Body */}
      <div
        className={cn(
          "overflow-y-auto font-mono text-xs sm:text-[13px] leading-[22px]",
          fullBleed ? "flex-1 min-h-0 flex flex-col bg-[var(--bg-paper)]" : "max-h-[600px]"
        )}
      >
        {effectiveMode === "unified" ? (
          <div className={fullBleed ? "flex-1" : undefined}>
            {unifiedItems.map((entry) => {
              if (entry.kind === "fold") {
                return (
                  <button
                    key={entry.key}
                    type="button"
                    onClick={() => setFoldUnchanged(false)}
                    className="w-full flex items-center justify-center gap-2 py-1.5 px-3 bg-[var(--bg-subtle)]/70 hover:bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] border-y border-[var(--border-subtle)] cursor-pointer transition-colors tabular-nums"
                  >
                    <UnfoldVertical className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {t("ui.diffExpandAll")} ({entry.count})
                    </span>
                  </button>
                );
              }

              const { hunk, index, changeGroupIndex, isFirstInGroup } = entry.item;
              const isAdded = hunk.type === "added";
              const isRemoved = hunk.type === "removed";
              const isActive =
                changeGroupIndex !== null && changeGroupIndex === activeChangeIndex;

              return (
                <div
                  key={index}
                  ref={(el) => {
                    if (isFirstInGroup && changeGroupIndex !== null) {
                      hunkRefs.current[changeGroupIndex] = el;
                    }
                  }}
                  className={cn(
                    "flex items-start px-2 sm:px-3 py-0.5 border-b border-[var(--border-subtle)]/50 transition-colors",
                    isAdded && "bg-[var(--diff-add-bg)]",
                    isRemoved && "bg-[var(--diff-remove-bg)]",
                    isActive &&
                      "border-l-2 border-l-[var(--action-primary)] ring-1 ring-inset ring-[var(--action-primary)]/30"
                  )}
                >
                  <div className="w-14 sm:w-[70px] shrink-0 text-[var(--text-muted)] select-none flex justify-between pr-2 tabular-nums text-[11px]">
                    <span>{hunk.leftLineNumber ?? ""}</span>
                    <span>{hunk.rightLineNumber ?? ""}</span>
                  </div>

                  {isAdded && (
                    <span className="text-[var(--status-success)] font-bold mr-2 select-none shrink-0">
                      {t("ui.diffAdded")}
                    </span>
                  )}
                  {isRemoved && (
                    <span className="text-[var(--status-danger)] font-bold mr-2 select-none shrink-0">
                      {t("ui.diffRemoved")}
                    </span>
                  )}

                  <div className="flex-1 min-w-0 whitespace-pre-wrap break-words">
                    {hunk.line || " "}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={fullBleed ? "flex-1 min-h-full flex flex-col" : undefined}>
            {splitItems.map((entry) => {
              if (entry.kind === "fold") {
                return (
                  <button
                    key={entry.key}
                    type="button"
                    onClick={() => setFoldUnchanged(false)}
                    className="w-full flex items-center justify-center gap-2 py-1.5 px-3 bg-[var(--bg-subtle)]/70 hover:bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] border-y border-[var(--border-subtle)] cursor-pointer transition-colors tabular-nums"
                  >
                    <UnfoldVertical className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {t("ui.diffExpandAll")} ({entry.count})
                    </span>
                  </button>
                );
              }

              const { row } = entry;
              const isActive =
                row.changeGroupIndex !== null && row.changeGroupIndex === activeChangeIndex;

              return (
                <div
                  key={row.key}
                  ref={(el) => {
                    if (row.isFirstInGroup && row.changeGroupIndex !== null) {
                      hunkRefs.current[row.changeGroupIndex] = el;
                    }
                  }}
                  className={cn(
                    "grid grid-cols-2 border-b border-[var(--border-subtle)]/50",
                    isActive &&
                      "border-l-2 border-l-[var(--action-primary)] ring-1 ring-inset ring-[var(--action-primary)]/30"
                  )}
                >
                  {/* Left column (Base / Removed) */}
                  <div
                    className={cn(
                      "flex items-start px-2.5 py-0.5 border-r border-[var(--border-subtle)] min-w-0",
                      row.left?.type === "removed"
                        ? "bg-[var(--diff-remove-bg)]"
                        : row.left === null
                        ? "bg-[var(--bg-subtle)]/45"
                        : ""
                    )}
                  >
                    <span className="w-8 shrink-0 text-[var(--text-muted)] select-none tabular-nums text-[11px] pr-2 text-right">
                      {row.left?.leftLineNumber ?? ""}
                    </span>
                    {row.left?.type === "removed" && (
                      <span className="text-[var(--status-danger)] font-bold mr-2 select-none shrink-0">
                        {t("ui.diffRemoved")}
                      </span>
                    )}
                    <div className="flex-1 min-w-0 whitespace-pre-wrap break-words">
                      {row.left ? row.left.line || " " : " "}
                    </div>
                  </div>

                  {/* Right column (Proposed / Added) */}
                  <div
                    className={cn(
                      "flex items-start px-2.5 py-0.5 min-w-0",
                      row.right?.type === "added"
                        ? "bg-[var(--diff-add-bg)]"
                        : row.right === null
                        ? "bg-[var(--bg-subtle)]/45"
                        : ""
                    )}
                  >
                    <span className="w-8 shrink-0 text-[var(--text-muted)] select-none tabular-nums text-[11px] pr-2 text-right">
                      {row.right?.rightLineNumber ?? ""}
                    </span>
                    {row.right?.type === "added" && (
                      <span className="text-[var(--status-success)] font-bold mr-2 select-none shrink-0">
                        {t("ui.diffAdded")}
                      </span>
                    )}
                    <div className="flex-1 min-w-0 whitespace-pre-wrap break-words">
                      {row.right ? row.right.line || " " : " "}
                    </div>
                  </div>
                </div>
              );
            })}
            {fullBleed && (
              <div className="flex-1 min-h-[48px] grid grid-cols-2" aria-hidden="true">
                <div className="border-r border-[var(--border-subtle)]" />
                <div />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
