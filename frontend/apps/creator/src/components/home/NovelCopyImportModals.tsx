import { useEffect, useState } from "react";
import { Copy, FileUp } from "lucide-react";
import type { ImportItem, Novel, Volume } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { Button, ErrorPresenter, Input, Modal, useToast } from "@inklore/ui";

export interface CopyNovelModalProps {
  open: boolean;
  novel: Novel | null;
  onClose: () => void;
  onCopied?: (newNovelId?: string) => void;
}

export function CopyNovelModal({ open, novel, onClose, onCopied }: CopyNovelModalProps) {
  const api = getApiSDK();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [includePlanning, setIncludePlanning] = useState(true);
  const [includeWorldview, setIncludeWorldview] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (open && novel) {
      setTitle(`${novel.title}（副本）`);
      setIncludePlanning(true);
      setIncludeWorldview(true);
      setError(null);
    }
  }, [open, novel]);

  if (!novel) return null;

  const handleCopy = async () => {
    if (!title.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const job = await api.content.copyNovel(novel.id, {
        expected_revision: novel.revision,
        title: title.trim(),
        include_planning: includePlanning,
        include_worldview: includeWorldview,
      });
      toast.success("已创建作品副本", { description: title.trim() });
      onCopied?.((job as { target_novel_id?: string }).target_novel_id);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="复制作品为新书"
      subtitle={novel.title}
      maxWidth="md"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={submitting}
            disabled={!title.trim()}
            icon={<Copy className="w-3.5 h-3.5" />}
            onClick={() => void handleCopy()}
          >
            确认复制
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        {error != null && <ErrorPresenter error={error} variant="inline" />}
        <div className="space-y-1.5">
          <label className="block font-semibold text-[var(--text-primary)]">新作品标题</label>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            disabled={submitting}
            placeholder="请输入新书名称"
          />
        </div>
        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
          <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={includePlanning}
              onChange={(e) => setIncludePlanning(e.target.checked)}
              className="h-4 w-4 accent-[var(--action-primary)]"
            />
            <span>同步复制大纲节点、节拍、场景与伏笔账本</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={includeWorldview}
              onChange={(e) => setIncludeWorldview(e.target.checked)}
              className="h-4 w-4 accent-[var(--action-primary)]"
            />
            <span>同步复制角色档案、世界观设定与人物关系图谱</span>
          </label>
        </div>
      </div>
    </Modal>
  );
}

export interface ImportNovelModalProps {
  open: boolean;
  novel: Novel | null;
  onClose: () => void;
  onImported?: () => void;
}

export function ImportNovelModal({ open, novel, onClose, onImported }: ImportNovelModalProps) {
  const api = getApiSDK();
  const toast = useToast();
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [volumeId, setVolumeId] = useState("");
  const [novelRev, setNovelRev] = useState(1);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobRev, setJobRev] = useState(1);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!open || !novel) return;
    setJobId(null);
    setItems([]);
    setSelectedIds(new Set());
    setError(null);
    void api.content
      .getOrganization(novel.id)
      .then((org) => {
        setNovelRev(org.novel_revision || novel.revision);
        setVolumes(org.volumes);
        if (org.volumes.length > 0) setVolumeId(org.volumes[0].id);
      })
      .catch((err) => setError(err));
  }, [open, novel]);

  if (!novel) return null;

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    const ext = file.name.toLowerCase().endsWith(".md") ? "md" : "txt";
    setParsing(true);
    setError(null);
    try {
      const uploaded = await api.content.uploadFile(file, "import", novel.id);
      const job = await api.content.createImport(novel.id, {
        expected_revision: novelRev,
        file_id: uploaded.id,
        format: ext,
      });
      const preview = await api.content.previewImport(job.id, 100);
      setJobId(job.id);
      setJobRev(job.revision);
      setItems(preview);
      setSelectedIds(new Set(preview.map((it) => it.id)));
    } catch (err) {
      setError(err);
    } finally {
      setParsing(false);
    }
  };

  const handleCommit = async () => {
    if (!jobId || !volumeId || selectedIds.size === 0 || committing) return;
    setCommitting(true);
    setError(null);
    try {
      await api.content.commitImport(jobId, {
        expected_revision: jobRev,
        expected_novel_revision: novelRev,
        volume_id: volumeId,
        selected_item_ids: Array.from(selectedIds),
      });
      toast.success(`已成功导入 ${selectedIds.size} 章节至当前作品`);
      onImported?.();
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!parsing && !committing) onClose();
      }}
      title="批量导入章节 (.txt / .md)"
      subtitle={novel.title}
      maxWidth="lg"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={parsing || committing}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={committing}
            disabled={!jobId || !volumeId || selectedIds.size === 0}
            icon={<FileUp className="w-3.5 h-3.5" />}
            onClick={() => void handleCommit()}
          >
            确认导入 ({selectedIds.size} 章)
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        {error != null && <ErrorPresenter error={error} variant="inline" />}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="flex flex-col justify-center rounded-xl border border-dashed border-[var(--border-control)] bg-[var(--bg-paper)] p-3 cursor-pointer hover:border-[var(--action-primary)]">
            <span className="font-semibold text-[var(--text-primary)] mb-1">
              {parsing ? "正在上传并智能拆章..." : "选择 .txt 或 .md 文稿文件"}
            </span>
            <input
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              disabled={parsing || committing}
              onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
              className="text-[11px] text-[var(--text-muted)]"
            />
          </label>
          <div className="space-y-1">
            <label className="block font-semibold text-[var(--text-primary)]">导入目标分卷</label>
            <select
              value={volumeId}
              onChange={(e) => setVolumeId(e.target.value)}
              disabled={committing || volumes.length === 0}
              className="h-9 w-full rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
            >
              {volumes.length === 0 ? (
                <option value="">请先在作品中创建分卷</option>
              ) : (
                volumes.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {items.length > 0 && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {items.map((it) => {
              const checked = selectedIds.has(it.id);
              return (
                <label
                  key={it.id}
                  className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 hover:bg-[var(--bg-subtle)]/50"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(it.id)) next.delete(it.id);
                          else next.add(it.id);
                          return next;
                        })
                      }
                      className="h-3.5 w-3.5 accent-[var(--action-primary)]"
                    />
                    <span className="truncate font-medium text-[var(--text-primary)]">{it.title}</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                    {it.word_count.toLocaleString()} 字
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
