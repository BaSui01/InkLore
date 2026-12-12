import { useEffect, useRef, useState } from "react";
import { Compass, Feather, Sparkles } from "lucide-react";
import { ApiError, type CreateNovelInput, type Novel } from "@inklore/contracts";
import { reportSafeDiagnostic, type ApiClient } from "@inklore/transport";
import { Button, Input, Modal, Textarea, cn, isImeComposing } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { HomeNotice } from "./HomeNotice";

export type CreateNovelAgentRole = "architect" | "writer";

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

export function CreateNovelDialog({
  open,
  summary,
  client,
  offline,
  defaultRole = "architect",
  onClose,
  onCreated,
}: {
  open: boolean;
  summary: string;
  client: ApiClient;
  offline: boolean;
  defaultRole?: CreateNovelAgentRole;
  onClose: () => void;
  onCreated: (novel: Novel, role: CreateNovelAgentRole, summaryText: string) => void;
}) {
  const { t } = useI18n();
  const titleInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const attempt = useRef<{ serialized: string; key: string } | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState(summary);
  const [logline, setLogline] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [tone, setTone] = useState("");
  const [narrativePov, setNarrativePov] = useState("");
  const [target, setTarget] = useState("");
  const [completionDate, setCompletionDate] = useState("");
  const [selectedRole, setSelectedRole] = useState<CreateNovelAgentRole>(defaultRole);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (open) {
      setDescription(summary);
      setSelectedRole(defaultRole);
      setInvalid(false);
      setError(null);
      const raf = window.requestAnimationFrame(() => {
        titleInput.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [open, summary, defaultRole]);

  const isDirty = Boolean(
    title.trim() ||
      category.trim() ||
      logline.trim() ||
      tagsInput.trim() ||
      tone.trim() ||
      narrativePov.trim() ||
      target.trim() ||
      completionDate ||
      description.trim() !== summary.trim()
  );

  const handleClose = () => {
    if (lock.current) return;
    onClose();
  };

  const handleFormKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposing(event)) {
      if (event.key === "Enter") {
        event.stopPropagation();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void submit(event);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (lock.current || offline) return;
    const parsedTags = parseTagList(tagsInput);
    const input: CreateNovelInput = {
      title: title.trim(),
      summary: description.trim(),
      category: category.trim(),
      target_words: target === "" ? 0 : Number(target),
      target_completion_date: completionDate || null,
      ...(logline.trim() ? { logline: logline.trim() } : {}),
      ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
      ...(tone.trim() ? { tone: tone.trim() } : {}),
      ...(narrativePov.trim() ? { narrative_pov: narrativePov.trim() } : {}),
    };
    if (
      [...input.title].length < 1 ||
      [...input.title].length > 120 ||
      [...input.summary!].length > 2000 ||
      [...input.category!].length > 60 ||
      [...(input.logline ?? "")].length > 300 ||
      [...(input.tone ?? "")].length > 80 ||
      [...(input.narrative_pov ?? "")].length > 60 ||
      parsedTags.some((tag) => [...tag].length < 1 || [...tag].length > 40) ||
      !Number.isSafeInteger(input.target_words) ||
      input.target_words! < 0 ||
      input.target_words! > 100000000
    ) {
      setInvalid(true);
      titleInput.current?.focus();
      return;
    }
    setInvalid(false);
    setError(null);
    lock.current = true;
    setPending(true);
    const serialized = JSON.stringify(input);
    if (attempt.current?.serialized !== serialized) {
      attempt.current = { serialized, key: crypto.randomUUID() };
    }
    try {
      const response = await client.request<CreateNovelInput, Novel>({
        operationId: "content_createNovel",
        method: "POST",
        path: "/v1/content/novels",
        body: input,
        idempotencyKey: attempt.current!.key,
      });
      const createdNovel = response.data;
      attempt.current = null;
      if (selectedRole === "writer") {
        try {
          const volRes = await client.request<{ title: string; summary: string }, { id: string }>({
            operationId: "content_createVolume",
            method: "POST",
            path: "/v1/content/novels/:novel_id/volumes",
            pathParams: { novel_id: createdNovel.id },
            body: {
              title: t("outline.defaultVolumeTitle"),
              summary: t("outline.defaultVolumeSummary"),
            },
          });
          await client.request<{ volume_id: string; title: string }, { id: string }>({
            operationId: "content_createChapter",
            method: "POST",
            path: "/v1/content/novels/:novel_id/chapters",
            pathParams: { novel_id: createdNovel.id },
            body: {
              volume_id: volRes.data.id,
              title: t("ws.newChapter"),
            },
          });
        } catch (bootstrapErr) {
          reportSafeDiagnostic("creator.writer_bootstrap_chapter_failed", bootstrapErr);
        }
      }
      setTitle("");
      setCategory("");
      setLogline("");
      setTagsInput("");
      setTone("");
      setNarrativePov("");
      setTarget("");
      setCompletionDate("");
      onCreated(createdNovel, selectedRole, input.summary ?? "");
    } catch (cause) {
      setError(cause);
      if (
        cause instanceof ApiError &&
        cause.httpStatus >= 400 &&
        cause.httpStatus < 500 &&
        cause.httpStatus !== 409
      ) {
        attempt.current = null;
      }
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      dirty={isDirty}
      maxWidth="lg"
      title={
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-[var(--action-primary)]">
            <Feather size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="home-create-title" className="inklore-brand-serif text-lg font-semibold leading-snug text-[var(--text-primary)]">
              {selectedRole === "writer" ? t("home.create.writerTitle") : t("home.create.architectTitle")}
            </h2>
            <p className="mt-0.5 text-xs font-normal text-[var(--text-muted)]">
              {selectedRole === "writer" ? t("home.create.writerSubtitle") : t("home.create.architectSubtitle")}
            </p>
          </div>
        </div>
      }
      footer={
        <div className="flex w-full items-center justify-end gap-2.5">
          <Button type="button" variant="outline" onClick={handleClose} disabled={pending}>
            {t("home.cancel")}
          </Button>
          <Button
            type="submit"
            form="home-create-novel-form"
            variant="primary"
            loading={pending}
            disabled={offline}
          >
            {selectedRole === "writer" ? t("home.create.writerSubmit") : t("home.create.architectSubmit")}
          </Button>
        </div>
      }
    >
      <form
        id="home-create-novel-form"
        onSubmit={submit}
        onKeyDown={handleFormKeyDown}
        aria-busy={pending}
        aria-labelledby="home-create-title"
        className="space-y-4"
      >
        {invalid && (
          <p
            className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 px-3 py-2 text-xs font-medium text-[var(--status-danger)]"
            role="alert"
            id="home-create-error"
          >
            {t("home.create.validation")}
          </p>
        )}
        {error != null && <HomeNotice error={error} />}
        {offline && (
          <p
            className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 px-3 py-2 text-xs font-medium text-[var(--status-warning)]"
            role="status"
          >
            {t("home.offline")}
          </p>
        )}

        <div className="space-y-1.5">
          <label
            htmlFor="home-novel-title"
            className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)]"
          >
            <span>{t("home.create.name")}</span>
            <span className="text-[11px] font-normal text-[var(--text-muted)]">
              {t("home.create.required")}
            </span>
          </label>
          <Input
            ref={titleInput}
            id="home-novel-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            disabled={pending}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? "home-create-error" : undefined}
            placeholder={t("home.create.namePlaceholder")}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="home-category"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              {t("home.create.category")}
            </label>
            <Input
              id="home-category"
              value={category}
              disabled={pending}
              onChange={(e) => setCategory(e.target.value)}
              placeholder={t("home.create.categoryPlaceholder")}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="home-target"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              {t("home.create.target")}
            </label>
            <Input
              id="home-target"
              type="number"
              min="0"
              max="100000000"
              step="1"
              disabled={pending}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder={t("home.create.targetPlaceholder")}
              className="tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="home-completion-date"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              {t("writing.targetDate")}
            </label>
            <Input
              id="home-completion-date"
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={completionDate}
              disabled={pending}
              onChange={(e) => setCompletionDate(e.target.value)}
              className="tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="home-tags"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              {t("home.tags")}
            </label>
            <Input
              id="home-tags"
              value={tagsInput}
              disabled={pending}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder={t("home.tagsPh")}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="home-logline"
            className="block text-xs font-medium text-[var(--text-primary)]"
          >
            {t("home.logline")}
          </label>
          <Input
            id="home-logline"
            value={logline}
            disabled={pending}
            onChange={(e) => setLogline(e.target.value)}
            placeholder={t("home.loglinePh")}
            maxLength={300}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="home-tone"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              {t("home.tone")}
            </label>
            <Input
              id="home-tone"
              value={tone}
              disabled={pending}
              onChange={(e) => setTone(e.target.value)}
              placeholder={t("home.tonePh")}
              maxLength={80}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="home-pov"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              {t("home.pov")}
            </label>
            <Input
              id="home-pov"
              value={narrativePov}
              disabled={pending}
              onChange={(e) => setNarrativePov(e.target.value)}
              placeholder={t("home.povPh")}
              maxLength={60}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="home-summary"
            className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)]"
          >
            <span>{t("home.create.summary")}</span>
            <span className="text-[11px] font-normal text-[var(--text-muted)] tabular-nums">
              {t("home.create.summaryLimit")}
            </span>
          </label>
          <Textarea
            id="home-summary"
            rows={4}
            value={description}
            disabled={pending}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("home.ideaPlaceholder")}
          />
        </div>

        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-[var(--text-primary)]">
            {t("home.create.agentModeLabel")}
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => setSelectedRole("architect")}
              className={cn(
                "flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors cursor-pointer",
                selectedRole === "architect"
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                  : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              )}
            >
              <Compass size={14} aria-hidden="true" className="shrink-0" />
              <span>{t("home.create.agentModeArchitect")}</span>
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setSelectedRole("writer")}
              className={cn(
                "flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors cursor-pointer",
                selectedRole === "writer"
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                  : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              )}
            >
              <Sparkles size={14} aria-hidden="true" className="shrink-0" />
              <span>{t("home.create.agentModeWriter")}</span>
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
