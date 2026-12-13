import React, { useMemo, useState } from "react";
import type { ClarificationQuestion, ClarificationSubmission } from "../types";

export interface ClarificationTabsProps {
  title: string;
  statusLabel: string;
  recommendedLabel: string;
  customLabel: string;
  customPlaceholder: string;
  prevLabel: string;
  nextLabel: string;
  useAllRecommendedLabel: string;
  submitLabel: (answered: number, total: number) => string;
  questions: ClarificationQuestion[];
  onSubmit: (submission: ClarificationSubmission) => void;
}

export const ClarificationTabs: React.FC<ClarificationTabsProps> = ({
  title,
  statusLabel,
  recommendedLabel,
  customLabel,
  customPlaceholder,
  prevLabel,
  nextLabel,
  useAllRecommendedLabel,
  submitLabel,
  questions,
  onSubmit,
}) => {
  const [activeTab, setActiveTab] = useState(0);
  const [answers, setAnswers] = useState<Record<string, { optionId: string; customText?: string }>>(() => {
    const init: Record<string, { optionId: string; customText?: string }> = {};
    questions.forEach((q) => {
      const rec = q.options.find((o) => o.recommended);
      if (rec) init[q.id] = { optionId: rec.id };
    });
    return init;
  });

  const currentQ = questions[Math.min(activeTab, Math.max(0, questions.length - 1))];
  const currentAns = currentQ ? answers[currentQ.id] : undefined;

  const answeredCount = useMemo(
    () =>
      questions.filter((q) => {
        const a = answers[q.id];
        if (!a) return false;
        return a.optionId !== "__custom__" || Boolean(a.customText?.trim());
      }).length,
    [answers, questions]
  );

  if (!currentQ) return null;

  const handleUseAllRecommended = () => {
    const next: Record<string, { optionId: string; customText?: string }> = {};
    questions.forEach((q) => {
      const rec = q.options.find((o) => o.recommended) || q.options[0];
      if (rec) next[q.id] = { optionId: rec.id };
    });
    setAnswers(next);
  };

  return (
    <div className="ink-inline-hitl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-xs font-semibold text-[var(--text-primary)]">{title}</strong>
        <span className="rounded-full bg-[var(--status-warning-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-warning)]">
          {statusLabel}
        </span>
      </div>

      <div className="ink-hitl-tabs">
        {questions.map((q, idx) => {
          const a = answers[q.id];
          const done = Boolean(a && (a.optionId !== "__custom__" || a.customText?.trim()));
          return (
            <button
              key={q.id}
              type="button"
              className={`ink-hitl-tab ${idx === activeTab ? "active" : ""}`}
              onClick={() => setActiveTab(idx)}
            >
              <span>{`${idx + 1}. ${q.tabLabel}`}</span>
              {done ? (
                <svg className="ink-ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--status-success)" strokeWidth="2.5">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-gold)]" />
              )}
            </button>
          );
        })}
      </div>

      <div className="text-xs font-semibold text-[var(--text-primary)]">{currentQ.prompt}</div>

      <div className="flex flex-col gap-1.5">
        {currentQ.options.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`ink-hitl-opt ${currentAns?.optionId === opt.id ? "selected" : ""}`}
            onClick={() => setAnswers((prev) => ({ ...prev, [currentQ.id]: { optionId: opt.id } }))}
          >
            <div className="flex items-center justify-between gap-2 text-xs font-semibold">
              <span>{opt.label}</span>
              {opt.recommended ? (
                <span className="rounded-full bg-[var(--status-success-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-success)]">
                  {recommendedLabel}
                </span>
              ) : null}
            </div>
            {opt.description ? (
              <div className="text-[11px] font-normal text-[var(--text-muted)]">{opt.description}</div>
            ) : null}
          </button>
        ))}

        {currentQ.allowCustomInput !== false ? (
          <div className={`ink-hitl-custom ${currentAns?.optionId === "__custom__" ? "selected" : ""}`}>
            <span className="whitespace-nowrap text-[11.5px] font-semibold text-[var(--text-secondary)]">
              {customLabel}
            </span>
            <input
              type="text"
              className="flex-1 border-none bg-transparent text-xs text-[var(--text-primary)] outline-none"
              placeholder={customPlaceholder}
              value={currentAns?.optionId === "__custom__" ? currentAns.customText ?? "" : ""}
              onFocus={() =>
                setAnswers((prev) => ({
                  ...prev,
                  [currentQ.id]: { optionId: "__custom__", customText: prev[currentQ.id]?.customText ?? "" },
                }))
              }
              onChange={(e) =>
                setAnswers((prev) => ({
                  ...prev,
                  [currentQ.id]: { optionId: "__custom__", customText: e.target.value },
                }))
              }
            />
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={activeTab === 0}
            className="rounded-md border border-[var(--border-decorative)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] disabled:opacity-40"
            onClick={() => setActiveTab((i) => Math.max(0, i - 1))}
          >
            {prevLabel}
          </button>
          <button
            type="button"
            disabled={activeTab === questions.length - 1}
            className="rounded-md border border-[var(--border-decorative)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] disabled:opacity-40"
            onClick={() => setActiveTab((i) => Math.min(questions.length - 1, i + 1))}
          >
            {nextLabel}
          </button>
          <button
            type="button"
            className="rounded-md px-2 py-1 text-[11px] font-semibold text-[var(--action-primary)] hover:bg-[var(--bg-subtle)]"
            onClick={handleUseAllRecommended}
          >
            {useAllRecommendedLabel}
          </button>
        </div>
        <button
          type="button"
          className="rounded-lg bg-[var(--action-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--action-on-primary)] hover:opacity-95"
          onClick={() => onSubmit({ answers })}
        >
          {submitLabel(answeredCount, questions.length)}
        </button>
      </div>
    </div>
  );
};
