import React, { useState, useEffect } from "react";
import { Modal, Button, Badge, ErrorPresenter, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";
import { Chapter, ConfirmChapterResponse } from "@inklore/contracts";
import { ShieldCheck } from "lucide-react";

export interface ConfirmChapterModalProps {
  open: boolean;
  novelId: string;
  chapter: Chapter;
  onClose: () => void;
  onSuccess: (confirmation: ConfirmChapterResponse) => void;
}

export function ConfirmChapterModal({
  open,
  novelId,
  chapter,
  onClose,
  onSuccess,
}: ConfirmChapterModalProps) {
  const api = getApiSDK();
  const toast = useToast();

  const [loading, setLoading] = useState(false);
  const [worldRevision, setWorldRevision] = useState<number | null>(null);
  const [fetchingRevision, setFetchingRevision] = useState(false);
  const [confirmError, setConfirmError] = useState<unknown>(null);

  // 打开弹窗时获取当前世界观版本号
  useEffect(() => {
    if (!open || !novelId) {
      setWorldRevision(null);
      setConfirmError(null);
      return;
    }
    let active = true;
    setFetchingRevision(true);
    setConfirmError(null);

    api.worldview
      .getWorldRevision(novelId)
      .then((res) => {
        if (!active) return;
        setWorldRevision(res.revision);
      })
      .catch((err) => {
        if (!active) return;
        reportSafeDiagnostic("creator.confirm_fetch_world_rev_failed", err);
        setConfirmError(err);
      })
      .finally(() => {
        if (active) setFetchingRevision(false);
      });

    return () => {
      active = false;
    };
  }, [open, novelId]);

  const handleConfirm = async () => {
    if (!chapter || worldRevision === null) return;
    setLoading(true);
    setConfirmError(null);
    try {
      const res = await api.content.confirmChapter(chapter.id, {
        expected_revision: chapter.revision,
        expected_world_revision: worldRevision,
        fact_proposals: [], // 确认当前正文为正式版，若无冲突事实则空提议推进世界观修订
      });
      toast.success("章节已定稿并写入世界观事实账本");
      onSuccess(res);
      onClose();
    } catch (err) {
      reportSafeDiagnostic("creator.confirm_chapter_failed", err);
      setConfirmError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!loading) onClose();
      }}
      title="确认本章正文 (Chapter Confirmation)"
      footer={
        <div className="flex items-center justify-between w-full gap-2">
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={loading}
            disabled={fetchingRevision || worldRevision === null}
            disabledReason={
              fetchingRevision
                ? "正在获取最新世界观版本"
                : worldRevision === null
                  ? "世界观版本不可用，请重试"
                  : undefined
            }
            onClick={handleConfirm}
            icon={<ShieldCheck className="w-3.5 h-3.5" />}
          >
            确认入账并定稿
          </Button>
        </div>
      }
    >
      <div className="space-y-4 max-h-[60vh] overflow-y-auto p-0.5 text-xs">
        <div className="p-3.5 rounded-xl bg-[var(--status-warning)]/10 border border-[var(--status-warning)]/30 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="w-4 h-4 text-[var(--status-warning)] shrink-0" />
            <span>跨域事务：确认正文与事实落账</span>
          </div>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            确认操作将在同一原子事务中锁定章节正文快照，将状态从{" "}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              draft
            </code>{" "}
            迁移至{" "}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              confirmed
            </code>
            ，并将本章确立的设定与事实永久写入世界观事实账本。
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40">
            <span className="text-[var(--text-secondary)]">章节标题</span>
            <span className="font-semibold text-[var(--text-primary)] truncate max-w-[60%] text-right">
              {chapter.title}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40">
            <span className="text-[var(--text-secondary)]">期望章节修订号 (expected_revision)</span>
            <Badge size="sm" variant="info" className="font-mono tabular-nums">
              rev.{chapter.revision}
            </Badge>
          </div>
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40">
            <span className="text-[var(--text-secondary)]">世界观账本版本 (expected_world_revision)</span>
            {fetchingRevision ? (
              <Badge size="sm" variant="secondary">
                读取中...
              </Badge>
            ) : worldRevision !== null ? (
              <Badge size="sm" variant="success" className="font-mono tabular-nums">
                rev.{worldRevision}
              </Badge>
            ) : (
              <Badge size="sm" variant="danger">
                不可用
              </Badge>
            )}
          </div>
        </div>

        {confirmError != null && (
          <div className="pt-1">
            <ErrorPresenter
              error={confirmError}
              context={{ operationLabel: "章节确认事务" }}
              onRetry={worldRevision !== null ? handleConfirm : undefined}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
