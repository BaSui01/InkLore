import React from "react";
import { cn } from "@inklore/ui";

export interface MarkdownPreviewProps {
  content: string;
  className?: string;
}

function renderInlineTokens(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let seq = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const tokenKey = `${keyPrefix}-${seq++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={tokenKey}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[0.86em] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={tokenKey} className="font-semibold text-[var(--text-primary)]">
          {renderInlineTokens(token.slice(2, -2), `${tokenKey}-b`)}
        </strong>
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={tokenKey} className="italic text-[var(--text-primary)]">
          {renderInlineTokens(token.slice(1, -1), `${tokenKey}-i`)}
        </em>
      );
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (linkMatch) {
        nodes.push(
          <a
            key={tokenKey}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="text-[var(--action-primary)] underline underline-offset-2 hover:opacity-80"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MarkdownPreview({ content, className }: MarkdownPreviewProps) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let codeBuffer: string[] = [];
  let inCode = false;

  const flushCode = (key: string) => {
    if (codeBuffer.length === 0) return;
    blocks.push(
      <pre
        key={key}
        className="my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 p-3.5 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
      >
        <code>{codeBuffer.join("\n")}</code>
      </pre>
    );
    codeBuffer = [];
  };

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      if (inCode) {
        flushCode(`code-${idx}`);
        inCode = false;
      } else {
        inCode = true;
      }
      return;
    }
    if (inCode) {
      codeBuffer.push(rawLine);
      return;
    }

    if (!trimmed) {
      blocks.push(<div key={`sp-${idx}`} className="h-2.5" />);
      return;
    }

    if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
      blocks.push(<hr key={`hr-${idx}`} className="my-4 border-0 border-t border-[var(--border-subtle)]" />);
      return;
    }

    if (trimmed.startsWith("#### ")) {
      blocks.push(
        <h4 key={`h4-${idx}`} className="mt-4 mb-1.5 text-sm font-semibold text-[var(--text-primary)]">
          {renderInlineTokens(trimmed.slice(5), `h4-${idx}`)}
        </h4>
      );
      return;
    }
    if (trimmed.startsWith("### ")) {
      blocks.push(
        <h3 key={`h3-${idx}`} className="mt-4 mb-1.5 text-[15px] font-semibold text-[var(--text-primary)]">
          {renderInlineTokens(trimmed.slice(4), `h3-${idx}`)}
        </h3>
      );
      return;
    }
    if (trimmed.startsWith("## ")) {
      blocks.push(
        <h2
          key={`h2-${idx}`}
          className="mt-6 mb-2 border-b border-[var(--border-subtle)]/70 pb-1.5 text-base sm:text-lg font-bold text-[var(--text-primary)]"
        >
          {renderInlineTokens(trimmed.slice(3), `h2-${idx}`)}
        </h2>
      );
      return;
    }
    if (trimmed.startsWith("# ")) {
      blocks.push(
        <h1
          key={`h1-${idx}`}
          className="mt-2 mb-3 border-b border-[var(--border-subtle)] pb-2 text-lg sm:text-xl font-bold text-[var(--text-primary)]"
        >
          {renderInlineTokens(trimmed.slice(2), `h1-${idx}`)}
        </h1>
      );
      return;
    }

    if (trimmed.startsWith("> ")) {
      blocks.push(
        <blockquote
          key={`bq-${idx}`}
          className="my-2 border-l-2 border-[var(--action-primary)]/60 bg-[var(--bg-subtle)]/35 py-1.5 pl-3.5 pr-2 text-sm text-[var(--text-secondary)]"
        >
          {renderInlineTokens(trimmed.slice(2), `bq-${idx}`)}
        </blockquote>
      );
      return;
    }

    const leadingSpaces = rawLine.length - rawLine.trimStart().length;
    const indentLevel = Math.min(4, Math.floor(leadingSpaces / 2));

    const ulMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
    if (ulMatch) {
      blocks.push(
        <div
          key={`ul-${idx}`}
          style={indentLevel > 0 ? { paddingLeft: `${indentLevel * 18}px` } : undefined}
          className="flex items-start gap-2 py-0.5 text-sm leading-relaxed text-[var(--text-primary)]"
        >
          <span
            aria-hidden="true"
            className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--action-primary)]/75"
          />
          <span className="min-w-0 flex-1">{renderInlineTokens(ulMatch[1], `ul-${idx}`)}</span>
        </div>
      );
      return;
    }

    const olMatch = /^(\d+\.)\s+(.*)$/.exec(trimmed);
    if (olMatch) {
      blocks.push(
        <div
          key={`ol-${idx}`}
          style={indentLevel > 0 ? { paddingLeft: `${indentLevel * 18}px` } : undefined}
          className="flex items-start gap-2 py-0.5 text-sm leading-relaxed text-[var(--text-primary)]"
        >
          <span className="shrink-0 font-mono text-xs font-semibold text-[var(--action-primary)] tabular-nums mt-0.5">
            {olMatch[1]}
          </span>
          <span className="min-w-0 flex-1">{renderInlineTokens(olMatch[2], `ol-${idx}`)}</span>
        </div>
      );
      return;
    }

    blocks.push(
      <p key={`p-${idx}`} className="text-sm leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
        {renderInlineTokens(rawLine, `p-${idx}`)}
      </p>
    );
  });

  if (inCode) {
    flushCode("code-end");
  }

  return <div className={cn("w-full space-y-1", className)}>{blocks}</div>;
}
