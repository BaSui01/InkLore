import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bold,
  Check,
  Code,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Quote,
} from "lucide-react";
import { cn } from "@inklore/ui";

export interface RichMarkdownEditorProps {
  label?: string;
  icon?: React.ReactNode;
  value: string;
  placeholder?: string;
  emptyText?: string;
  minRows?: number;
  fullBleed?: boolean;
  defaultMode?: "preview" | "edit";
  headerExtra?: React.ReactNode;
  onSave: (nextValue: string) => Promise<void>;
  className?: string;
}

type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInlineMarkdownToHtml(text: string): string {
  const escaped = escapeHtml(text);
  // Protect inline code spans first so asterisks inside code aren't italicized.
  const codePlaceholders: string[] = [];
  const withCodeTokens = escaped.replace(/`([^`\n]+)`/g, (_m, inner: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${inner}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  const formatted = withCodeTokens
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');

  return formatted.replace(/\u0000CODE(\d+)\u0000/g, (_m, idxStr: string) => {
    return codePlaceholders[Number(idxStr)] ?? "";
  });
}

function markdownToHtml(md: string): string {
  const normalized = md.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";

  const lines = normalized.split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(escapeHtml(lines[i]));
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre><code>${codeLines.join("\n")}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push("<hr>");
      i++;
      continue;
    }

    // Headings H1-H4
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInlineMarkdownToHtml(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(renderInlineMarkdownToHtml(lines[i].trim().replace(/^>\s?/, "")));
        i++;
      }
      out.push(`<blockquote><p>${quoteLines.join("<br>")}</p></blockquote>`);
      continue;
    }

    // Markdown table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$/.test(lines[i + 1].trim())
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].trim().includes("|")) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th scope="col">${renderInlineMarkdownToHtml(h)}</th>`).join("")}</tr></thead>`;
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map(
                (r) =>
                  `<tr>${headers
                    .map((_, ci) => `<td>${renderInlineMarkdownToHtml(r[ci] ?? "")}</td>`)
                    .join("")}</tr>`
              )
              .join("")}</tbody>`
          : "";
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdownToHtml(lines[i].trim().replace(/^[-*+]\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdownToHtml(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (preserve soft line breaks inside a paragraph block)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(renderInlineMarkdownToHtml(lines[i].trimEnd()));
      i++;
    }
    out.push(`<p>${paraLines.join("<br>")}</p>`);
  }

  return out.join("");
}

function serializeInlineNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent ?? "").replace(/\u00a0/g, " ");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return "\n";
  const inner = Array.from(el.childNodes).map(serializeInlineNode).join("");
  switch (tag) {
    case "strong":
    case "b":
      return inner ? `**${inner}**` : "";
    case "em":
    case "i":
      return inner ? `*${inner}*` : "";
    case "code":
      return inner ? `\`${inner}\`` : "";
    case "a": {
      const href = el.getAttribute("href");
      return href ? `[${inner || href}](${href})` : inner;
    }
    default:
      return inner;
  }
}

function serializeBlockChildren(el: HTMLElement): string {
  return Array.from(el.childNodes)
    .map(serializeInlineNode)
    .join("")
    .replace(/\n+$/g, "");
}

