import React, { useEffect, useState } from "react";
import { Clock, RotateCcw } from "lucide-react";
import { Badge, Button, DiffView, Drawer, ErrorPresenter } from "@inklore/ui";
import type { ChapterVersionSummary } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";

export interface ChapterVersionDrawerProps {
  open: boolean;
  chapterId: string;
  chapterTitle: string;
  currentBody: string;
  currentRevision: number;
  versions: ChapterVersionSummary[];
  rollingBack: boolean;
  disabledRollback: boolean;
  onRollbackVersion: (versionId: string) => void;
  onClose: () => void;
}

export function ChapterVersionDrawer({
  open,
  chapterId,
  chapterTitle,
  currentBody,
  currentRevision,
  versions,
  rollingBack,
  disabledRollback,
  onRollbackVersion,
  onClose,
}: ChapterVersionDrawerProps) {
  const api = getApiSDK();
  const [selectedId, setSelectedId] = useState<string>("");
  const [leftBody, setLeftBody] = useState<string>("");
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<unknown>(null);

  useEffect(() => {
    if (!open || versions.length === 0) return;
    const defaultTarget = versions[1]?.id ?? versions[0]?.id ?? "";
    setSelectedId((prev) => (prev && versions.some((v) => v.id === prev) ? prev : defaultTarget));
  }, [open, versions]);

  useEffect(() => {
    if (!open || !chapterId || !selectedId || versions.length === 0) return;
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
  }, [open, chapterId, selectedId, versions, currentBody, api]);

  const selectedVersion = versions.find((v) => v.id === selectedId) ?? null;
  const isLatestSelected = selectedVersion && versions[0]?.id === selectedVersion.id;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`版本时光轴 · ${chapterTitle || "当前章节"}`}
      size="xl"
    >
      <div className="flex flex-col gap-4 h-full">
        <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-4 min-h-0 flex-1">
          <div className="border border-[var(--border-subtle)] rounded-xl bg-[var(--bg-canvas)] p-2 overflow-y-auto space-y-1.5 max-h-[65vh]">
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
                    className={`w-full text-left rounded-lg border px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/10"
                        : "border-transparent hover:bg-[var(--bg-subtle)]"
                    }`}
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

          <div className="flex flex-col gap-3 min-w-0">
            {diffError != null && <ErrorPresenter error={diffError} variant="inline" />}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs">
              <span className="text-[var(--text-secondary)]">
                {selectedVersion
                  ? `对比：rev.${selectedVersion.chapter_revision} 与当前版本 (rev.${currentRevision})`
                  : "请选择历史版本查看对比"}
              </span>
              {selectedVersion && !isLatestSelected && (
                <Button
                  size="sm"
                  variant="primary"
                  loading={rollingBack}
                  disabled={disabledRollback}
                  icon={<RotateCcw className="w-3.5 h-3.5" />}
                  onClick={() => onRollbackVersion(selectedVersion.id)}
                >
                  回滚到此版本
                </Button>
              )}
            </div>
            <div className="flex-1 min-h-[360px] overflow-y-auto">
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
                leftLabel={
                  selectedVersion ? `历史 rev.${selectedVersion.chapter_revision}` : "历史版本"
                }
                rightLabel={`当前正文 (rev.${currentRevision})`}
                readOnly
              />
            </div>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
