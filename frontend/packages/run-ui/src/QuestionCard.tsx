import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  type AgentQuestion,
  type AnswerQuestionInput,
  type ScalarOrArrayQuestionSchema,
  type SubQuestionSpec,
  isApiError,
  isNetworkError,
} from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";
import { Button, ErrorPresenter, Textarea, cn, useImeComposition } from "@inklore/ui";
import { getApiSDK } from "@inklore/transport";

type QuestionOption = AgentQuestion["options"][number];

interface QuestionDraft {
  selected: string[];
  text: string;
  useCustom: boolean;
  customText: string;
}

const EMPTY_DRAFT: QuestionDraft = {
  selected: [],
  text: "",
  useCustom: false,
  customText: "",
};

const FREE_TEXT_MAX_LENGTH = 8000;
const CUSTOM_OPTION_MAX_LENGTH = 4000;

interface ScalarValidationResult {
  answer: string | string[];
  valid: boolean;
  errorReason?: "empty" | "too_long" | "invalid";
  length?: number;
  maxLength?: number;
}

function splitOptionLabel(text: string): { title: string; detail?: string } {
  const trimmed = text.trim();
  const match = /^([^（(]+?)\s*[（(]([^）)]+)[）)]$/.exec(trimmed);
  if (match && match[1].trim() && match[2].trim()) {
    return { title: match[1].trim(), detail: match[2].trim() };
  }
  return { title: trimmed };
}

function getChoiceValues(schema: ScalarOrArrayQuestionSchema): string[] | null {
  if (schema.type === "array") return schema.items.enum;
  if ("enum" in schema) return schema.enum;
  return null;
}

function buildEffectiveScalarAnswer(
  schema: ScalarOrArrayQuestionSchema,
  draft: QuestionDraft
): ScalarValidationResult {
  const choices = getChoiceValues(schema);
  if (schema.type === "array") {
    const orderedPresets = choices ? choices.filter((v) => draft.selected.includes(v)) : [];
    const customTrimmed = draft.customText.trim();
    const allowCustom = schema.allow_custom === true;
    const out = [...orderedPresets];
    if (allowCustom && draft.useCustom) {
      const customLen = [...customTrimmed].length;
      if (!customTrimmed) {
        return { answer: out, valid: false, errorReason: "empty", length: 0, maxLength: CUSTOM_OPTION_MAX_LENGTH };
      }
      if (customLen > CUSTOM_OPTION_MAX_LENGTH) {
        return { answer: out, valid: false, errorReason: "too_long", length: customLen, maxLength: CUSTOM_OPTION_MAX_LENGTH };
      }
      if (!out.includes(customTrimmed)) {
        out.push(customTrimmed);
      }
    }
    const minItems = schema.minItems ?? 0;
    const valid = out.length >= minItems && out.length <= schema.maxItems && out.length <= 20;
    return { answer: out, valid, errorReason: valid ? undefined : "invalid" };
  }

  if ("enum" in schema) {
    const allowCustom = schema.allow_custom === true;
    if (allowCustom && draft.useCustom) {
      const trimmed = draft.customText.trim();
      const len = [...trimmed].length;
      if (len < 1) {
        return { answer: trimmed, valid: false, errorReason: "empty", length: len, maxLength: CUSTOM_OPTION_MAX_LENGTH };
      }
      if (len > CUSTOM_OPTION_MAX_LENGTH) {
        return { answer: trimmed, valid: false, errorReason: "too_long", length: len, maxLength: CUSTOM_OPTION_MAX_LENGTH };
      }
      return { answer: trimmed, valid: true, length: len, maxLength: CUSTOM_OPTION_MAX_LENGTH };
    }
    const picked = draft.selected[0] ?? "";
    const valid = picked !== "" && schema.enum.includes(picked);
    return { answer: picked, valid, errorReason: valid ? undefined : "empty" };
  }

  const effectiveMax = FREE_TEXT_MAX_LENGTH;
  const len = [...draft.text].length;
  const trimmedLen = [...draft.text.trim()].length;
  const minLen = schema.minLength ?? 0;
  if (len > effectiveMax) {
    return { answer: draft.text, valid: false, errorReason: "too_long", length: len, maxLength: effectiveMax };
  }
  if ((minLen > 0 && trimmedLen === 0) || len < minLen) {
    return { answer: draft.text, valid: false, errorReason: "empty", length: len, maxLength: effectiveMax };
  }
  return { answer: draft.text, valid: true, length: len, maxLength: effectiveMax };
}

