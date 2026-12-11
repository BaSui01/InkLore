import React, { useEffect, useState } from "react";
import { ArrowLeft, Clock, History, RotateCcw } from "lucide-react";
import { Badge, Button, DiffView, ErrorPresenter, cn } from "@inklore/ui";
import type { ChapterVersionSummary } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";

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
            {chapterTitle ? `返回正文 · ${chapterTitle}` : "返回正文"}
          </Button>
          <span className="h-4 w-px bg-[var(--border-subtle)] shrink-0" aria-hidden="true" />
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            <h2 className="truncate text-sm sm:text-base font-bold text-[var(--text-primary)]">
              版本时光轴
            </h2>
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
              {versions.length} 个快照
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
            回滚到 rev.{selectedVersion.chapter_revision}
          </Button>
        )}
      </div>

      {/* Inline Full-Bleed Body */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Version Snapshot List */}
        <div className="w-full lg:w-[230px] shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]/30 p-2.5 overflow-y-auto space-y-1.5 max-h-[200px] lg:max-h-none">
          {versions.length === 0 ? (
            <p className="p-4 text-center text-xs text-[var(--text-muted)]">暂无历史版本记录</p>
          ) : (
            versions.map((ver, idx) => {
              const active = ver.id === selectedId;
              return (
                <button
                  key={ver.id}
                  type="button"
                  onClick={() => setSelectedId(ver.id)}
                  className={cn(
                    "w-full text-left rounded-lg border px-2.5 py-2 text-xs transition-colors cursor-pointer",
                    active
                      ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/10"
                      : "border-transparent hover:bg-[var(--bg-subtle)]"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                      rev.{ver.chapter_revision}
                    </span>
                    {idx === 0 ? (
                      <Badge size="sm" variant="info">
                        当前版本
                      </Badge>
                    ) : (
                      <Badge size="sm" variant="secondary">
                        {ver.source || "save"}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {new Date(ver.created_at).toLocaleString()}
                    </span>
                    <span>{ver.word_count.toLocaleString()} 字</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Full-Width Diff Viewer */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-4 sm:p-5 flex flex-col gap-3">
          {diffError != null && <ErrorPresenter error={diffError} variant="inline" />}
          <DiffView
            left={{
              resourceId: selectedId || "history",
              revision: selectedVersion?.chapter_revision ?? 0,
              contentHash: selectedVersion?.content_hash ?? "",
              text: loadingDiff ? "正在加载版本差异..." : leftBody,
              status: loadingDiff ? "loading" : "loaded",
            }}
            right={{
              resourceId: chapterId,
              revision: currentRevision,
              contentHash: versions[0]?.content_hash ?? "",
              text: currentBody,
              status: "loaded",
            }}
            leftLabel={isLatestSelected ? "最新快照" : "历史版本"}
            rightLabel="当前正文"
            readOnly
          />
        </div>
      </div>
    </div>
  );
}