function htmlToMarkdown(root: HTMLElement): string {
  const blocks: string[] = [];
  let inlineBuffer = "";

  const flushInline = () => {
    const trimmed = inlineBuffer.replace(/^\n+|\n+$/g, "");
    if (trimmed) blocks.push(trimmed);
    inlineBuffer = "";
  };

  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      inlineBuffer += (child.textContent ?? "").replace(/\u00a0/g, " ");
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === "strong" || tag === "b" || tag === "em" || tag === "i" || tag === "code" || tag === "a" || tag === "span" || tag === "br") {
      inlineBuffer += serializeInlineNode(el);
      continue;
    }

    flushInline();

    switch (tag) {
      case "h1":
      case "h2":
      case "h3":
      case "h4": {
        const level = Number(tag[1]);
        const txt = serializeBlockChildren(el).replace(/\n/g, " ").trim();
        if (txt) blocks.push(`${"#".repeat(level)} ${txt}`);
        break;
      }
      case "hr":
        blocks.push("---");
        break;
      case "pre": {
        const rawCode = (el.textContent ?? "").replace(/\u00a0/g, " ").replace(/\n+$/, "");
        blocks.push(`\`\`\`\n${rawCode}\n\`\`\``);
        break;
      }
      case "blockquote": {
        const nested = htmlToMarkdown(el) || serializeBlockChildren(el);
        const lines = nested
          .split("\n")
          .map((l) => `> ${l}`.trimEnd());
        if (lines.length > 0) blocks.push(lines.join("\n"));
        break;
      }
      case "ul": {
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li) => `- ${serializeBlockChildren(li as HTMLElement).trim()}`)
          .filter((l) => l !== "-");
        if (items.length > 0) blocks.push(items.join("\n"));
        break;
      }
      case "ol": {
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li, idx) => `${idx + 1}. ${serializeBlockChildren(li as HTMLElement).trim()}`)
          .filter((l) => !/^\d+\.$/.test(l));
        if (items.length > 0) blocks.push(items.join("\n"));
        break;
      }
      case "table": {
        const rows = Array.from(el.querySelectorAll("tr"));
        if (rows.length > 0) {
          const tableLines: string[] = [];
          rows.forEach((tr, rIdx) => {
            const cells = Array.from(tr.children).map((c) =>
              serializeBlockChildren(c as HTMLElement).replace(/\n/g, " ").trim()
            );
            tableLines.push(`| ${cells.join(" | ")} |`);
            if (rIdx === 0) {
              tableLines.push(`| ${cells.map(() => "---").join(" | ")} |`);
            }
          });
          blocks.push(tableLines.join("\n"));
        }
        break;
      }
      default: {
        // div / p / section created by contentEditable Enter
        const hasChildBlocks = Array.from(el.children).some((c) =>
          ["p", "div", "h1", "h2", "h3", "h4", "ul", "ol", "blockquote", "pre", "hr"].includes(
            c.tagName.toLowerCase()
          )
        );
        if (hasChildBlocks) {
          const innerMd = htmlToMarkdown(el);
          if (innerMd) blocks.push(innerMd);
        } else {
          const txt = serializeBlockChildren(el);
          if (txt.trim()) blocks.push(txt.trimEnd());
        }
        break;
      }
    }
  }
  flushInline();
  return blocks.join("\n\n").trim();
}

