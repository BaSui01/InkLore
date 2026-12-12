import React, { useRef, useState } from "react";
import { Bot, Expand, FileSearch, PenLine, Sparkles, Wand2, X } from "lucide-react";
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
  lineHeight?: number;
  fontFamily?: string;
  letterSpacing?: string;
  maxWidth?: string;
  textIndent?: boolean;
  typewriterMode?: boolean;
  showSelectionBar?: boolean;
  disabled?: boolean;
  placeholder?: string;
}

const SELECTION_AI_ACTIONS: Array<{
  id: SelectionAIAction;
  labelKey: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "expand", labelKey: "editor.selAction.expand", icon: Expand },
  { id: "polish", labelKey: "editor.selAction.polish", icon: Sparkles },
  { id: "rewrite", labelKey: "editor.selAction.rewrite", icon: PenLine },
  { id: "check_consistency", labelKey: "editor.selAction.check_consistency", icon: FileSearch },
  { id: "extract_card", labelKey: "editor.selAction.extract_card", icon: Wand2 },
];

export function PlainTextEditor({
  value,
  onChange,
  onSave,
  onOpenWorkbench,
  onSelectionAction,
  fontSize,
  lineHeight = 1.9,
  fontFamily,
  letterSpacing,
  maxWidth,
  textIndent = false,
  typewriterMode = false,
  showSelectionBar = true,
  disabled = false,
  placeholder,
}: PlainTextEditorProps) {
  const { t } = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isComposingRef = useRef(false);
  const [selection, setSelection] = useState<{ text: string; start: number; end: number } | null>(null);

  const handleSelect = () => {
    if (!showSelectionBar) {
      if (selection) setSelection(null);
      return;
    }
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
    if (event.key === "Escape" && selection) {
      setSelection(null);
      return;
    }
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

  const measurePadding =
    maxWidth && maxWidth !== "100%"
      ? `max(1.75rem, calc((100% - ${maxWidth}) / 2))`
      : undefined;

  return (
    <div className="relative flex flex-1 min-h-0 w-full flex-col">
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
        style={{
          fontSize: `${fontSize}px`,
          lineHeight,
          fontFamily,
          letterSpacing,
          textIndent: textIndent ? "2em" : undefined,
          paddingLeft: measurePadding,
          paddingRight: measurePadding,
        }}
        className={`novel-reading-font h-full min-h-0 w-full flex-1 resize-none overflow-y-auto border-none bg-transparent px-5 pt-4 sm:px-8 sm:pt-6 text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/75 focus:outline-none selection:bg-[var(--action-primary)]/20 caret-[var(--action-primary)] ${
          typewriterMode ? "pb-[42vh]" : "pb-16"
        }`}
      />
      {showSelectionBar && selection && (
        <div className="pointer-events-none absolute inset-x-3 bottom-4 z-30 flex justify-center">
          <div
            role="toolbar"
            aria-label={t("editor.selectionToolbarLabel")}
            onMouseDown={(e) => e.preventDefault()}
            className="pointer-events-auto inline-flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/92 px-2 py-1 text-xs font-medium text-[var(--text-primary)] shadow-[0_12px_32px_-8px_rgba(20,25,21,0.22)] backdrop-blur-xl transition-all duration-150"
          >
            <span className="border-r border-[var(--border-subtle)] pl-1 pr-2 mr-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)] whitespace-nowrap">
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
                    className="inline-flex min-h-[32px] md:min-h-0 items-center gap-1 rounded-xl px-2 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] whitespace-nowrap hover:bg-[var(--action-primary)]/10 hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                  >
                    <Icon className="h-3 w-3 shrink-0" />
                    <span>{t(item.labelKey)}</span>
                  </button>
                );
              })}
            <Button
              type="button"
              size="sm"
              variant="primary"
              icon={<Bot className="h-3.5 w-3.5" />}
              className="h-7 rounded-xl px-2.5 text-[11.5px] whitespace-nowrap"
              onClick={() => onOpenWorkbench(selection.text, selection.start, selection.end)}
            >
              {t("agentWorkbench.open")}
            </Button>
            <button
              type="button"
              onClick={() => setSelection(null)}
              aria-label={t("editor.selectionClose")}
              className="ml-0.5 inline-flex h-7 w-7 md:h-6 md:w-6 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
