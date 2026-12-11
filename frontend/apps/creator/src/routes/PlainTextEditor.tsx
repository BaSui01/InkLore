import React, { useRef, useState } from "react";
import { Bot, Expand, FileSearch, PenLine, Sparkles, Wand2 } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { Button, isImeComposing } from "@inklore/ui";

export type SelectionAIAction =
  | "expand"
  | "polish"
  | "rewrite"
  | "check_consistency"
  | "extract_card";

export interface PlainTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onOpenWorkbench: (selectedText: string, startUtf16: number, endUtf16: number) => void;
  onSelectionAction?: (
    action: SelectionAIAction,
    selectedText: string,
    startUtf16: number,
    endUtf16: number
  ) => void;
  fontSize: number;
  disabled?: boolean;
  placeholder?: string;
}

const SELECTION_AI_ACTIONS: Array<{
  id: SelectionAIAction;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "expand", label: "扩写", icon: Expand },
  { id: "polish", label: "润色", icon: Sparkles },
  { id: "rewrite", label: "改写", icon: PenLine },
  { id: "check_consistency", label: "查矛盾", icon: FileSearch },
  { id: "extract_card", label: "提炼设定", icon: Wand2 },
];

export function PlainTextEditor({
  value,
  onChange,
  onSave,
  onOpenWorkbench,
  onSelectionAction,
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
    <div className="relative flex flex-1 min-h-0 w-full flex-col">
      {selection && (
        <div className="sticky top-2 z-30 mx-4 sm:mx-6 mt-2 mb-1 self-start flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg backdrop-blur-md">
          <span className="border-r border-[var(--border-subtle)] pr-2 mr-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {t("agentWorkbench.selectionCount", Array.from(selection.text).length)}
          </span>
          {onSelectionAction &&
            SELECTION_AI_ACTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    onSelectionAction(item.id, selection.text, selection.start, selection.end)
                  }
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--action-primary)]/10 hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                >
                  <Icon className="h-3 w-3" />
                  <span>{item.label}</span>
                </button>
              );
            })}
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
        onKeyUp={handleSelect}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
        }}
        placeholder={placeholder || t("agentWorkbench.editorPlaceholder")}
        style={{ fontSize: `${fontSize}px`, lineHeight: 1.9 }}
        className="novel-reading-font h-full min-h-0 w-full flex-1 resize-none overflow-y-auto border-none bg-transparent px-5 py-4 sm:px-8 sm:py-6 tracking-wide text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/75 focus:outline-none selection:bg-[var(--action-primary)]/20 caret-[var(--action-primary)]"
      />
    </div>
  );
}
