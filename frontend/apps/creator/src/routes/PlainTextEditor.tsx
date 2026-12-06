import React, { useRef, useState } from "react";
import { Bot } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { Button, isImeComposing } from "@inklore/ui";

export interface PlainTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onOpenWorkbench: (selectedText: string, startUtf16: number, endUtf16: number) => void;
  fontSize: number;
  disabled?: boolean;
  placeholder?: string;
}

export function PlainTextEditor({
  value,
  onChange,
  onSave,
  onOpenWorkbench,
  fontSize,
  disabled = false,
  placeholder,
}: PlainTextEditorProps) {
  const { t } = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isComposingRef = useRef(false);
  const [selection, setSelection] = useState<{ text: string; start: number; end: number } | null>(null);

  const handleSelect = () => {
    const element = textareaRef.current;
    if (!element || element.selectionStart === element.selectionEnd) {
      setSelection(null);
      return;
    }
    const start = element.selectionStart;
    const end = element.selectionEnd;
    setSelection({ text: element.value.slice(start, end), start, end });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && ["s", "S"].includes(event.key)) {
      event.preventDefault();
      if (!isComposingRef.current && !isImeComposing(event)) onSave();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const element = textareaRef.current;
      if (!element) return;
      const start = element.selectionStart;
      const end = element.selectionEnd;
      onChange(value.slice(0, start) + "  " + value.slice(end));
      requestAnimationFrame(() => {
        element.selectionStart = element.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="relative flex min-h-[500px] w-full flex-col">
      {selection && (
        <div className="sticky top-2 z-30 mb-2 self-start flex items-center gap-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg backdrop-blur-md">
          <span className="border-r border-[var(--border-subtle)] pr-2.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {t("agentWorkbench.selectionCount", Array.from(selection.text).length)}
          </span>
          <Button
            type="button"
            size="sm"
            variant="primary"
            icon={<Bot className="h-3.5 w-3.5" />}
            onClick={() => onOpenWorkbench(selection.text, selection.start, selection.end)}
          >
            {t("agentWorkbench.open")}
          </Button>
        </div>
      )}
      <textarea
        ref={textareaRef}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onSelect={handleSelect}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
        }}
        placeholder={placeholder || t("agentWorkbench.editorPlaceholder")}
        style={{ fontSize: `${fontSize}px`, lineHeight: 1.9 }}
        className="novel-reading-font min-h-[550px] w-full flex-1 resize-none border-none bg-transparent p-4 sm:p-6 tracking-wide text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/75 focus:outline-none selection:bg-[var(--action-primary)]/20 caret-[var(--action-primary)]"
      />
    </div>
  );
}
