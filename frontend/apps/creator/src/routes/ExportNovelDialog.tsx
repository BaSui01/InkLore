import React, { useEffect, useRef, useState } from "react";
import { Badge, Button, ErrorPresenter, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { ContentAPI, NetworkError, generateUUID, isApiError, isNetworkError } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { Download } from "lucide-react";

type ExportInput = ContentAPI.components["schemas"]["CreateExport"];
type ExportJob = ContentAPI.components["schemas"]["Job"];

export function ExportNovelDialog({
  open,
  novelId,
  onClose,
}: {
  open: boolean;
  novelId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const api = getApiSDK();
  const [format, setFormat] = useState<ExportInput["format"]>("txt");
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [revision, setRevision] = useState<number | null>(null);
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [uncertain, setUncertain] = useState(false);
  const intent = useRef<{ key: string; body: ExportInput } | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    Promise.all([api.content.getNovel(novelId), api.content.listJobs(novelId)])
      .then(([novel, history]) => {
        if (!active) return;
        setRevision(novel.revision);
        setJobs(history.filter((job) => job.kind === "export"));
      })
      .catch((reason) => {
        if (active) setError(reason);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, novelId]);

  const download = async (job: ExportJob) => {
    if (!job.output_file_id) throw new Error(t("export.missingFile"));
    const result = await api.content.downloadExport(job.output_file_id);
    const url = URL.createObjectURL(result.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = result.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const create = async () => {
    if (busyRef.current || revision === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    if (!intent.current) {
      intent.current = {
        key: generateUUID(),
        body: {
          expected_revision: revision,
          format,
          include_drafts: includeDrafts,
          volume_ids: [],
          review_ticket: null,
        },
      };
    }
    try {
      const job = await api.content.createExport(novelId, intent.current.body, intent.current.key);
      if (
        !job ||
        typeof job.id !== "string" ||
        job.kind !== "export" ||
        job.novel_id !== novelId ||
        job.status !== "succeeded" ||
        typeof job.output_file_id !== "string" ||
        !job.output_file_id
      ) {
        throw new NetworkError(t("export.missingFile"));
      }
      intent.current = null;
      setUncertain(false);
      setJobs((items) => [job, ...items.filter((item) => item.id !== job.id)]);
      await download(job);
    } catch (reason) {
      const unknown =
        isNetworkError(reason) ||
        (isApiError(reason) && (reason.httpStatus >= 500 || reason.code === "platform.operation_in_progress"));
      setUncertain(!!intent.current && unknown);
      if (!unknown) intent.current = null;
      setError(reason);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const downloadPrevious = async (job: ExportJob) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await download(job);
    } catch (reason) {
      setError(reason);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t("export.title")}
      maxWidth="lg"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("common.close")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void create()}
            loading={busy}
            disabled={loading || revision === null}
            icon={<Download className="h-4 w-4" />}
          >
            {uncertain ? t("export.retrySame") : t("export.create")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm text-[var(--text-primary)]">
        <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          {t("export.savedOnly")}
        </p>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-[var(--text-secondary)]">{t("export.format")}</span>
          <select
            className="h-9 w-full rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 text-sm text-[var(--text-primary)] transition-colors hover:border-[var(--border-control)] focus:border-[var(--action-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 disabled:opacity-50"
            value={format}
            disabled={busy || uncertain}
            onChange={(event) => setFormat(event.target.value as ExportInput["format"])}
          >
            <option value="txt">TXT</option>
            <option value="markdown">Markdown</option>
            <option value="docx">DOCX</option>
            <option value="epub">EPUB</option>
          </select>
        </label>

        <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2.5 text-sm text-[var(--text-primary)] select-none">
          <input
            type="checkbox"
            checked={includeDrafts}
            disabled={busy || uncertain}
            onChange={(event) => setIncludeDrafts(event.target.checked)}
            className="h-4 w-4 rounded border-[var(--border-control)] accent-[var(--action-primary)]"
          />
          <span>{t("export.includeDrafts")}</span>
        </label>

        {loading && (
          <p role="status" className="text-xs text-[var(--text-muted)]">
            {t("common.loading")}
          </p>
        )}
        {uncertain && (
          <p
            role="status"
            className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 px-3 py-2 text-xs text-[var(--status-warning)]"
          >
            {t("export.unknown")}
          </p>
        )}
        {error != null && <ErrorPresenter error={error} context={{ operationLabel: t("export.title") }} />}

        <section aria-label={t("export.history")} className="space-y-2.5 pt-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
            {t("export.history")}
          </h3>
          {!loading && jobs.length === 0 && (
            <p className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-subtle)]/30 p-4 text-center text-xs text-[var(--text-muted)]">
              {t("export.empty")}
            </p>
          )}
          <div className="space-y-2">
            {jobs.map((job) => {
              const expired = Date.parse(job.expires_at) <= Date.now();
              return (
                <div
                  key={job.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 px-3 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <Badge size="sm" variant="secondary" className="font-mono uppercase">
                        {job.format}
                      </Badge>
                      <span className="text-xs font-medium text-[var(--text-primary)] tabular-nums">
                        {t("export.chapters", job.result_chapter_count)}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-muted)] tabular-nums">
                      {new Date(job.created_at).toLocaleString()}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 whitespace-nowrap"
                    disabled={busy || job.status !== "succeeded" || !job.output_file_id || expired}
                    onClick={() => void downloadPrevious(job)}
                  >
                    {t("export.download")}
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </Modal>
  );
}
