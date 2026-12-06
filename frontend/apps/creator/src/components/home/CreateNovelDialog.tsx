import { useEffect, useRef, useState } from "react";
import { Feather } from "lucide-react";
import { ApiError, type CreateNovelInput, type Novel } from "@inklore/contracts";
import { type ApiClient } from "@inklore/transport";
import { Button, Input, Modal, Textarea, isImeComposing } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { HomeNotice } from "./HomeNotice";

export function CreateNovelDialog({
  open,
  summary,
  client,
  offline,
  onClose,
  onCreated,
}: {
  open: boolean;
  summary: string;
  client: ApiClient;
  offline: boolean;
  onClose: () => void;
  onCreated: (novel: Novel) => void;
}) {
  const { t } = useI18n();
  const titleInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const attempt = useRef<{ serialized: string; key: string } | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState(summary);
  const [target, setTarget] = useState("");
  const [completionDate, setCompletionDate] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (open) {
      setDescription(summary);
      setInvalid(false);
      setError(null);
      const raf = window.requestAnimationFrame(() => {
        titleInput.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [open, summary]);

  const isDirty = Boolean(
    title.trim() ||
      category.trim() ||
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
    const input: CreateNovelInput = {
      title: title.trim(),
      summary: description.trim(),
      category: category.trim(),
      target_words: target === "" ? 0 : Number(target),
      target_completion_date: completionDate || null,
    };
    if (
      [...input.title].length < 1 ||
      [...input.title].length > 120 ||
      [...input.summary!].length > 2000 ||
      [...input.category!].length > 60 ||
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
      onCreated(response.data);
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
              {t("home.create.title")}
            </h2>
            <p className="mt-0.5 text-xs font-normal text-[var(--text-muted)]">
              {t("home.create.subtitle")}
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
            {t("home.create.submit")}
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
            rows={5}
            value={description}
            disabled={pending}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("home.ideaPlaceholder")}
          />
        </div>

        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
          {t("home.create.help")}
        </p>
      </form>
    </Modal>
  );
}
