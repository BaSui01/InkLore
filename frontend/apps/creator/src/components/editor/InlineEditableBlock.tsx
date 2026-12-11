import React, { useEffect, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { Button, Input, Textarea, cn } from "@inklore/ui";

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

export function InlineEditableBlock({
  label,
  icon,
  value,
  placeholder,
  emptyText = "点击直接填写内容...",
  minRows = 4,
  singleLine = false,
  fullBleed = false,
  headerExtra,
  renderPreview,
  onSave,
  className,
}: InlineEditableBlockProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) {
      setDraft(value);
    }
  }, [value, editing]);

  const startEditing = () => {
    const selected = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
    if (selected && selected.trim().length > 0) return;
    setDraft(value);
    setEditing(true);
  };

  const handleSave = async () => {
    if (saving) return;
    if (draft === value) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(draft);
      setEditing(false);
    } catch {
      // Keep editor open with user's draft intact on error
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (saving) return;
    setDraft(value);
    setEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      handleCancel();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key.toLowerCase() === "s")) {
      e.preventDefault();
      void handleSave();
      return;
    }
    if (singleLine && e.key === "Enter") {
      e.preventDefault();
      void handleSave();
    }
  };

  return (
    <section
      className={cn(
        "group w-full transition-colors",
        fullBleed
          ? "flex-1 min-h-0 flex flex-col bg-[var(--bg-paper)]"
          : cn(
              "rounded-xl border p-4 sm:p-5 space-y-2",
              editing
                ? "border-[var(--action-primary)]/50 bg-[var(--bg-surface)]/75"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 hover:border-[var(--border-control)]"
            ),
        className
      )}
    >
      {(label || headerExtra || editing) && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2",
            fullBleed && "shrink-0 border-b border-[var(--border-subtle)]/70 px-5 sm:px-7 py-2 bg-[var(--bg-surface)]/25"
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            {icon}
            {label && (
              <span className="text-xs font-semibold text-[var(--text-muted)]">{label}</span>
            )}
            {headerExtra}
          </div>

          {editing ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving}
                icon={<X className="w-3 h-3" />}
                onClick={handleCancel}
                className="h-7 px-2 text-xs"
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                loading={saving}
                icon={<Check className="w-3 h-3" />}
                onClick={() => void handleSave()}
                className="h-7 px-2.5 text-xs"
              >
                保存
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraft(value);
                setEditing(true);
              }}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] opacity-75 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 hover:text-[var(--action-primary)] transition-opacity cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
              <span>直接修改</span>
            </button>
          )}
        </div>
      )}

      {editing ? (
        <div
          className={cn(
            fullBleed ? "flex-1 min-h-0 flex flex-col px-5 sm:px-8 py-5 gap-2" : "space-y-1.5"
          )}
        >
          {singleLine ? (
            <Input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className="w-full"
            />
          ) : (
            <Textarea
              autoFocus
              rows={minRows}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className={cn(
                "w-full text-sm leading-relaxed",
                fullBleed && "flex-1 min-h-[320px] font-mono"
              )}
            />
          )}
          <div className="text-[10.5px] text-[var(--text-muted)]">
            快捷键：Ctrl/Cmd + Enter 或 Ctrl/Cmd + S 保存，Esc 取消
          </div>
        </div>
      ) : (
        <div
          role="button"
          tabIndex={0}
          onClick={startEditing}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              setDraft(value);
              setEditing(true);
            }
          }}
          title="点击可直接修改"
          className={cn(
            "w-full text-left cursor-text outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/30 rounded",
            fullBleed ? "flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-5" : ""
          )}
        >
          {value.trim() ? (
            renderPreview ? (
              renderPreview(value)
            ) : (
              <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
                {value}
              </p>
            )
          ) : (
            <p className="text-sm text-[var(--text-muted)] italic">{emptyText}</p>
          )}
        </div>
      )}
    </section>
  );
}