interface SingleChoiceEditorProps {
  questionKey: string;
  schema: ScalarOrArrayQuestionSchema;
  options: QuestionOption[];
  draft: QuestionDraft;
  disabled: boolean;
  onChange: (updater: (prev: QuestionDraft) => QuestionDraft) => void;
  onSingleCommit?: () => void;
  t: (key: string, ...args: Array<string | number>) => string;
  ime: ReturnType<typeof useImeComposition>;
}

function SingleChoiceEditor({
  questionKey,
  schema,
  options,
  draft,
  disabled,
  onChange,
  onSingleCommit,
  t,
  ime,
}: SingleChoiceEditorProps) {
  const multiple = schema.type === "array";
  const choices = getChoiceValues(schema);
  const allowCustom =
    (schema.type === "array" || "enum" in schema) && schema.allow_custom === true;
  const customInputRef = useRef<HTMLInputElement | null>(null);
  const label = (key: string, fallback: string) => {
    const value = t(key);
    return value === key || !key ? fallback : value;
  };

  if (!choices) {
    const textLen = [...draft.text].length;
    const isTextTooLong = textLen > FREE_TEXT_MAX_LENGTH;
    return (
      <div className="space-y-1.5">
        <Textarea
          aria-label={t("agentQuestion.text")}
          placeholder={t("agentQuestion.textPlaceholder")}
          rows={4}
          disabled={disabled}
          value={draft.text}
          className={cn(
            "max-h-64 resize-y bg-[var(--bg-canvas)]/70 border-[var(--border-decorative)] focus:border-[var(--action-primary)] text-[13px] leading-relaxed",
            isTextTooLong && "border-[var(--status-danger)] focus:border-[var(--status-danger)]"
          )}
          onChange={(e) => {
            const val = e.target.value;
            onChange((prev) => ({ ...prev, text: val }));
          }}
          onCompositionStart={ime.handleCompositionStart}
          onCompositionEnd={ime.handleCompositionEnd}
        />
        <div className="flex items-center justify-between gap-2">
          {isTextTooLong ? (
            <span role="alert" className="text-[11px] font-medium text-[var(--status-danger)]">
              {t("agentQuestion.tooLong", textLen, FREE_TEXT_MAX_LENGTH)}
            </span>
          ) : null}
          <span
            className={cn(
              "ml-auto text-[11px] tabular-nums",
              isTextTooLong ? "font-medium text-[var(--status-danger)]" : "text-[var(--text-muted)]"
            )}
          >
            {textLen} / {FREE_TEXT_MAX_LENGTH}
          </span>
        </div>
      </div>
    );
  }

  const customLen = [...draft.customText.trim()].length;
  const isCustomTooLong = draft.useCustom && customLen > CUSTOM_OPTION_MAX_LENGTH;

  return (
    <div className="space-y-1.5" role={multiple ? "group" : "radiogroup"}>
      <div className="space-y-1">
        {choices.map((value) => {
          const rawLabel = label(
            options.find((option) => option.value === value)?.label_key ?? "",
            value
          );
          const { title, detail } = splitOptionLabel(rawLabel);
          const checked = multiple
            ? draft.selected.includes(value)
            : !draft.useCustom && draft.selected[0] === value;

          return (
            <button
              key={value}
              type="button"
              role={multiple ? "checkbox" : "radio"}
              aria-checked={checked}
              disabled={disabled}
              onClick={() => {
                onChange((prev) => {
                  if (multiple) {
                    const exists = prev.selected.includes(value);
                    return {
                      ...prev,
                      selected: exists
                        ? prev.selected.filter((item) => item !== value)
                        : [...prev.selected, value],
                    };
                  }
                  return { ...prev, selected: [value], useCustom: false };
                });
                if (!multiple) {
                  onSingleCommit?.();
                }
              }}
              className={cn(
                "group flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50",
                checked
                  ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/[0.06]"
                  : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)]/65"
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border transition-colors",
                  multiple ? "rounded-[4px]" : "rounded-full",
                  checked
                    ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                    : "border-[var(--border-control)] bg-transparent group-hover:border-[var(--action-primary)]/60"
                )}
              >
                {checked ? (
                  multiple ? (
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  )
                ) : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium leading-snug text-[var(--text-primary)]">
                  {title}
                </span>
                {detail ? (
                  <span className="mt-0.5 block text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    {detail}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}

        {allowCustom ? (
          <div
            onClick={() => {
              if (disabled) return;
              onChange((prev) => ({
                ...prev,
                selected: multiple ? prev.selected : [],
                useCustom: true,
              }));
              requestAnimationFrame(() => customInputRef.current?.focus());
            }}
            className={cn(
              "group flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors",
              disabled ? "opacity-50 cursor-not-allowed" : "cursor-text",
              draft.useCustom
                ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/[0.06]"
                : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)]/65"
            )}
          >
            <button
              type="button"
              role={multiple ? "checkbox" : "radio"}
              aria-checked={draft.useCustom}
              aria-label={t("agentQuestion.customOption")}
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                if (disabled) return;
                onChange((prev) => {
                  const nextUse = multiple ? !prev.useCustom : true;
                  return {
                    ...prev,
                    selected: multiple ? prev.selected : [],
                    useCustom: nextUse,
                  };
                });
                requestAnimationFrame(() => customInputRef.current?.focus());
              }}
              className={cn(
                "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border transition-colors cursor-pointer",
                multiple ? "rounded-[4px]" : "rounded-full",
                draft.useCustom
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                  : "border-[var(--border-control)] bg-transparent group-hover:border-[var(--action-primary)]/60"
              )}
            >
              {draft.useCustom ? (
                multiple ? (
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                )
              ) : null}
            </button>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-[12.5px] font-medium leading-snug text-[var(--text-secondary)]">
                {t("agentQuestion.customOption")}
              </div>
              <input
                ref={customInputRef}
                key={`custom-${questionKey}`}
                type="text"
                disabled={disabled}
                value={draft.customText}
                placeholder={t("agentQuestion.customPlaceholder")}
                onFocus={() =>
                  onChange((prev) => ({
                    ...prev,
                    selected: multiple ? prev.selected : [],
                    useCustom: true,
                  }))
                }
                onChange={(e) => {
                  const val = e.target.value;
                  onChange((prev) => ({
                    ...prev,
                    selected: multiple ? prev.selected : [],
                    useCustom: true,
                    customText: val,
                  }));
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !ime.shouldBlockKeyAction(e) &&
                    !multiple &&
                    e.currentTarget.value.trim().length > 0 &&
                    onSingleCommit
                  ) {
                    e.preventDefault();
                    onSingleCommit();
                  }
                }}
                onCompositionStart={ime.handleCompositionStart}
                onCompositionEnd={ime.handleCompositionEnd}
                className={cn(
                  "w-full rounded-md border border-[var(--border-decorative)]/80 bg-[var(--bg-canvas)]/75 px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--action-primary)]",
                  isCustomTooLong && "border-[var(--status-danger)] focus:border-[var(--status-danger)]"
                )}
              />
              {draft.useCustom && customLen > 0 ? (
                <div className="flex items-center justify-between gap-2">
                  {isCustomTooLong ? (
                    <span role="alert" className="text-[11px] font-medium text-[var(--status-danger)]">
                      {t("agentQuestion.tooLong", customLen, CUSTOM_OPTION_MAX_LENGTH)}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      "ml-auto text-[11px] tabular-nums",
                      isCustomTooLong ? "font-medium text-[var(--status-danger)]" : "text-[var(--text-muted)]"
                    )}
                  >
                    {customLen} / {CUSTOM_OPTION_MAX_LENGTH}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Owner-only question interaction. Admin audit props never accept this data. */
export function QuestionCard({
  question,
  disabled,
  sourceChanged,
  onRefresh,
  onAnswered,
  onDenied,
  renderMarkdown,
}: {
  question: AgentQuestion;
  disabled: boolean;
  sourceChanged: boolean;
  onRefresh: () => Promise<unknown>;
  onAnswered?: (answered: AgentQuestion) => void;
  onDenied: (error: unknown) => void;
  renderMarkdown?: (content: string) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const api = getApiSDK();
  const [current, setCurrent] = useState(question);
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const [activeTab, setActiveTab] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [invalidMsg, setInvalidMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [now, setNow] = useState(Date.now);
  const locked = useRef(false);
  const intent = useRef<{ key: string; body: AnswerQuestionInput } | null>(null);
  const ime = useImeComposition();

  useEffect(() => {
    setCurrent((value) => (question.revision > value.revision ? question : value));
  }, [question]);

  useEffect(() => {
    setDrafts({});
    setActiveTab(0);
    setInvalidMsg(null);
  }, [question.id]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const schema = current.response_schema;
  const isBatch = schema.type === "object";
  const subQuestions: SubQuestionSpec[] = useMemo(
    () => (isBatch ? schema.questions : []),
    [isBatch, schema]
  );

  const safeTab = Math.min(activeTab, Math.max(0, subQuestions.length - 1));
  const activeSub = isBatch ? subQuestions[safeTab] : null;
  const expired = Date.parse(current.expires_at) <= now;
  const closed = current.status !== "open" || expired;
  const blocked = busy || disabled || sourceChanged || closed;
  const label = (key: string, fallback: string) => {
    const value = t(key);
    return value === key || !key ? fallback : value;
  };

  const getDraft = (id: string): QuestionDraft => drafts[id] ?? EMPTY_DRAFT;
  const updateDraft = (id: string, updater: (prev: QuestionDraft) => QuestionDraft) => {
    setInvalidMsg(null);
    setDrafts((prev) => ({
      ...prev,
      [id]: updater(prev[id] ?? EMPTY_DRAFT),
    }));
  };

  const batchStatus = useMemo(() => {
    if (!isBatch) return { answeredCount: 0, allValid: false, missingIndexes: [] as number[] };
    let answeredCount = 0;
    const missingIndexes: number[] = [];
    subQuestions.forEach((sub, idx) => {
      const res = buildEffectiveScalarAnswer(sub.response_schema, drafts[sub.id] ?? EMPTY_DRAFT);
      if (res.valid) {
        answeredCount += 1;
      } else {
        missingIndexes.push(idx);
      }
    });
    return {
      answeredCount,
      allValid: missingIndexes.length === 0 && subQuestions.length > 0,
      missingIndexes,
    };
  }, [drafts, isBatch, subQuestions]);

  const singleResult = useMemo(() => {
    if (isBatch) return { answer: "" as string | string[], valid: false };
    return buildEffectiveScalarAnswer(schema, drafts[current.id] ?? EMPTY_DRAFT);
  }, [current.id, drafts, isBatch, schema]);

  const reconcile = async () => {
    const fresh = await api.agent.getQuestion(current.run_id, current.id);
    setCurrent(fresh);
    if (fresh.status !== "open") {
      intent.current = null;
      setUncertain(false);
      setDrafts({});
    }
    await onRefresh();
    return fresh;
  };

  const refresh = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await reconcile();
      setError(null);
    } catch (cause) {
      setError(cause);
      if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) onDenied(cause);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current || blocked || ime.isComposingRef.current || ime.justEndedRef.current) return;

    if (!intent.current) {
      if (isBatch) {
        if (!batchStatus.allValid) {
          const firstMissing = batchStatus.missingIndexes[0] ?? 0;
          setActiveTab(firstMissing);
          setInvalidMsg(t("agentQuestion.incompleteBatch", batchStatus.missingIndexes.length));
          return;
        }
        const answerMap: Record<string, string | string[]> = {};
        for (const sub of subQuestions) {
          answerMap[sub.id] = buildEffectiveScalarAnswer(
            sub.response_schema,
            getDraft(sub.id)
          ).answer;
        }
        intent.current = {
          key: crypto.randomUUID(),
          body: { expected_revision: current.revision, question_version: 1, answer: answerMap },
        };
      } else {
        if (!singleResult.valid) {
          setInvalidMsg(t("agentQuestion.invalid"));
          return;
        }
        intent.current = {
          key: crypto.randomUUID(),
          body: {
            expected_revision: current.revision,
            question_version: 1,
            answer: singleResult.answer,
          },
        };
      }
    }

    locked.current = true;
    setBusy(true);
    setError(null);
    setInvalidMsg(null);
    try {
      const answered = await api.agent.answerQuestion(
        current.run_id,
        current.id,
        intent.current.body,
        intent.current.key
      );
      setCurrent(answered);
      setDrafts({});
      intent.current = null;
      setUncertain(false);
      onAnswered?.(answered);
      await onRefresh();
    } catch (cause) {
      setError(cause);
      if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) {
        onDenied(cause);
        return;
      }
      const unknown =
        isNetworkError(cause) ||
        (isApiError(cause) && (cause.httpStatus >= 500 || cause.code === "platform.operation_in_progress"));
      setUncertain(unknown && !!intent.current);
      if (!unknown) intent.current = null;
      if (isApiError(cause) && cause.httpStatus === 409 && cause.code !== "platform.operation_in_progress") {
        try {
          await reconcile();
        } catch (refreshError) {
          setError(refreshError);
          if (isApiError(refreshError) && [401, 403, 404].includes(refreshError.httpStatus)) {
            onDenied(refreshError);
          }
        }
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const renderMarkdownBlock = (text: string) =>
    renderMarkdown ? (
      <div className="text-[13px] leading-relaxed text-[var(--text-primary)]">
        {renderMarkdown(text)}
      </div>
    ) : (
      <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">
        {text}
      </p>
    );

  const showRefresh = error != null || sourceChanged || closed || uncertain;

  return (
    <section
      className="relative pl-3.5 py-1 space-y-3 break-words"
      aria-labelledby={`question-${current.id}`}
      data-testid="agent-question"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-gradient-to-b from-[var(--accent-gold)] via-[var(--action-primary)]/45 to-transparent"
      />

      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 id={`question-${current.id}`} className="text-[13px] font-semibold text-[var(--text-primary)]">
            {label(current.title_key, t("agentQuestion.title"))}
          </h3>
          <span className="text-[11.5px] text-[var(--text-muted)]">
            {label(current.help_key, t("agentQuestion.help"))}
          </span>
        </div>
        {isBatch && !closed ? (
          <span className="text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
            {t("agentQuestion.answeredCount", batchStatus.answeredCount, subQuestions.length)}
          </span>
        ) : null}
      </header>

      {current.context_summary ? renderMarkdownBlock(current.context_summary) : null}

      {sourceChanged ? (
        <p role="alert" className="text-xs font-medium text-[var(--status-danger)]">
          {t("agentQuestion.sourceChanged")}
        </p>
      ) : null}

      {closed ? (
        <p role="status" className="text-xs font-medium text-[var(--text-secondary)]">
          {t(`agentQuestion.${expired && current.status === "open" ? "expired" : current.status}`)}
        </p>
      ) : (
        <form
          onSubmit={submit}
          className="space-y-3"
          aria-busy={busy}
          onKeyDown={(event) => {
            if (event.key === "Enter" && ime.shouldBlockKeyAction(event)) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          {isBatch && activeSub ? (
            <div className="space-y-3">
              <div
                role="tablist"
                aria-label={t("agentQuestion.title")}
                className="flex flex-wrap items-center gap-1 border-b border-[var(--border-subtle)]/70 pb-2"
              >
                {subQuestions.map((sub, idx) => {
                  const subResult = buildEffectiveScalarAnswer(
                    sub.response_schema,
                    getDraft(sub.id)
                  );
                  const done = subResult.valid;
                  const tooLong = subResult.errorReason === "too_long";
                  const active = idx === safeTab;
                  const tabTitle = sub.tab_label.trim() || t("agentQuestion.tabFallback", idx + 1);
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setInvalidMsg(null);
                        setActiveTab(idx);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                        active
                          ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                      )}
                    >
                      <span className="tabular-nums opacity-70">{idx + 1}.</span>
                      <span>{tabTitle}</span>
                      {done ? (
                        <svg
                          aria-hidden="true"
                          width="11"
                          height="11"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="var(--status-success)"
                          strokeWidth="2.75"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            tooLong ? "bg-[var(--status-danger)]" : "bg-[var(--accent-gold)]/85"
                          )}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <fieldset disabled={blocked || uncertain} className="space-y-2.5 min-w-0">
                {renderMarkdownBlock(activeSub.prompt)}
                <SingleChoiceEditor
                  questionKey={`${current.id}-${activeSub.id}`}
                  schema={activeSub.response_schema}
                  options={activeSub.options}
                  draft={getDraft(activeSub.id)}
                  disabled={blocked || uncertain}
                  onChange={(updater) => updateDraft(activeSub.id, updater)}
                  onSingleCommit={() => {
                    if (subQuestions.length <= 1) return;
                    const nextPending = subQuestions.findIndex(
                      (sub, idx) =>
                        idx > safeTab &&
                        !buildEffectiveScalarAnswer(sub.response_schema, getDraft(sub.id)).valid
                    );
                    if (nextPending !== -1) {
                      setActiveTab(nextPending);
                      return;
                    }
                    if (safeTab < subQuestions.length - 1) {
                      setActiveTab(safeTab + 1);
                      return;
                    }
                    const wrapPending = subQuestions.findIndex(
                      (sub, idx) =>
                        idx < safeTab &&
                        !buildEffectiveScalarAnswer(sub.response_schema, getDraft(sub.id)).valid
                    );
                    if (wrapPending !== -1) {
                      setActiveTab(wrapPending);
                    }
                  }}
                  t={t}
                  ime={ime}
                />
              </fieldset>
            </div>
          ) : (
            <fieldset disabled={blocked || uncertain} className="space-y-2 min-w-0">
              <SingleChoiceEditor
                questionKey={current.id}
                schema={schema as ScalarOrArrayQuestionSchema}
                options={current.options}
                draft={getDraft(current.id)}
                disabled={blocked || uncertain}
                onChange={(updater) => updateDraft(current.id, updater)}
                t={t}
                ime={ime}
              />
            </fieldset>
          )}

          {invalidMsg ? (
            <p role="alert" className="text-xs font-medium text-[var(--status-danger)]">
              {invalidMsg}
            </p>
          ) : null}
          {uncertain ? (
            <p role="status" className="text-xs text-[var(--text-secondary)]">
              {t("agentQuestion.unknown")}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {isBatch ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeTab === 0 || busy}
                  onClick={() => setActiveTab((i) => Math.max(0, i - 1))}
                  className="rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
                >
                  {t("agentQuestion.prevQuestion")}
                </button>
                <button
                  type="button"
                  disabled={safeTab >= subQuestions.length - 1 || busy}
                  onClick={() => setActiveTab((i) => Math.min(subQuestions.length - 1, i + 1))}
                  className="rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
                >
                  {t("agentQuestion.nextQuestion")}
                </button>
              </div>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              {showRefresh ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || disabled}
                  onClick={() => void refresh()}
                >
                  {t("agentQuestion.refreshShort")}
                </Button>
              ) : null}
              <Button
                type="submit"
                size="sm"
                loading={busy}
                disabled={blocked || (!uncertain && (isBatch ? !batchStatus.allValid : !singleResult.valid))}
              >
                {uncertain
                  ? t("agentQuestion.retry")
                  : isBatch
                    ? t("agentQuestion.submitAll", batchStatus.answeredCount, subQuestions.length)
                    : t("agentQuestion.submit")}
              </Button>
            </div>
          </div>
        </form>
      )}

      {error != null ? (
        <div className="space-y-1.5">
          <ErrorPresenter error={error} />
          {closed || !showRefresh ? null : (
            <Button size="sm" variant="ghost" disabled={busy || disabled} onClick={() => void refresh()}>
              {t("agentQuestion.refresh")}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}
