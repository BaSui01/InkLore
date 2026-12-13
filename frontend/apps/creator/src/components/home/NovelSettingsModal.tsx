import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Archive, BookOpen, Copy, FileUp, ImagePlus, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { ApiError, type Novel, type UpdateNovelInput } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { AuthenticatedImage, Button, ErrorPresenter, Input, Modal, Textarea, useToast } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { CopyNovelModal, ImportNovelModal } from "./NovelCopyImportModals";

export interface NovelSettingsModalProps {
  open: boolean;
  novel: Novel | null;
  offline: boolean;
  onClose: () => void;
  onSaved: (updated: Novel) => void;
  onCopied?: (newNovelId?: string) => void;
  onArchived?: () => void;
  onRestored?: () => void;
  onDeleted?: () => void;
}

function parseTagList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const tag = part.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

function serializeTags(tags?: string[]): string {
  return (tags ?? []).filter((t) => t.trim().length > 0).join(", ");
}

export function NovelSettingsModal({
  open,
  novel,
  offline,
  onClose,
  onSaved,
  onCopied,
  onArchived,
  onRestored,
  onDeleted,
}: NovelSettingsModalProps) {
  const { t } = useI18n();
  const toast = useToast();
  const api = useMemo(() => getApiSDK(), []);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const saveLockRef = useRef(false);

  const [currentRevision, setCurrentRevision] = useState(1);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [targetWords, setTargetWords] = useState("0");
  const [completionDate, setCompletionDate] = useState("");
  const [summary, setSummary] = useState("");
  const [logline, setLogline] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [tone, setTone] = useState("");
  const [narrativePov, setNarrativePov] = useState("");
  const [targetAudience, setTargetAudience] = useState("");
  const [coverPrompt, setCoverPrompt] = useState("");
  const [coverFileId, setCoverFileId] = useState<string | null>(null);
  const [coverImgFailed, setCoverImgFailed] = useState(false);

  const [saving, setSaving] = useState(false);
  const [generatingCover, setGeneratingCover] = useState(false);
  const [noImageModelNotice, setNoImageModelNotice] = useState(false);
  const [validationError, setValidationError] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [stateBusy, setStateBusy] = useState<"archive" | "restore" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!open || !novel) return;
    setCurrentRevision(novel.revision);
    setTitle(novel.title ?? "");
    setCategory(novel.category ?? "");
    setTargetWords(String(novel.target_words ?? 0));
    setCompletionDate(novel.target_completion_date ?? "");
    setSummary(novel.summary ?? "");
    setLogline(novel.logline ?? "");
    setTagsInput(serializeTags(novel.tags));
    setTone(novel.tone ?? "");
    setNarrativePov(novel.narrative_pov ?? "");
    setTargetAudience(novel.target_audience ?? "");
    setCoverPrompt(novel.cover_prompt ?? "");
    setCoverFileId(novel.cover_file_id ?? null);
    setCoverImgFailed(false);
    setNoImageModelNotice(false);
    setValidationError(false);
    setError(null);
    setConfirmDelete(false);
    setStateBusy(null);
    const raf = window.requestAnimationFrame(() => titleInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open, novel?.id]);

  const isDirty = useMemo(() => {
    if (!novel) return false;
    return (
      title.trim() !== (novel.title ?? "").trim() ||
      category.trim() !== (novel.category ?? "").trim() ||
      Number(targetWords || 0) !== (novel.target_words ?? 0) ||
      (completionDate || null) !== (novel.target_completion_date ?? null) ||
      summary.trim() !== (novel.summary ?? "").trim() ||
      logline.trim() !== (novel.logline ?? "").trim() ||
      tagsInput.trim() !== serializeTags(novel.tags).trim() ||
      tone.trim() !== (novel.tone ?? "").trim() ||
      narrativePov.trim() !== (novel.narrative_pov ?? "").trim() ||
      targetAudience.trim() !== (novel.target_audience ?? "").trim() ||
      coverPrompt.trim() !== (novel.cover_prompt ?? "").trim() ||
      (coverFileId ?? null) !== (novel.cover_file_id ?? null)
    );
  }, [
    novel,
    title,
    category,
    targetWords,
    completionDate,
    summary,
    logline,
    tagsInput,
    tone,
    narrativePov,
    targetAudience,
    coverPrompt,
    coverFileId,
  ]);

  const buildUpdatePayload = (
    overrideCoverFileId?: string | null,
    overrideCoverPrompt?: string
  ): UpdateNovelInput | null => {
    const parsedTarget = targetWords.trim() === "" ? 0 : Number(targetWords);
    const parsedTags = parseTagList(tagsInput);
    const nextTitle = title.trim();
    const nextSummary = summary.trim();
    const nextCategory = category.trim();
    const nextLogline = logline.trim();
    const nextTone = tone.trim();
    const nextPov = narrativePov.trim();
    const nextAudience = targetAudience.trim();
    const nextPrompt = (overrideCoverPrompt !== undefined ? overrideCoverPrompt : coverPrompt).trim();

    if (
      [...nextTitle].length < 1 ||
      [...nextTitle].length > 120 ||
      [...nextSummary].length > 2000 ||
      [...nextCategory].length > 60 ||
      [...nextLogline].length > 300 ||
      [...nextTone].length > 80 ||
      [...nextPov].length > 60 ||
      [...nextAudience].length > 80 ||
      [...nextPrompt].length > 2000 ||
      parsedTags.some((tag) => [...tag].length < 1 || [...tag].length > 40) ||
      !Number.isSafeInteger(parsedTarget) ||
      parsedTarget < 0 ||
      parsedTarget > 100000000
    ) {
      return null;
    }

    return {
      expected_revision: currentRevision,
      title: nextTitle,
      summary: nextSummary,
      category: nextCategory,
      target_words: parsedTarget,
      target_completion_date: completionDate || null,
      logline: nextLogline,
      tags: parsedTags,
      tone: nextTone,
      narrative_pov: nextPov,
      target_audience: nextAudience,
      cover_file_id: overrideCoverFileId !== undefined ? overrideCoverFileId : coverFileId,
      cover_prompt: nextPrompt,
    };
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!novel || saveLockRef.current || saving || generatingCover || offline) return;

    const payload = buildUpdatePayload();
    if (!payload) {
      setValidationError(true);
      titleInputRef.current?.focus();
      return;
    }

    setValidationError(false);
    setError(null);
    setConfirmDelete(false);
    setStateBusy(null);
    saveLockRef.current = true;
    setSaving(true);
    try {
      const updated = await api.content.updateNovel(novel.id, payload, crypto.randomUUID());
      setCurrentRevision(updated.revision);
      toast.success(t("home.novelSettingsSaved"));
      onSaved(updated);
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const handleGenerateCover = async () => {
    if (!novel || generatingCover || saving || offline) return;
    setError(null);
    setNoImageModelNotice(false);
    setGeneratingCover(true);
    try {
      const models = await api.llm.listModels({ limit: 50 });
      const imgModel = (models || []).find(
        (m) => m.model_type === "image" && m.enabled !== false && m.status !== "offline"
      );
      if (!imgModel) {
        setNoImageModelNotice(true);
        return;
      }

      const fallbackPrompt = [
        title.trim() ? `小说《${title.trim()}》竖版封面设计` : "",
        category.trim() ? `题材：${category.trim()}` : "",
        tone.trim() ? `氛围基调：${tone.trim()}` : "",
        logline.trim() || summary.trim(),
      ]
        .filter(Boolean)
        .join("，");
      const finalPrompt = coverPrompt.trim() || fallbackPrompt || "东方小说精装封面插画，氛围光影，无文字";

      const res = await api.llm.generateImage(
        {
          model_id: imgModel.id,
          prompt: finalPrompt,
          aspect_ratio: "3:4",
          task_key: "novel_image",
        },
        crypto.randomUUID()
      );
      const generatedFileId = res?.images?.[0]?.file_id;
      if (!generatedFileId) {
        throw new ApiError({ httpStatus: 502, code: "llm.image_generation_empty" });
      }

      setCoverFileId(generatedFileId);
      setCoverImgFailed(false);
      if (!coverPrompt.trim()) {
        setCoverPrompt(finalPrompt);
      }

      const persistPayload = buildUpdatePayload(generatedFileId, coverPrompt.trim() || finalPrompt);
      if (persistPayload) {
        const updated = await api.content.updateNovel(novel.id, persistPayload, crypto.randomUUID());
        setCurrentRevision(updated.revision);
        onSaved(updated);
        toast.success(t("home.novelSettingsSaved"));
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setGeneratingCover(false);
    }
  };

  const handleRefreshRevision = async () => {
    if (!novel) return;
    try {
      const latest = await api.content.getNovel(novel.id);
      setCurrentRevision(latest.revision);
      setError(null);
    } catch (cause) {
      setError(cause);
    }
  };

  const handleStateAction = async (action: "archive" | "restore" | "delete") => {
    if (!novel || stateBusy || saving || generatingCover) return;
    setStateBusy(action);
    setError(null);
    try {
      const key = crypto.randomUUID();
      if (action === "archive") {
        await api.content.archiveNovel(novel.id, currentRevision, key);
        toast.success(`已归档《${novel.title}》`);
        onArchived?.();
        onClose();
      } else if (action === "restore") {
        await api.content.restoreNovel(novel.id, currentRevision, key);
        toast.success(`已恢复《${novel.title}》`);
        onRestored?.();
        onClose();
      } else {
        await api.content.deleteNovel(novel.id, currentRevision, key);
        toast.success(`已将《${novel.title}》移至回收站（30 天内可恢复）`);
        onDeleted?.();
        onClose();
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setStateBusy(null);
    }
  };

  if (!novel) return null;

  const coverUrl = coverFileId ? `/v1/platform/files/${coverFileId}/download` : "";
  const anyBusy = saving || generatingCover || stateBusy !== null;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!anyBusy) onClose();
      }}
      dirty={isDirty}
      maxWidth="2xl"
      title={t("home.novelSettings")}
      subtitle={novel.title}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Copy className="w-3.5 h-3.5" />}
              onClick={() => setCopyOpen(true)}
              disabled={offline || anyBusy}
            >
              复制为新书
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<FileUp className="w-3.5 h-3.5" />}
              onClick={() => setImportOpen(true)}
              disabled={offline || anyBusy}
            >
              导入章节
            </Button>
            {novel.status === "active" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                icon={<Archive className="w-3.5 h-3.5" />}
                loading={stateBusy === "archive"}
                onClick={() => void handleStateAction("archive")}
                disabled={offline || anyBusy}
              >
                归档
              </Button>
            )}
            {(novel.status === "archived" || novel.status === "deleted") && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                loading={stateBusy === "restore"}
                onClick={() => void handleStateAction("restore")}
                disabled={offline || anyBusy}
              >
                恢复创作
              </Button>
            )}
            {novel.status !== "deleted" &&
              (confirmDelete ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] px-2 py-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    icon={<Trash2 className="w-3.5 h-3.5" />}
                    loading={stateBusy === "delete"}
                    onClick={() => void handleStateAction("delete")}
                    disabled={offline || anyBusy}
                  >
                    确认移至回收站
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmDelete(false)}
                    disabled={anyBusy}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />}
                  onClick={() => setConfirmDelete(true)}
                  disabled={offline || anyBusy}
                  className="text-[var(--status-danger)]"
                >
                  删除
                </Button>
              ))}
          </div>
          <div className="flex items-center gap-2.5">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={anyBusy}
            >
              {t("home.cancel")}
            </Button>
            <Button
              type="submit"
              form="novel-settings-form"
              variant="primary"
              loading={saving}
              disabled={offline || anyBusy}
            >
              {t("knowledge.saveDoc")}
            </Button>
          </div>
        </div>
      }
    >
      <form
        id="novel-settings-form"
        onSubmit={handleSave}
        aria-busy={saving || generatingCover}
        className="space-y-5"
      >
        {validationError && (
          <p
            className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 px-3 py-2 text-xs font-medium text-[var(--status-danger)]"
            role="alert"
          >
            {t("home.create.validation")}
          </p>
        )}

        {error != null && (
          <ErrorPresenter
            error={error}
            variant="inline"
            onRetry={() => void handleRefreshRevision()}
            onResolveConflict={() => void handleRefreshRevision()}
          />
        )}

        {noImageModelNotice && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 px-3.5 py-2.5 text-xs text-[var(--status-warning)]"
          >
            <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{t("home.coverNoImageModel")}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-5 md:grid-cols-[180px_minmax(0,1fr)]">
          {/* Cover Preview & AI Cover Trigger */}
          <div className="space-y-2.5">
            <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] flex flex-col items-center justify-center text-center">
              {coverUrl && !coverImgFailed ? (
                <AuthenticatedImage
                  src={coverUrl}
                  alt={title || novel.title}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                  onError={() => setCoverImgFailed(true)}
                />
              ) : (
                <div className="flex flex-col items-center gap-2 px-4 text-[var(--text-muted)]">
                  <BookOpen size={28} strokeWidth={1.3} aria-hidden="true" />
                  <span className="text-xs font-medium text-[var(--text-secondary)] line-clamp-2">
                    {title || novel.title}
                  </span>
                </div>
              )}
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full"
              loading={generatingCover}
              disabled={offline || saving}
              onClick={() => void handleGenerateCover()}
              icon={generatingCover ? <Sparkles size={14} /> : <ImagePlus size={14} />}
            >
              {generatingCover ? t("home.generatingCover") : t("home.generateCoverBtn")}
            </Button>

            {coverFileId && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                disabled={saving || generatingCover}
                onClick={() => setCoverFileId(null)}
                icon={<Trash2 size={13} />}
              >
                {t("ui.clearAll")}
              </Button>
            )}
          </div>

          {/* Metadata Form */}
          <div className="space-y-3.5 min-w-0">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="ns-title" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("home.create.name")}
                </label>
                <Input
                  ref={titleInputRef}
                  id="ns-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  maxLength={120}
                  disabled={saving}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="ns-category" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("home.create.category")}
                </label>
                <Input
                  id="ns-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  maxLength={60}
                  disabled={saving}
                  placeholder={t("home.create.categoryPlaceholder")}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="ns-logline" className="block text-xs font-medium text-[var(--text-primary)]">
                {t("home.logline")}
              </label>
              <Input
                id="ns-logline"
                value={logline}
                onChange={(e) => setLogline(e.target.value)}
                maxLength={300}
                disabled={saving}
                placeholder={t("home.loglinePh")}
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="ns-tags" className="block text-xs font-medium text-[var(--text-primary)]">
                {t("home.tags")}
              </label>
              <Input
                id="ns-tags"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                disabled={saving}
                placeholder={t("home.tagsPh")}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="ns-tone" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("home.tone")}
                </label>
                <Input
                  id="ns-tone"
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  maxLength={80}
                  disabled={saving}
                  placeholder={t("home.tonePh")}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="ns-pov" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("home.pov")}
                </label>
                <Input
                  id="ns-pov"
                  value={narrativePov}
                  onChange={(e) => setNarrativePov(e.target.value)}
                  maxLength={60}
                  disabled={saving}
                  placeholder={t("home.povPh")}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="ns-audience" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("home.audience")}
                </label>
                <Input
                  id="ns-audience"
                  value={targetAudience}
                  onChange={(e) => setTargetAudience(e.target.value)}
                  maxLength={80}
                  disabled={saving}
                  placeholder={t("home.audiencePh")}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="ns-target-words" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("home.create.target")}
                </label>
                <Input
                  id="ns-target-words"
                  type="number"
                  min="0"
                  max="100000000"
                  step="1"
                  value={targetWords}
                  onChange={(e) => setTargetWords(e.target.value)}
                  disabled={saving}
                  className="tabular-nums"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="ns-completion-date" className="block text-xs font-medium text-[var(--text-primary)]">
                  {t("writing.targetDate")}
                </label>
                <Input
                  id="ns-completion-date"
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  value={completionDate}
                  onChange={(e) => setCompletionDate(e.target.value)}
                  disabled={saving}
                  className="tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="ns-summary" className="block text-xs font-medium text-[var(--text-primary)]">
                {t("home.create.summary")}
              </label>
              <Textarea
                id="ns-summary"
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                maxLength={2000}
                disabled={saving}
                placeholder={t("home.ideaPlaceholder")}
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="ns-cover-prompt" className="block text-xs font-medium text-[var(--text-primary)]">
                {t("home.coverPrompt")}
              </label>
              <Textarea
                id="ns-cover-prompt"
                rows={2}
                value={coverPrompt}
                onChange={(e) => setCoverPrompt(e.target.value)}
                maxLength={2000}
                disabled={saving || generatingCover}
                placeholder={t("home.coverPromptPh")}
              />
            </div>
          </div>
        </div>
      </form>
      <CopyNovelModal
        open={copyOpen}
        novel={novel}
        onClose={() => setCopyOpen(false)}
        onCopied={onCopied}
      />
      <ImportNovelModal
        open={importOpen}
        novel={novel}
        onClose={() => setImportOpen(false)}
        onImported={() => onCopied?.()}
      />
    </Modal>
  );
}
