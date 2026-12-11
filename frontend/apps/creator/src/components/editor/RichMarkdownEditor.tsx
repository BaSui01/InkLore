import React, { useEffect, useRef, useState } from "react";
import {
  Bold,
  Check,
  Code,
  Columns2,
  Eye,
  FileEdit,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Quote,
  X,
} from "lucide-react";
import { Button, cn } from "@inklore/ui";
import { MarkdownPreview } from "./MarkdownPreview";

export interface RichMarkdownEditorProps {
  label?: string;
  icon?: React.ReactNode;
  value: string;
  placeholder?: string;
  emptyText?: string;
  minRows?: number;
  fullBleed?: boolean;
  defaultMode?: "preview" | "split" | "edit";
  headerExtra?: React.ReactNode;
  onSave: (nextValue: string) => Promise<void>;
  className?: string;
}

type EditorViewMode = "preview" | "split" | "edit";

export function RichMarkdownEditor({
  label,
  icon,
  value,
  placeholder = "支持 Markdown 标题、加粗、列表与代码块...",
  emptyText = "暂无内容，点击此处直接编辑...",
  minRows = 6,
  fullBleed = false,
  defaultMode = "preview",
  headerExtra,
  onSave,
  className,
}: RichMarkdownEditorProps) {
  const [mode, setMode] = useState<EditorViewMode>(defaultMode);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(value);
    setMode(defaultMode);
  }, [value, defaultMode]);

  const isDirty = draft !== value;
  const showToolbarActions = mode === "edit" || mode === "split";

  const applyWrapFormat = (prefix: string, suffix: string, fallbackText: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end);
    const inner = selected || fallbackText;
    const next = draft.slice(0, start) + prefix + inner + suffix + draft.slice(end);
    setDraft(next);
    const nextSelStart = start + prefix.length;
    const nextSelEnd = nextSelStart + inner.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextSelStart, nextSelEnd);
    });
  };

  const applyLinePrefix = (linePrefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    const lineStart = draft.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const lineEndIdx = draft.indexOf("\n", end);
    const lineEnd = lineEndIdx === -1 ? draft.length : lineEndIdx;
    const segment = draft.slice(lineStart, lineEnd);
    const prefixed = segment
      .split("\n")
      .map((line) => (line.startsWith(linePrefix) ? line.slice(linePrefix.length) : linePrefix + line))
      .join("\n");
    const next = draft.slice(0, lineStart) + prefixed + draft.slice(lineEnd);
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(lineStart, lineStart + prefixed.length);
    });
  };

  const insertDivider = () => {
    const el = textareaRef.current;
    if (!el) return;
    const pos = el.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(pos);
    const needsLeadNewline = before.length > 0 && !before.endsWith("\n");
    const insertion = `${needsLeadNewline ? "\n" : ""}\n---\n\n`;
    const next = before + insertion + after;
    const caret = (before + insertion).length;
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const handleSave = async () => {
    if (saving) return;
    if (!isDirty) {
      setMode("preview");
      return;
    }
    setSaving(true);
    try {
      await onSave(draft);
      setMode("preview");
    } catch {
      // Preserve unsaved draft on save error
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (saving) return;
    setDraft(value);
    setMode("preview");
  };

  const handleClickPreview = () => {
    const selected = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
    if (selected && selected.trim().length > 0) return;
    setMode(fullBleed && typeof window !== "undefined" && window.innerWidth >= 1024 ? "split" : "edit");
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (!isDirty) setMode("preview");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSave();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      applyWrapFormat("**", "**", "加粗文本");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
      e.preventDefault();
      applyWrapFormat("*", "*", "斜体文本");
    }
  };

  const formatButtons: Array<{
    title: string;
    icon: React.ReactNode;
    onClick: () => void;
  }> = [
    { title: "一级标题", icon: <Heading1 className="w-3.5 h-3.5" />, onClick: () => applyLinePrefix("# ") },
    { title: "二级标题", icon: <Heading2 className="w-3.5 h-3.5" />, onClick: () => applyLinePrefix("## ") },
    { title: "三级标题", icon: <Heading3 className="w-3.5 h-3.5" />, onClick: () => applyLinePrefix("### ") },
    { title: "加粗 (Ctrl+B)", icon: <Bold className="w-3.5 h-3.5" />, onClick: () => applyWrapFormat("**", "**", "加粗文本") },
    { title: "斜体 (Ctrl+I)", icon: <Italic className="w-3.5 h-3.5" />, onClick: () => applyWrapFormat("*", "*", "斜体文本") },
    { title: "无序列表", icon: <List className="w-3.5 h-3.5" />, onClick: () => applyLinePrefix("- ") },
    { title: "有序列表", icon: <ListOrdered className="w-3.5 h-3.5" />, onClick: () => applyLinePrefix("1. ") },
    { title: "引用", icon: <Quote className="w-3.5 h-3.5" />, onClick: () => applyLinePrefix("> ") },
    { title: "行内代码", icon: <Code className="w-3.5 h-3.5" />, onClick: () => applyWrapFormat("`", "`", "代码") },
    { title: "分割线", icon: <Minus className="w-3.5 h-3.5" />, onClick: insertDivider },
  ];

  const modeTabs: Array<{ key: EditorViewMode; label: string; icon: React.ReactNode }> = [
    { key: "preview", label: "预览", icon: <Eye className="w-3 h-3" /> },
    { key: "split", label: "分屏", icon: <Columns2 className="w-3 h-3" /> },
    { key: "edit", label: "编辑", icon: <FileEdit className="w-3 h-3" /> },
  ];

  return (
    <section
      className={cn(
        "group w-full transition-colors",
        fullBleed
          ? "flex-1 min-h-0 flex flex-col bg-[var(--bg-paper)]"
          : cn(
              "rounded-xl border overflow-hidden",
              mode !== "preview"
                ? "border-[var(--action-primary)]/45 bg-[var(--bg-surface)]/65"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 hover:border-[var(--border-control)]"
            ),
        className
      )}
    >
      {/* Unified Header + Mode Switcher + Formatting Toolbar */}
      <div
        className={cn(
          "flex flex-col gap-1.5 border-b border-[var(--border-subtle)]/75 bg-[var(--bg-surface)]/35",
          fullBleed ? "shrink-0 px-5 sm:px-7 py-2" : "px-4 py-2"
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {icon}
            {label && (
              <span className="text-xs font-semibold text-[var(--text-muted)]">{label}</span>
            )}
            {headerExtra}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label="文档视图模式"
              className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5"
            >
              {modeTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setMode(tab.key)}
                  aria-pressed={mode === tab.key}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                    mode === tab.key
                      ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            {(mode !== "preview" || isDirty) && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  icon={<X className="w-3 h-3" />}
                  onClick={handleCancel}
                  className="h-6 px-2 text-[11px]"
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  loading={saving}
                  disabled={!isDirty}
                  icon={<Check className="w-3 h-3" />}
                  onClick={() => void handleSave()}
                  className="h-6 px-2.5 text-[11px]"
                >
                  保存
                </Button>
              </>
            )}
          </div>
        </div>

        {showToolbarActions && (
          <div className="flex flex-wrap items-center gap-0.5 pt-1 border-t border-[var(--border-subtle)]/50">
            {formatButtons.map((btn) => (
              <button
                key={btn.title}
                type="button"
                title={btn.title}
                aria-label={btn.title}
                onClick={btn.onClick}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                {btn.icon}
              </button>
            ))}
            <span className="ml-auto hidden sm:inline text-[10.5px] text-[var(--text-muted)]">
              Ctrl/Cmd + S 保存
            </span>
          </div>
        )}
      </div>

      {/* Body Area: Preview / Split / Edit */}
      {mode === "preview" ? (
        <div
          role="button"
          tabIndex={0}
          onClick={handleClickPreview}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleClickPreview();
            }
          }}
          title="点击直接进入富文本编辑"
          className={cn(
            "w-full text-left cursor-text outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/30",
            fullBleed ? "flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-5" : "p-4 sm:p-5"
          )}
        >
          {draft.trim() ? (
            <MarkdownPreview content={draft} />
          ) : (
            <p className="text-sm text-[var(--text-muted)] italic">{emptyText}</p>
          )}
        </div>
      ) : mode === "split" ? (
        <div
          className={cn(
            "grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-subtle)] w-full",
            fullBleed ? "flex-1 min-h-0 overflow-hidden" : "min-h-[260px]"
          )}
        >
          <div className={cn("flex flex-col min-h-0", fullBleed ? "h-full" : "")}>
            <textarea
              ref={textareaRef}
              rows={minRows}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder={placeholder}
              className={cn(
                "w-full flex-1 resize-none border-0 bg-transparent font-mono text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/70",
                fullBleed ? "h-full min-h-0 overflow-y-auto px-5 py-4" : "min-h-[220px] p-4"
              )}
            />
          </div>
          <div
            className={cn(
              "overflow-y-auto bg-[var(--bg-paper)]",
              fullBleed ? "h-full min-h-0 px-6 py-4" : "max-h-[420px] p-4"
            )}
          >
            {draft.trim() ? (
              <MarkdownPreview content={draft} />
            ) : (
              <p className="text-sm text-[var(--text-muted)] italic">{emptyText}</p>
            )}
          </div>
        </div>
      ) : (
        <div className={cn("flex flex-col w-full", fullBleed ? "flex-1 min-h-0" : "")}>
          <textarea
            ref={textareaRef}
            autoFocus
            rows={minRows}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={placeholder}
            className={cn(
              "w-full flex-1 resize-none border-0 bg-transparent font-mono text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/70",
              fullBleed ? "h-full min-h-0 overflow-y-auto px-5 sm:px-8 py-5" : "min-h-[180px] p-4 sm:p-5"
            )}
          />
        </div>
      )}
    </section>
  );
}