function getEditorSelectionRange(el: HTMLElement): { sel: Selection; range: Range } | null {
  const sel = window.getSelection();
  if (!sel) return null;
  if (sel.rangeCount > 0) {
    const existing = sel.getRangeAt(0);
    if (el.contains(existing.commonAncestorContainer)) {
      return { sel, range: existing };
    }
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  return { sel, range };
}

function moveCaretAfter(sel: Selection, node: Node): void {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function selectNodeContentsCollapsedEnd(sel: Selection, node: Node): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function insertPlainTextAtSelection(el: HTMLElement, text: string): void {
  const ctx = getEditorSelectionRange(el);
  if (!ctx) return;
  const { sel, range } = ctx;
  range.deleteContents();
  const textNode = document.createTextNode(text);
  range.insertNode(textNode);
  moveCaretAfter(sel, textNode);
}

function findDirectChildOfEditor(el: HTMLElement, node: Node | null): Node | null {
  let cur: Node | null = node;
  while (cur && cur.parentNode !== el) {
    cur = cur.parentNode;
  }
  return cur;
}

function ensureBlockElement(el: HTMLElement, node: Node | null): HTMLElement {
  const direct = findDirectChildOfEditor(el, node);
  if (direct && direct.nodeType === Node.ELEMENT_NODE) {
    const tag = (direct as HTMLElement).tagName;
    if (tag !== "BR") return direct as HTMLElement;
  }
  const p = document.createElement("p");
  if (direct && direct.parentNode === el) {
    el.insertBefore(p, direct);
    p.appendChild(direct);
  } else {
    p.appendChild(document.createElement("br"));
    el.appendChild(p);
  }
  return p;
}

function toggleInlineTag(
  el: HTMLElement,
  tagName: "STRONG" | "EM" | "CODE",
  altTags: string[],
  placeholder: string
): void {
  const ctx = getEditorSelectionRange(el);
  if (!ctx) return;
  const { sel, range } = ctx;

  // 若选区处于同类行内标签内部，则解包还原为纯文本节点
  let cur: Node | null = range.commonAncestorContainer;
  const matchSet = new Set([tagName, ...altTags]);
  while (cur && cur !== el) {
    if (cur.nodeType === Node.ELEMENT_NODE && matchSet.has((cur as HTMLElement).tagName)) {
      const targetEl = cur as HTMLElement;
      const parent = targetEl.parentNode;
      if (parent) {
        const children = Array.from(targetEl.childNodes);
        const lastChild = children[children.length - 1] ?? null;
        for (const child of children) {
          parent.insertBefore(child, targetEl);
        }
        parent.removeChild(targetEl);
        if (lastChild) moveCaretAfter(sel, lastChild);
      }
      return;
    }
    cur = cur.parentNode;
  }

  const wrapper = document.createElement(tagName.toLowerCase());
  if (range.collapsed) {
    wrapper.textContent = placeholder;
    range.insertNode(wrapper);
    const nextRange = document.createRange();
    nextRange.selectNodeContents(wrapper);
    sel.removeAllRanges();
    sel.addRange(nextRange);
  } else {
    const fragment = range.extractContents();
    wrapper.appendChild(fragment);
    range.insertNode(wrapper);
    moveCaretAfter(sel, wrapper);
  }
}

function toggleBlockTag(
  el: HTMLElement,
  targetTag: "H1" | "H2" | "H3" | "BLOCKQUOTE"
): void {
  const ctx = getEditorSelectionRange(el);
  if (!ctx) return;
  const { sel, range } = ctx;
  const currentBlock = ensureBlockElement(el, range.startContainer);
  const nextTag = currentBlock.tagName === targetTag ? "p" : targetTag.toLowerCase();
  const replacement = document.createElement(nextTag);
  while (currentBlock.firstChild) {
    replacement.appendChild(currentBlock.firstChild);
  }
  currentBlock.replaceWith(replacement);
  selectNodeContentsCollapsedEnd(sel, replacement);
}

function toggleListBlock(el: HTMLElement, listTag: "UL" | "OL"): void {
  const ctx = getEditorSelectionRange(el);
  if (!ctx) return;
  const { sel, range } = ctx;
  const direct = findDirectChildOfEditor(el, range.startContainer);

  if (
    direct &&
    direct.nodeType === Node.ELEMENT_NODE &&
    ((direct as HTMLElement).tagName === "UL" || (direct as HTMLElement).tagName === "OL")
  ) {
    const listEl = direct as HTMLElement;
    if (listEl.tagName === listTag) {
      const frag = document.createDocumentFragment();
      let lastParagraph: HTMLParagraphElement | null = null;
      for (const li of Array.from(listEl.children)) {
        const p = document.createElement("p");
        while (li.firstChild) {
          p.appendChild(li.firstChild);
        }
        frag.appendChild(p);
        lastParagraph = p;
      }
      listEl.replaceWith(frag);
      if (lastParagraph) selectNodeContentsCollapsedEnd(sel, lastParagraph);
    } else {
      const switched = document.createElement(listTag.toLowerCase());
      while (listEl.firstChild) {
        switched.appendChild(listEl.firstChild);
      }
      listEl.replaceWith(switched);
      const lastLi = switched.lastElementChild ?? switched;
      selectNodeContentsCollapsedEnd(sel, lastLi);
    }
    return;
  }

  const block = ensureBlockElement(el, range.startContainer);
  const list = document.createElement(listTag.toLowerCase());
  const li = document.createElement("li");
  while (block.firstChild) {
    li.appendChild(block.firstChild);
  }
  list.appendChild(li);
  block.replaceWith(list);
  selectNodeContentsCollapsedEnd(sel, li);
}

function insertHorizontalRuleAtSelection(el: HTMLElement): void {
  const ctx = getEditorSelectionRange(el);
  if (!ctx) return;
  const { sel, range } = ctx;
  const hr = document.createElement("hr");
  const nextP = document.createElement("p");
  nextP.appendChild(document.createElement("br"));

  const direct = findDirectChildOfEditor(el, range.startContainer);
  if (direct && direct.parentNode === el) {
    direct.parentNode.insertBefore(hr, direct.nextSibling);
    hr.parentNode?.insertBefore(nextP, hr.nextSibling);
  } else {
    el.appendChild(hr);
    el.appendChild(nextP);
  }
  selectNodeContentsCollapsedEnd(sel, nextP);
}

export function RichMarkdownEditor({
  label,
  icon,
  value,
  placeholder = "直接点击输入内容，支持 Markdown 标题、加粗、列表与引用...",
  emptyText = "暂无内容，点击此处直接开始撰写...",
  minRows = 6,
  fullBleed = false,
  headerExtra,
  onSave,
  className,
}: RichMarkdownEditorProps) {
  const [sourceMode, setSourceMode] = useState(false);
  const [focused, setFocused] = useState(false);
  const [rawDraft, setRawDraft] = useState(value);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  const editorRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef(value);
  const lastSavedRef = useRef(value);
  const focusedRef = useRef(false);
  const composingRef = useRef(false);
  const inFlightRef = useRef(false);
  const pendingFlushRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const lastSyncedHtmlRef = useRef("");
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current);
      if (savedBadgeTimerRef.current !== null) window.clearTimeout(savedBadgeTimerRef.current);
    };
  }, []);

  const syncVisualDomFromMarkdown = useCallback((md: string) => {
    const el = editorRef.current;
    if (!el) return;
    const html = markdownToHtml(md);
    if (lastSyncedHtmlRef.current === html && el.childNodes.length > 0) return;
    lastSyncedHtmlRef.current = html;
    const doc = new DOMParser().parseFromString(html, "text/html");
    el.replaceChildren(...Array.from(doc.body.childNodes));
  }, []);

  useLayoutEffect(() => {
    if (!sourceMode && editorRef.current && !focusedRef.current && !composingRef.current) {
      syncVisualDomFromMarkdown(draftRef.current);
    }
  }, [sourceMode, syncVisualDomFromMarkdown]);

  useEffect(() => {
    if (!focusedRef.current && value !== lastSavedRef.current) {
      lastSavedRef.current = value;
      draftRef.current = value;
      setRawDraft(value);
      setSaveStatus("idle");
      if (!sourceMode) {
        syncVisualDomFromMarkdown(value);
      }
    } else if (value === draftRef.current && value !== lastSavedRef.current) {
      lastSavedRef.current = value;
    }
  }, [value, sourceMode, syncVisualDomFromMarkdown]);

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
    (nextMd: string) => {
      draftRef.current = nextMd;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (nextMd === lastSavedRef.current) {
        setSaveStatus("idle");
        return;
      }
      setSaveStatus("dirty");
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (!composingRef.current) {
          void performSave(draftRef.current);
        }
      }, 900);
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

  const readVisualMarkdown = useCallback(() => {
    if (!editorRef.current) return draftRef.current;
    // Treat empty visual placeholders (<br> only) cleanly as ""
    const rawText = (editorRef.current.textContent ?? "").trim();
    if (!rawText && !editorRef.current.querySelector("hr,table,pre")) {
      lastSyncedHtmlRef.current = "";
      editorRef.current.replaceChildren();
      return "";
    }
    return htmlToMarkdown(editorRef.current);
  }, []);

  const handleVisualInput = () => {
    lastSyncedHtmlRef.current = "";
    if (composingRef.current) {
      setSaveStatus("dirty");
      return;
    }
    const md = readVisualMarkdown();
    setRawDraft(md);
    scheduleAutoSave(md);
  };

  const applyRawWrapFormat = (prefix: string, suffix: string, fallbackText: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? rawDraft.length;
    const end = el.selectionEnd ?? rawDraft.length;
    const selected = rawDraft.slice(start, end);
    const inner = selected || fallbackText;
    const next = rawDraft.slice(0, start) + prefix + inner + suffix + rawDraft.slice(end);
    setRawDraft(next);
    scheduleAutoSave(next);
    const nextSelStart = start + prefix.length;
    const nextSelEnd = nextSelStart + inner.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextSelStart, nextSelEnd);
    });
  };

  const applyRawLinePrefix = (linePrefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    const lineStart = rawDraft.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const lineEndIdx = rawDraft.indexOf("\n", end);
    const lineEnd = lineEndIdx === -1 ? rawDraft.length : lineEndIdx;
    const segment = rawDraft.slice(lineStart, lineEnd);
    const prefixed = segment
      .split("\n")
      .map((line) => (line.startsWith(linePrefix) ? line.slice(linePrefix.length) : linePrefix + line))
      .join("\n");
    const next = rawDraft.slice(0, lineStart) + prefixed + rawDraft.slice(lineEnd);
    setRawDraft(next);
    scheduleAutoSave(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(lineStart, lineStart + prefixed.length);
    });
  };

  const insertRawDivider = () => {
    const el = textareaRef.current;
    if (!el) return;
    const pos = el.selectionStart ?? rawDraft.length;
    const before = rawDraft.slice(0, pos);
    const after = rawDraft.slice(pos);
    const needsLeadNewline = before.length > 0 && !before.endsWith("\n");
    const insertion = `${needsLeadNewline ? "\n" : ""}\n---\n\n`;
    const next = before + insertion + after;
    const caret = (before + insertion).length;
    setRawDraft(next);
    scheduleAutoSave(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const applyVisualCommand = (action: "h1" | "h2" | "h3" | "bold" | "italic" | "ul" | "ol" | "quote" | "code" | "hr") => {
    const el = editorRef.current;
    if (!el) return;
    if (document.activeElement !== el) {
      el.focus();
    }
    switch (action) {
      case "h1":
        toggleBlockTag(el, "H1");
        break;
      case "h2":
        toggleBlockTag(el, "H2");
        break;
      case "h3":
        toggleBlockTag(el, "H3");
        break;
      case "quote":
        toggleBlockTag(el, "BLOCKQUOTE");
        break;
      case "bold":
        toggleInlineTag(el, "STRONG", ["B"], "加粗文本");
        break;
      case "italic":
        toggleInlineTag(el, "EM", ["I"], "斜体文本");
        break;
      case "ul":
        toggleListBlock(el, "UL");
        break;
      case "ol":
        toggleListBlock(el, "OL");
        break;
      case "hr":
        insertHorizontalRuleAtSelection(el);
        break;
      case "code":
        toggleInlineTag(el, "CODE", [], "代码");
        break;
    }
    handleVisualInput();
  };

  const formatButtons: Array<{
    key: "h1" | "h2" | "h3" | "bold" | "italic" | "ul" | "ol" | "quote" | "code" | "hr";
    title: string;
    icon: React.ReactNode;
    rawAction: () => void;
  }> = [
    { key: "h1", title: "一级标题", icon: <Heading1 className="w-3.5 h-3.5" />, rawAction: () => applyRawLinePrefix("# ") },
    { key: "h2", title: "二级标题", icon: <Heading2 className="w-3.5 h-3.5" />, rawAction: () => applyRawLinePrefix("## ") },
    { key: "h3", title: "三级标题", icon: <Heading3 className="w-3.5 h-3.5" />, rawAction: () => applyRawLinePrefix("### ") },
    { key: "bold", title: "加粗 (Ctrl+B)", icon: <Bold className="w-3.5 h-3.5" />, rawAction: () => applyRawWrapFormat("**", "**", "加粗文本") },
    { key: "italic", title: "斜体 (Ctrl+I)", icon: <Italic className="w-3.5 h-3.5" />, rawAction: () => applyRawWrapFormat("*", "*", "斜体文本") },
    { key: "ul", title: "无序列表", icon: <List className="w-3.5 h-3.5" />, rawAction: () => applyRawLinePrefix("- ") },
    { key: "ol", title: "有序列表", icon: <ListOrdered className="w-3.5 h-3.5" />, rawAction: () => applyRawLinePrefix("1. ") },
    { key: "quote", title: "引用", icon: <Quote className="w-3.5 h-3.5" />, rawAction: () => applyRawLinePrefix("> ") },
    { key: "code", title: "行内代码", icon: <Code className="w-3.5 h-3.5" />, rawAction: () => applyRawWrapFormat("`", "`", "代码") },
    { key: "hr", title: "分割线", icon: <Minus className="w-3.5 h-3.5" />, rawAction: insertRawDivider },
  ];

  const handleToggleSourceMode = () => {
    if (sourceMode) {
      draftRef.current = rawDraft;
      setSourceMode(false);
    } else {
      const md = readVisualMarkdown();
      draftRef.current = md;
      setRawDraft(md);
      setSourceMode(true);
    }
  };

  const effectivePlaceholder = emptyText || placeholder;
  const minPx = Math.max(minRows * 24, 150);

  return (
    <section
      className={cn(
        "group w-full transition-colors",
        fullBleed
          ? "flex-1 min-h-0 flex flex-col bg-[var(--bg-paper)]"
          : cn(
              "rounded-xl border overflow-hidden",
              focused
                ? "border-[var(--action-primary)]/45 bg-[var(--bg-surface)]/80"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 hover:border-[var(--border-control)]"
            ),
        className
      )}
    >
      {/* Compact Header: Title + Subtle Formatting Bar + Auto-Save Status + Source Toggle */}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/75 bg-[var(--bg-surface)]/35",
          fullBleed ? "shrink-0 px-5 sm:px-7 py-2" : "px-4 py-2"
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          {icon}
          {label && (
            <span className="text-xs font-semibold text-[var(--text-muted)]">{label}</span>
          )}
          {headerExtra}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <div
            className={cn(
              "flex flex-wrap items-center gap-0.5 transition-opacity duration-150",
              focused ? "opacity-100" : "opacity-65 group-hover:opacity-100"
            )}
          >
            {formatButtons.map((btn) => (
              <button
                key={btn.key}
                type="button"
                title={btn.title}
                aria-label={btn.title}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => (sourceMode ? btn.rawAction() : applyVisualCommand(btn.key))}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                {btn.icon}
              </button>
            ))}
          </div>

          <span className="mx-1 h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />

          <button
            type="button"
            title={sourceMode ? "切回所见即所得" : "查看或编辑 Markdown 源码"}
            aria-pressed={sourceMode}
            onClick={handleToggleSourceMode}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors cursor-pointer",
              sourceMode
                ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            )}
          >
            <Code2 className="w-3 h-3" aria-hidden="true" />
            <span className="hidden sm:inline">源码</span>
          </button>

          {saveStatus !== "idle" ? (
            <div className="ml-1 flex items-center text-[11px] shrink-0">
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
          ) : null}
        </div>
      </div>

      {/* Direct Editable Canvas */}
      {sourceMode ? (
        <div className={cn("flex flex-col w-full", fullBleed ? "flex-1 min-h-0" : "")}>
          <textarea
            ref={textareaRef}
            rows={minRows}
            value={rawDraft}
            onFocus={() => {
              focusedRef.current = true;
              setFocused(true);
            }}
            onBlur={() => {
              focusedRef.current = false;
              setFocused(false);
              flushNow();
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              const next = e.currentTarget.value;
              setRawDraft(next);
              scheduleAutoSave(next);
            }}
            onChange={(e) => {
              const next = e.target.value;
              setRawDraft(next);
              if (!composingRef.current) {
                scheduleAutoSave(next);
              } else {
                draftRef.current = next;
                setSaveStatus("dirty");
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                if (debounceTimerRef.current !== null) {
                  window.clearTimeout(debounceTimerRef.current);
                  debounceTimerRef.current = null;
                }
                draftRef.current = lastSavedRef.current;
                setRawDraft(lastSavedRef.current);
                setSaveStatus("idle");
                e.currentTarget.blur();
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                flushNow();
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
                e.preventDefault();
                applyRawWrapFormat("**", "**", "加粗文本");
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
                e.preventDefault();
                applyRawWrapFormat("*", "*", "斜体文本");
              }
            }}
            placeholder={effectivePlaceholder}
            className={cn(
              "w-full resize-y border-0 bg-transparent font-mono text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]/70 placeholder:italic",
              fullBleed ? "flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-5" : "min-h-[180px] p-4 sm:p-5"
            )}
          />
        </div>
      ) : (
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={label || "富文本编辑器"}
          data-placeholder={effectivePlaceholder}
          style={fullBleed ? undefined : { minHeight: `${minPx}px` }}
          onFocus={() => {
            focusedRef.current = true;
            setFocused(true);
          }}
          onBlur={() => {
            focusedRef.current = false;
            setFocused(false);
            if (!composingRef.current) {
              const md = readVisualMarkdown();
              draftRef.current = md;
              setRawDraft(md);
              syncVisualDomFromMarkdown(md);
            }
            flushNow();
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            handleVisualInput();
          }}
          onInput={handleVisualInput}
          onPaste={(e) => {
            // Paste plain text cleanly to avoid messy external HTML styles
            const text = e.clipboardData?.getData("text/plain");
            if (text != null && editorRef.current) {
              e.preventDefault();
              insertPlainTextAtSelection(editorRef.current, text);
              handleVisualInput();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              if (debounceTimerRef.current !== null) {
                window.clearTimeout(debounceTimerRef.current);
                debounceTimerRef.current = null;
              }
              draftRef.current = lastSavedRef.current;
              setRawDraft(lastSavedRef.current);
              setSaveStatus("idle");
              syncVisualDomFromMarkdown(lastSavedRef.current);
              e.currentTarget.blur();
              return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              const md = readVisualMarkdown();
              draftRef.current = md;
              setRawDraft(md);
              flushNow();
            }
          }}
          className={cn(
            "w-full text-sm leading-7 text-[var(--text-primary)] outline-none select-text cursor-text",
            "empty:before:content-[attr(data-placeholder)] empty:before:text-[var(--text-muted)]/75 empty:before:italic empty:before:pointer-events-none",
            "[&_h1]:text-xl [&_h1]:font-bold [&_h1]:tracking-tight [&_h1]:mt-4 [&_h1]:mb-2 [&_h1:first-child]:mt-0",
            "[&_h2]:text-lg [&_h2]:font-bold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2:first-child]:mt-0",
            "[&_h3]:text-base [&_h3]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3:first-child]:mt-0",
            "[&_h4]:text-sm [&_h4]:font-semibold [&_h4]:mt-2.5 [&_h4]:mb-1",
            "[&_p]:mb-2.5 [&_p:last-child]:mb-0",
            "[&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-2 [&_li]:my-0.5",
            "[&_blockquote]:border-l-2 [&_blockquote]:border-[var(--action-primary)]/45 [&_blockquote]:pl-3 [&_blockquote]:my-2 [&_blockquote]:text-[var(--text-secondary)]",
            "[&_code]:rounded [&_code]:bg-[var(--bg-subtle)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.86em]",
            "[&_pre]:rounded-lg [&_pre]:border [&_pre]:border-[var(--border-subtle)] [&_pre]:bg-[var(--bg-subtle)]/70 [&_pre]:p-3 [&_pre]:my-2 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:overflow-x-auto",
            "[&_pre_code]:bg-transparent [&_pre_code]:p-0",
            "[&_hr]:my-4 [&_hr]:border-[var(--border-subtle)]",
            "[&_a]:text-[var(--action-primary)] [&_a]:underline [&_a]:underline-offset-2",
            "[&_table]:w-full [&_table]:border-collapse [&_table]:my-3 [&_table]:text-xs [&_th]:border [&_th]:border-[var(--border-subtle)] [&_th]:bg-[var(--bg-subtle)]/65 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_td]:border [&_td]:border-[var(--border-subtle)] [&_td]:px-2.5 [&_td]:py-1.5",
            fullBleed ? "flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-5" : "p-4 sm:p-5"
          )}
        />
      )}
    </section>
  );
}
