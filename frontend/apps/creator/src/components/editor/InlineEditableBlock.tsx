import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { cn, isImeComposing } from "@inklore/ui";

export interface InlineEditableBlockProps {
  label?: string;
  icon?: React.ReactNode;
  value: string;
  placeholder?: string;
  emptyText?: string;
  minRows?: number;
  singleLine?: boolean;
  fullBleed?: boolean;
  headerExtra?: React.ReactNode;
  renderPreview?: (value: string) => React.ReactNode;
  onSave: (nextValue: string) => Promise<void>;
  className?: string;
}

type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";

export function InlineEditableBlock({
  label,
  icon,
  value,
  placeholder,
  emptyText = "点击直接填写内容...",
  minRows = 3,
  singleLine = false,
  fullBleed = false,
  headerExtra,
  onSave,
  className,
}: InlineEditableBlockProps) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  const draftRef = useRef(value);
  const lastSavedRef = useRef(value);
  const focusedRef = useRef(false);
  const composingRef = useRef(false);
  const inFlightRef = useRef(false);
  const pendingFlushRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const clearTimers = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (savedBadgeTimerRef.current !== null) {
      window.clearTimeout(savedBadgeTimerRef.current);
      savedBadgeTimerRef.current = null;
    }
  };

  useEffect(() => () => clearTimers(), []);

  useEffect(() => {
    if (!focusedRef.current && value !== lastSavedRef.current) {
      lastSavedRef.current = value;
      draftRef.current = value;
      setDraft(value);
      setSaveStatus("idle");
    } else if (value === draftRef.current && value !== lastSavedRef.current) {
      lastSavedRef.current = value;
    }
  }, [value]);

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el || fullBleed) return;
    if (typeof CSS !== "undefined" && CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, minRows * 22)}px`;
  }, [fullBleed, minRows]);

  useLayoutEffect(() => {
    resizeTextarea();
  }, [draft, resizeTextarea]);

  const performSave = useCallback(async (targetValue: string) => {
    if (targetValue === lastSavedRef.current) {
      setSaveStatus((prev) => (prev === "dirty" ? "idle" : prev));
      return;
    }
    if (inFlightRef.current) {
      pendingFlushRef.current = true;
      return;
    }
    inFlightRef.current = true;
    setSaveStatus("saving");
    try {
      await onSaveRef.current(targetValue);
      lastSavedRef.current = targetValue;
      if (draftRef.current === targetValue) {
        setSaveStatus("saved");
        if (savedBadgeTimerRef.current !== null) {
          window.clearTimeout(savedBadgeTimerRef.current);
        }
        savedBadgeTimerRef.current = window.setTimeout(() => {
          setSaveStatus((cur) => (cur === "saved" ? "idle" : cur));
        }, 1800);
      } else {
        setSaveStatus("dirty");
        pendingFlushRef.current = true;
      }
    } catch {
      setSaveStatus("error");
    } finally {
      inFlightRef.current = false;
      if (pendingFlushRef.current && draftRef.current !== lastSavedRef.current) {
        pendingFlushRef.current = false;
        void performSave(draftRef.current);
      } else {
        pendingFlushRef.current = false;
      }
    }
  }, []);

  const scheduleAutoSave = useCallback(
    (nextVal: string) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (nextVal === lastSavedRef.current) {
        setSaveStatus("idle");
        return;
      }
      setSaveStatus("dirty");
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (!composingRef.current) {
          void performSave(draftRef.current);
        }
      }, 800);
    },
    [performSave]
  );

  const flushNow = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (!composingRef.current && draftRef.current !== lastSavedRef.current) {
      void performSave(draftRef.current);
    }
  }, [performSave]);

  const handleChange = (nextVal: string) => {
    draftRef.current = nextVal;
    setDraft(nextVal);
    if (!composingRef.current) {
      scheduleAutoSave(nextVal);
    } else if (nextVal !== lastSavedRef.current) {
      setSaveStatus("dirty");
    }
  };

  const handleBlur = () => {
    focusedRef.current = false;
    setFocused(false);
    flushNow();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      draftRef.current = lastSavedRef.current;
      setDraft(lastSavedRef.current);
      setSaveStatus("idle");
      e.currentTarget.blur();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key.toLowerCase() === "s")) {
      e.preventDefault();
      flushNow();
      return;
    }
    if (e.nativeEvent.isComposing || isImeComposing(e)) return;
    if (singleLine && e.key === "Enter") {
      e.preventDefault();
      flushNow();
      e.currentTarget.blur();
    }
  };

  const effectivePlaceholder = placeholder || emptyText;

  return (
    <section
      className={cn(
        "group w-full transition-colors",
        fullBleed
          ? "flex-1 min-h-0 flex flex-col bg-[var(--bg-paper)]"
          : cn(
              "rounded-xl border px-4 py-3 sm:px-5 sm:py-3.5 space-y-1.5",
              focused
                ? "border-[var(--action-primary)]/45 bg-[var(--bg-surface)]/80"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 hover:border-[var(--border-control)]"
            ),
        className
      )}
    >
      {(label || headerExtra || saveStatus !== "idle") && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2",
            fullBleed &&
              "shrink-0 border-b border-[var(--border-subtle)]/70 px-5 sm:px-7 py-2 bg-[var(--bg-surface)]/25"
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            {icon}
            {label && (
              <span className="text-xs font-semibold text-[var(--text-muted)]">{label}</span>
            )}
            {headerExtra}
          </div>

          <div className="flex items-center gap-1.5 text-[11px] shrink-0">
            {saveStatus === "saving" ? (
              <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                <span>保存中</span>
              </span>
            ) : saveStatus === "saved" ? (
              <span className="inline-flex items-center gap-1 text-[var(--status-success)]">
                <Check className="w-3 h-3" aria-hidden="true" />
                <span>已保存</span>
              </span>
            ) : saveStatus === "dirty" ? (
              <span className="text-[var(--text-muted)] opacity-75">输入中…</span>
            ) : saveStatus === "error" ? (
              <button
                type="button"
                onClick={flushNow}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--status-danger)] bg-[var(--status-danger-bg)] hover:opacity-90 cursor-pointer"
              >
                <AlertCircle className="w-3 h-3" aria-hidden="true" />
                <span>保存失败 · 重试</span>
              </button>
            ) : null}
          </div>
        </div>
      )}

      <div
        className={cn(
          fullBleed ? "flex-1 min-h-0 flex flex-col px-5 sm:px-8 py-5" : ""
        )}
      >
        {singleLine ? (
          <input
            type="text"
            value={draft}
            onFocus={() => {
              focusedRef.current = true;
              setFocused(true);
            }}
            onBlur={handleBlur}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              handleChange(e.currentTarget.value);
            }}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={effectivePlaceholder}
            className="w-full border-0 bg-transparent p-0 text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/75 placeholder:italic"
          />
        ) : (
          <textarea
            ref={textareaRef}
            rows={minRows}
            value={draft}
            onFocus={() => {
              focusedRef.current = true;
              setFocused(true);
            }}
            onBlur={handleBlur}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              handleChange(e.currentTarget.value);
            }}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={effectivePlaceholder}
            style={!fullBleed ? { minHeight: `${minRows * 22}px` } : undefined}
            className={cn(
              "w-full resize-none border-0 bg-transparent p-0 text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/75 placeholder:italic",
              fullBleed ? "flex-1 min-h-[320px] font-mono" : "inklore-field-sizing overflow-hidden"
            )}
          />
        )}
      </div>
    </section>
  );
}
