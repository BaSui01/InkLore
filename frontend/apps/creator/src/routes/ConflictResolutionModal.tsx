import React, { useState, useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Modal, Button, DiffView, ErrorPresenter, Badge } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";

export interface ConflictResolutionModalProps {
  open: boolean;
  chapterId: string;
  localBody: string;
  onClose: () => void;
  onUseServer: (serverBody: string, serverRevision: number) => void;
  onOverwriteWithLocal: (serverRevision: number) => void;
}

export function ConflictResolutionModal({
  open,
  chapterId,
  localBody,
  onClose,
  onUseServer,
  onOverwriteWithLocal,
}: ConflictResolutionModalProps) {
  const { t } = useI18n();
  const api = getApiSDK();

  const [loading, setLoading] = useState(false);
  const [remoteBody, setRemoteBody] = useState<string | null>(null);
  const [remoteRevision, setRemoteRevision] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!open || !chapterId) {
      setRemoteBody(null);
      setRemoteRevision(null);
      setLoadError(null);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadError(null);

    api.content
      .getChapterBody(chapterId)
      .then((res) => {
        if (!active) return;
        setRemoteBody(res.body);
        setRemoteRevision(res.chapter.revision);
      })
      .catch((err) => {
        if (!active) return;
        reportSafeDiagnostic("creator.conflict_fetch_failed", err);
        setLoadError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, chapterId, reloadTick]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="4xl"
      title={
        <div className="flex flex-wrap items-center gap-2">
          <span>{t("editor.conflictTitle")}</span>
          {remoteRevision !== null && (
            <Badge size="sm" variant="warning" className="font-mono tabular-nums">
              rev.{remoteRevision}
            </Badge>
          )}
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between w-full gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={loading || remoteBody === null || remoteRevision === null}
              disabledReason={loading ? t("editor.conflictResolving") : undefined}
              onClick={() => {
                if (remoteBody !== null && remoteRevision !== null) {
                  onUseServer(remoteBody, remoteRevision);
                }
              }}
            >
              {t("editor.conflictUseServer")}
            </Button>
            <Button
              variant="primary"
              disabled={loading || remoteRevision === null}
              disabledReason={loading ? t("editor.conflictResolving") : undefined}
              onClick={() => {
                if (remoteRevision !== null) {
                  onOverwriteWithLocal(remoteRevision);
                }
              }}
            >
              {t("editor.conflictKeepLocal")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 p-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold text-[var(--text-primary)]">
              请选择冲突解决策略（操作前请核对下方差异）
            </p>
            <p>
              <strong>{t("editor.conflictUseServer")}</strong>：放弃当前未提交的本地改动，并加载服务器最新正文。
              {" · "}
              <strong>{t("editor.conflictKeepLocal")}</strong>：以服务器当前修订为基线，强制写入并覆盖为你的本地草稿。
            </p>
          </div>
        </div>

        {loading && (
          <div
            role="status"
            className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-8 text-sm text-[var(--text-muted)]"
          >
            <RefreshCw className="h-4 w-4 animate-spin text-[var(--action-primary)]" aria-hidden="true" />
            <span>{t("editor.conflictResolving")}</span>
          </div>
        )}

        {loadError != null && (
          <ErrorPresenter
            error={loadError}
            variant="inline"
            context={{ operationLabel: t("editor.loadFailed") }}
            onRetry={() => setReloadTick((n) => n + 1)}
          />
        )}

        {!loading && remoteBody !== null && (
          <DiffView
            left={{
              resourceId: chapterId,
              revision: remoteRevision ?? 0,
              contentHash: "",
              text: remoteBody,
              status: "loaded",
            }}
            right={{
              resourceId: chapterId,
              revision: 0,
              contentHash: "",
              text: localBody,
              status: "loaded",
            }}
            leftLabel={t("editor.conflictServerVersion")}
            rightLabel={t("editor.conflictLocalDraft")}
            readOnly
          />
        )}
      </div>
    </Modal>
  );
}
