import React, { useEffect, useState } from "react";
import { ArrowLeft, Clock, History, RotateCcw } from "lucide-react";
import { Badge, Button, DiffView, ErrorPresenter, cn } from "@inklore/ui";
import type { ChapterVersionSummary } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";

export interface ChapterVersionPanelProps {
  chapterId: string;
  chapterTitle: string;
  currentBody: string;
  currentRevision: number;
  versions: ChapterVersionSummary[];
  rollingBack: boolean;
  disabledRollback: boolean;
  onRollbackVersion: (versionId: string) => void;
  onBackToEditor: () => void;
}

function formatVersionLabel(rev: number, isEn: boolean): string {
  return isEn ? `Version ${rev}` : `第 ${rev} 版`;
}

function formatVersionSource(
  source: string | undefined,
  isLatest: boolean,
  isEn: boolean
): string {
  if (isLatest) return isEn ? "Current" : "当前版本";
  const key = (source || "").toLowerCase();
  if (isEn) {
    switch (key) {
      case "create":
      case "created":
      case "init":
        return "Created";
      case "save":
      case "manual":
      case "manual_save":
      case "draft":
        return "Saved";
      case "autosave":
      case "auto_save":
      case "auto":
        return "Autosave";
      case "confirm":
      case "confirmed":
      case "finalize":
        return "Confirmed";
      case "rollback":
        return "Rollback";
      case "agent":
      case "adopt":
      case "ai":
        return "Agent";
      default:
        return "Snapshot";
    }
  }
  switch (key) {
    case "create":
    case "created":
    case "init":
      return "新建章节";
    case "save":
    case "manual":
    case "manual_save":
    case "draft":
      return "保存草稿";
    case "autosave":
    case "auto_save":
    case "auto":
      return "自动保存";
    case "confirm":
    case "confirmed":
    case "finalize":
      return "定稿确认";
    case "rollback":
      return "版本回滚";
    case "agent":
    case "adopt":
    case "ai":
      return "智能体写入";
    default:
      return "历史快照";
  }
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--/-- --:--";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

export function ChapterVersionPanel({
  chapterId,
  chapterTitle,
  currentBody,
  currentRevision,
  versions,
  rollingBack,
  disabledRollback,
  onRollbackVersion,
  onBackToEditor,
}: ChapterVersionPanelProps) {
  const { locale } = useTranslation();
  const isEn = locale.startsWith("en");
  const api = getApiSDK();
  const [selectedId, setSelectedId] = useState<string>("");
  const [leftBody, setLeftBody] = useState<string>("");
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<unknown>(null);

  useEffect(() => {
    if (versions.length === 0) return;
    const defaultTarget = versions[1]?.id ?? versions[0]?.id ?? "";
    setSelectedId((prev) => (prev && versions.some((v) => v.id === prev) ? prev : defaultTarget));
  }, [versions, chapterId]);

  useEffect(() => {
    if (!chapterId || !selectedId || versions.length === 0) return;
    const latestId = versions[0]?.id;
    if (!latestId) return;
    let alive = true;
    setLoadingDiff(true);
    setDiffError(null);
    if (selectedId === latestId) {
      setLeftBody(currentBody);
      setLoadingDiff(false);
      return;
    }
    api.content
      .diffChapterVersions(chapterId, selectedId, latestId)
      .then((diff) => {
        if (!alive) return;
        const reconstructed = diff.hunks
          .filter((h) => h.kind === "equal" || h.kind === "delete")
          .map((h) => h.text)
          .join("");
        setLeftBody(reconstructed);
      })
      .catch((err) => {
        if (alive) setDiffError(err);
      })
      .finally(() => {
        if (alive) setLoadingDiff(false);
      });
    return () => {
      alive = false;
    };
  }, [chapterId, selectedId, versions, currentBody, api]);

  const selectedVersion = versions.find((v) => v.id === selectedId) ?? null;
  const isLatestSelected = Boolean(selectedVersion && versions[0]?.id === selectedVersion.id);

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden">
      {/* Inline Header Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/45 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={<ArrowLeft className="w-3.5 h-3.5" />}
            onClick={onBackToEditor}
            className="shrink-0"
          >
            {chapterTitle
              ? isEn
                ? `Back · ${chapterTitle}`
                : `返回正文 · ${chapterTitle}`
              : isEn
                ? "Back to Editor"
                : "返回正文"}
          </Button>
          <span className="h-4 w-px bg-[var(--border-subtle)] shrink-0" aria-hidden="true" />
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            <h2 className="truncate text-sm sm:text-base font-bold text-[var(--text-primary)]">
              {isEn ? "Version Timeline" : "版本时光轴"}
            </h2>
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
              {isEn ? `${versions.length} snapshots` : `${versions.length} 个快照`}
            </span>
          </div>
        </div>

        {selectedVersion && !isLatestSelected && (
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={rollingBack}
            disabled={disabledRollback}
            icon={<RotateCcw className="w-3.5 h-3.5" />}
            onClick={() => onRollbackVersion(selectedVersion.id)}
          >
            {isEn
              ? `Rollback to v${selectedVersion.chapter_revision}`
              : `回滚到第 ${selectedVersion.chapter_revision} 版`}
          </Button>
        )}
      </div>

      {/* Inline Full-Bleed Body */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Flat Localized Version List */}
        <div className="w-full lg:w-[210px] shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]/25 overflow-y-auto divide-y divide-[var(--border-subtle)]/50 max-h-[200px] lg:max-h-none">
          {versions.length === 0 ? (
            <p className="p-4 text-center text-xs text-[var(--text-muted)]">
              {isEn ? "No version history" : "暂无历史版本记录"}
            </p>
          ) : (
            versions.map((ver, idx) => {
              const active = ver.id === selectedId;
              const isLatest = idx === 0;
              return (
                <button
                  key={ver.id}
                  type="button"
                  title={new Date(ver.created_at).toLocaleString()}
                  onClick={() => setSelectedId(ver.id)}
                  className={cn(
                    "w-full text-left px-3 py-2.5 text-xs transition-colors cursor-pointer border-l-2",
                    active
                      ? "border-l-[var(--action-primary)] bg-[var(--action-primary)]/8"
                      : "border-l-transparent hover:bg-[var(--bg-subtle)]/55"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={cn(
                        "font-semibold tabular-nums",
                        active ? "text-[var(--action-primary)]" : "text-[var(--text-primary)]"
                      )}
                    >
                      {formatVersionLabel(ver.chapter_revision, isEn)}
                    </span>
                    <Badge size="sm" variant={isLatest ? "info" : "secondary"}>
                      {formatVersionSource(ver.source, isLatest, isEn)}
                    </Badge>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Clock className="w-3 h-3 opacity-70" />
                      {formatShortTime(ver.created_at)}
                    </span>
                    <span className="font-mono">
                      {isEn ? `${ver.word_count.toLocaleString()} w` : `${ver.word_count.toLocaleString()} 字`}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Full-Bleed Diff Viewer */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-paper)]">
          {diffError != null && (
            <div className="shrink-0 p-3 border-b border-[var(--border-subtle)]">
              <ErrorPresenter error={diffError} variant="inline" />
            </div>
          )}
          <DiffView
            left={{
              resourceId: selectedId || "history",
              revision: selectedVersion?.chapter_revision ?? 0,
              contentHash: selectedVersion?.content_hash ?? "",
              text: loadingDiff ? (isEn ? "Loading diff..." : "正在加载版本差异...") : leftBody,
              status: loadingDiff ? "loading" : "loaded",
            }}
            right={{
              resourceId: chapterId,
              revision: currentRevision,
              contentHash: versions[0]?.content_hash ?? "",
              text: currentBody,
              status: "loaded",
            }}
            hideSnapshotHeader
            fullBleed
            readOnly
          />
        </div>
      </div>
    </div>
  );
}
