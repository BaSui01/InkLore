import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  ChevronsUpDown,
  Globe,
  ShieldCheck,
} from 'lucide-react';
import type { ToolCompletedPayload, ToolGuardDecidedPayload } from '@inklore/contracts';
import { useTranslation } from '@inklore/i18n';
import { AgentAvatarIcon, Badge, cn } from '@inklore/ui';
import { AgentMotionIcon, type MotionIconKind } from './AgentMotionIcons';
import type { AgentMotionPack } from '../types';

export interface ActiveToolItem {
  toolName: string;
  toolKey?: string;
  toolTitle?: string;
  agentKey?: string;
  agentTitle?: string;
  startedAt: number;
  summary?: string;
  argumentsSummary?: string;
  argumentsPreview?: Record<string, unknown>;
}

export interface ToolExecutionTimelineProps {
  activeTools: Array<[string, ActiveToolItem]>;
  completedTools: ToolCompletedPayload[];
  guardDecisions?: ToolGuardDecidedPayload[];
  seenTools?: Map<string, { key?: string; title?: string }>;
  animPack: AgentMotionPack;
  resolveToolLabel: (toolKey?: string | null, toolTitle?: string | null) => string;
  formatGuardDecision?: (verdict: string, confidencePct: number) => string;
  onNavigateRelation?: (relationId?: string) => void;
  compactHeaderLabel?: string;
  defaultCollapsed?: boolean;
  hideHeader?: boolean;
  hideAgentPrefix?: boolean;
}

const HIDDEN_TECH_KEYS = new Set([
  'novel_id',
  'chapter_id',
  'volume_id',
  'node_id',
  'parent_id',
  'doc_id',
  'entity_id',
  'relation_id',
  'subject_id',
  'object_id',
  'clue_id',
  'sub_node_id',
  'planned_reveal_node_id',
  'planted_node_id',
  'expected_revision',
  'source_revision',
  'revision',
  'world_revision',
  'tool_key',
  'invocation_id',
  'agent_key',
  'target_resource_id',
  'bound_to_run',
]);

const UUID_VALUE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TranslateFn = (key: string, ...args: Array<string | number>) => string;

function translateField(t: TranslateFn, key: string): string {
  const i18nKey = `agentField.${key}`;
  const val = t(i18nKey);
  return val && val !== i18nKey ? val : key.replace(/_/g, ' ');
}

function translateAction(t: TranslateFn, action: string): string {
  const clean = action.trim();
  const i18nKey = `agentAction.${clean.toLowerCase()}`;
  const val = t(i18nKey);
  return val && val !== i18nKey ? val : clean;
}

function translateErrorCode(t: TranslateFn, errorCode?: string | null): string {
  if (!errorCode) return t('agentError.fallback');
  const i18nKey = `agentError.${errorCode}`;
  const val = t(i18nKey);
  return val && val !== i18nKey ? val : t('agentError.fallback');
}

export function resolveActionFromPreviews(
  argsPreview?: Record<string, unknown>,
  resultPreview?: Record<string, unknown>
): string {
  const fromArgs = argsPreview && typeof argsPreview.action === 'string' ? argsPreview.action.trim() : '';
  if (fromArgs) return fromArgs;
  const fromRes = resultPreview && typeof resultPreview.action === 'string' ? resultPreview.action.trim() : '';
  return fromRes;
}

type ToolGlyphKind =
  | 'search'
  | 'relation_link'
  | 'relation_unlink'
  | 'entity'
  | 'chapter_write'
  | 'outline'
  | 'compliance'
  | 'image'
  | 'subagent'
  | 'project'
  | 'knowledge'
  | 'delete'
  | 'ask'
  | 'web'
  | 'web_fetch'
  | 'generic';

function resolveToolGlyphKind(
  toolKey?: string | null,
  action?: string
): { kind: ToolGlyphKind; color: string } {
  switch (toolKey) {
    case 'novel_worldview':
      switch (action) {
        case 'upsert_relation':
        case 'batch_upsert_relations':
          return { kind: 'relation_link', color: 'var(--action-primary)' };
        case 'delete_relation':
          return { kind: 'relation_unlink', color: 'var(--status-danger)' };
        case 'upsert_character':
          return { kind: 'entity', color: 'var(--accent-gold-text)' };
        case 'upsert_lore':
          return { kind: 'knowledge', color: 'var(--status-success)' };
        case 'check_facts':
          return { kind: 'compliance', color: 'var(--status-success)' };
        default:
          return { kind: 'search', color: 'var(--status-info)' };
      }
    case 'novel_project':
      return { kind: 'project', color: 'var(--action-primary)' };
    case 'novel_chapters':
      if (action === 'create' || action === 'write_draft' || action === 'update') {
        return { kind: 'chapter_write', color: 'var(--accent-gold-text)' };
      }
      return { kind: 'search', color: 'var(--status-info)' };
    case 'novel_chapter_delete':
      return { kind: 'delete', color: 'var(--status-danger)' };
    case 'novel_outline':
      return { kind: 'outline', color: 'var(--status-info)' };
    case 'novel_knowledge':
      return { kind: 'knowledge', color: 'var(--status-success)' };
    case 'novel_generate_image':
      return { kind: 'image', color: 'var(--accent-gold-text)' };
    case 'list_subagents':
    case 'delegate_subagent':
      return { kind: 'subagent', color: 'var(--action-primary)' };
    case 'ask_user':
      return { kind: 'ask', color: 'var(--status-warning)' };
    case 'web_research':
      return action === 'fetch'
        ? { kind: 'web_fetch', color: 'var(--accent-gold-text)' }
        : { kind: 'web', color: 'var(--status-info)' };
    default:
      return { kind: 'generic', color: 'var(--text-secondary)' };
  }
}

/** Frameless 14px hand-drawn dual-tone inline SVG glyph fused directly into the paper canvas. */
function ToolGlyph({
  toolKey,
  action,
  failed,
  targetAgentKey,
  size = 14,
}: {
  toolKey?: string | null;
  action?: string;
  failed?: boolean;
  targetAgentKey?: string;
  size?: number;
}) {
  if (toolKey === 'delegate_subagent' && targetAgentKey) {
    return (
      <AgentAvatarIcon
        definitionKey={targetAgentKey}
        size={Math.max(14, size + 1)}
        animated={false}
      />
    );
  }

  const resolved = resolveToolGlyphKind(toolKey, action);
  const stroke = failed ? 'var(--status-danger)' : resolved.color;
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    className: 'shrink-0',
    'aria-hidden': true as const,
  };

  switch (resolved.kind) {
    case 'search':
      return (
        <svg {...props}>
          <circle cx='7' cy='7' r='4.2' stroke={stroke} strokeWidth='1.4' fill={stroke} fillOpacity='0.08' />
          <path d='M10.2 10.2L13.5 13.5' stroke={stroke} strokeWidth='1.5' strokeLinecap='round' />
        </svg>
      );
    case 'relation_link':
      return (
        <svg {...props}>
          <path d='M4.5 11.2C5.2 7.2 7.5 4.8 11.5 4.8' stroke={stroke} strokeWidth='1.4' strokeLinecap='round' />
          <circle cx='4.2' cy='11.5' r='2' fill={stroke} fillOpacity='0.22' stroke={stroke} strokeWidth='1.3' />
          <circle cx='11.8' cy='4.5' r='2' fill={stroke} fillOpacity='0.9' />
        </svg>
      );
    case 'relation_unlink':
      return (
        <svg {...props}>
          <path d='M4 11.5L6.5 9M9.5 6.5L12 4' stroke={stroke} strokeWidth='1.4' strokeLinecap='round' />
          <path d='M6.5 6.5L9.5 9.5' stroke={stroke} strokeWidth='1.3' strokeLinecap='round' opacity='0.7' />
          <circle cx='3.8' cy='11.8' r='1.7' stroke={stroke} strokeWidth='1.3' />
          <circle cx='12.2' cy='3.8' r='1.7' stroke={stroke} strokeWidth='1.3' />
        </svg>
      );
    case 'entity':
      return (
        <svg {...props}>
          <circle cx='8' cy='5.2' r='2.4' fill={stroke} fillOpacity='0.18' stroke={stroke} strokeWidth='1.35' />
          <path d='M3.3 13.2C3.9 10.7 5.7 9.5 8 9.5C10.3 9.5 12.1 10.7 12.7 13.2' stroke={stroke} strokeWidth='1.35' strokeLinecap='round' />
        </svg>
      );
    case 'chapter_write':
      return (
        <svg {...props}>
          <path d='M11.8 2.5L13.5 4.2L6.2 11.5L3.2 12.8L4.5 9.8L11.8 2.5Z' fill={stroke} fillOpacity='0.16' stroke={stroke} strokeWidth='1.3' strokeLinejoin='round' />
          <path d='M9.8 4.5L11.5 6.2' stroke={stroke} strokeWidth='1.2' strokeLinecap='round' />
        </svg>
      );
    case 'outline':
      return (
        <svg {...props}>
          <path d='M2.5 11.5L6 6.5L9.5 9.2L13.5 4' stroke={stroke} strokeWidth='1.4' strokeLinecap='round' strokeLinejoin='round' />
          <circle cx='6' cy='6.5' r='1.3' fill={stroke} />
          <circle cx='13.5' cy='4' r='1.3' fill={stroke} />
        </svg>
      );
    case 'compliance':
      return (
        <svg {...props}>
          <path d='M8 2.2L12.8 4.1V7.9C12.8 10.7 10.8 12.8 8 13.8C5.2 12.8 3.2 10.7 3.2 7.9V4.1L8 2.2Z' fill={stroke} fillOpacity='0.12' stroke={stroke} strokeWidth='1.35' />
          <path d='M5.8 8.1L7.3 9.6L10.3 6.5' stroke={stroke} strokeWidth='1.4' strokeLinecap='round' strokeLinejoin='round' />
        </svg>
      );
    case 'image':
      return (
        <svg {...props}>
          <rect x='2.5' y='3' width='11' height='10' rx='2' stroke={stroke} strokeWidth='1.3' fill={stroke} fillOpacity='0.08' />
          <path d='M3.5 11L6.5 7.8L8.8 10L10.6 8.3L12.8 11' stroke={stroke} strokeWidth='1.3' strokeLinecap='round' strokeLinejoin='round' />
          <circle cx='10.4' cy='5.6' r='1' fill={stroke} />
        </svg>
      );
    case 'subagent':
      return (
        <svg {...props}>
          <circle cx='8' cy='4' r='1.8' fill={stroke} />
          <path d='M8 5.8V8.2M8 8.2L4.2 11.2M8 8.2L11.8 11.2' stroke={stroke} strokeWidth='1.3' strokeLinecap='round' />
          <circle cx='4' cy='11.8' r='1.6' stroke={stroke} strokeWidth='1.3' fill={stroke} fillOpacity='0.15' />
          <circle cx='12' cy='11.8' r='1.6' stroke={stroke} strokeWidth='1.3' fill={stroke} fillOpacity='0.15' />
        </svg>
      );
    case 'knowledge':
    case 'project':
      return (
        <svg {...props}>
          <path d='M3.2 3.2H11.6C12.3 3.2 12.8 3.7 12.8 4.4V12.8H4.4C3.7 12.8 3.2 12.3 3.2 11.6V3.2Z' fill={stroke} fillOpacity='0.1' stroke={stroke} strokeWidth='1.3' />
          <path d='M5.6 6.2H10.4M5.6 8.8H9.2' stroke={stroke} strokeWidth='1.25' strokeLinecap='round' />
        </svg>
      );
    case 'delete':
      return (
        <svg {...props}>
          <path d='M3.5 4.5H12.5M6 4.5V3.2H10V4.5M5 4.5L5.5 12.5H10.5L11 4.5' stroke={stroke} strokeWidth='1.3' strokeLinecap='round' strokeLinejoin='round' />
        </svg>
      );
    case 'ask':
      return (
        <svg {...props}>
          <circle cx='8' cy='8' r='5.5' stroke={stroke} strokeWidth='1.3' fill={stroke} fillOpacity='0.1' />
          <path d='M6.7 6.4C6.9 5.6 7.4 5.2 8.1 5.2C8.9 5.2 9.4 5.7 9.4 6.4C9.4 7.1 8.5 7.5 8 8.1V8.9' stroke={stroke} strokeWidth='1.3' strokeLinecap='round' />
          <circle cx='8' cy='10.8' r='0.7' fill={stroke} />
        </svg>
      );
    case 'web':
      return (
        <svg {...props}>
          <circle cx='8' cy='8' r='5.4' stroke={stroke} strokeWidth='1.3' fill={stroke} fillOpacity='0.08' />
          <ellipse cx='8' cy='8' rx='2.4' ry='5.4' stroke={stroke} strokeWidth='1.15' />
          <path d='M3 6.2H13M3 9.8H13' stroke={stroke} strokeWidth='1.1' strokeLinecap='round' />
        </svg>
      );
    case 'web_fetch':
      return (
        <svg {...props}>
          <rect x='2.8' y='2.8' width='8.4' height='10.4' rx='1.8' stroke={stroke} strokeWidth='1.3' fill={stroke} fillOpacity='0.08' />
          <path d='M5 6.2H8.8M5 8.8H7.8' stroke={stroke} strokeWidth='1.2' strokeLinecap='round' />
          <path d='M10.2 5.8L13.4 2.6M11 2.6H13.4V5' stroke={stroke} strokeWidth='1.3' strokeLinecap='round' strokeLinejoin='round' />
        </svg>
      );
    default:
      return (
        <svg {...props}>
          <circle cx='8' cy='8' r='5.2' stroke={stroke} strokeWidth='1.3' strokeDasharray='4 2.5' />
          <circle cx='8' cy='8' r='1.7' fill={stroke} />
        </svg>
      );
  }
}

function formatDuration(ms?: number): string | null {
  if (ms === undefined || ms === null || ms < 0) return null;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatScalarValue(key: string, val: unknown, t: TranslateFn): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'boolean') return val ? t('agentApproval.booleanYes') : t('agentApproval.booleanNo');
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') {
    if (key === 'action' || key === 'operation') {
      return translateAction(t, val);
    }
    if (key === 'error_code') {
      return translateErrorCode(t, val);
    }
    return val;
  }
  return JSON.stringify(val);
}

function formatProviderDisplay(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().toLowerCase();
  if (!clean) return '';
  const map: Record<string, string> = {
    tavily: 'Tavily',
    exa: 'Exa',
    bocha: '博查',
    serper: 'Serper',
    brave: 'Brave',
    searxng: 'SearXNG',
    wikipedia: 'Wikipedia',
    duckduckgo: 'DuckDuckGo',
    jina: 'Jina',
    firecrawl: 'Firecrawl',
    anysearch: 'AnySearch',
  };
  return map[clean] ?? raw.trim();
}

function safeExternalHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractDomainLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl;
  }
}

function WebSearchResultList({
  preview,
  argQuery,
}: {
  preview?: Record<string, unknown>;
  argQuery?: string;
}) {
  const providerLabel = formatProviderDisplay(preview?.provider);
  const query =
    (typeof preview?.query === 'string' && preview.query.trim()) ||
    (argQuery && argQuery.trim()) ||
    '';
  const rawResults = Array.isArray(preview?.results) ? preview.results : [];
  const totalCount =
    typeof preview?.results_count === 'number' ? preview.results_count : rawResults.length;

  const items = rawResults
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      const href = safeExternalHref(rec.url);
      const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : href || '未知网页';
      const snippet = typeof rec.snippet === 'string' ? rec.snippet.trim() : '';
      return { href, title, snippet, domain: href ? extractDomainLabel(href) : '' };
    })
    .filter((v): v is { href: string | null; title: string; snippet: string; domain: string } => Boolean(v));

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2 text-[10.5px]'>
        <div className='flex min-w-0 items-center gap-1.5'>
          {providerLabel ? (
            <span className='inline-flex items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-medium text-[var(--text-primary)]'>
              <Globe size={10} className='text-[var(--status-info)]' aria-hidden='true' />
              {providerLabel}
            </span>
          ) : null}
          {query ? (
            <span className='truncate text-[var(--text-secondary)]' title={query}>
              检索词：{query}
            </span>
          ) : null}
        </div>
        {totalCount > 0 ? (
          <span className='shrink-0 rounded-full bg-[var(--status-success-bg)] px-2 py-0.5 font-medium text-[var(--status-success)] tabular-nums'>
            命中 {totalCount} 条
          </span>
        ) : null}
      </div>

      {items.length > 0 ? (
        <div className='space-y-1.5'>
          {items.map((item, idx) => {
            const inner = (
              <div className='flex items-start justify-between gap-2'>
                <div className='min-w-0 flex-1 space-y-0.5'>
                  <div className='flex flex-wrap items-center gap-1.5'>
                    {item.domain ? (
                      <span className='shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-px font-mono text-[9.5px] text-[var(--text-muted)]'>
                        {item.domain}
                      </span>
                    ) : null}
                    <span className='truncate font-medium text-[11px] text-[var(--text-primary)] group-hover/src:text-[var(--action-primary)]'>
                      {item.title}
                    </span>
                  </div>
                  {item.snippet ? (
                    <p className='line-clamp-2 text-[10.5px] leading-relaxed text-[var(--text-secondary)]'>
                      {item.snippet}
                    </p>
                  ) : null}
                </div>
                {item.href ? (
                  <ArrowUpRight
                    size={12}
                    className='mt-0.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover/src:translate-x-0.5 group-hover/src:-translate-y-0.5 group-hover/src:text-[var(--action-primary)]'
                    aria-hidden='true'
                  />
                ) : null}
              </div>
            );

            return item.href ? (
              <a
                key={`${item.href}-${idx}`}
                href={item.href}
                target='_blank'
                rel='noopener noreferrer'
                className='group/src block rounded-md border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/35 px-2.5 py-2 transition-colors hover:border-[var(--action-primary)]/40 hover:bg-[var(--bg-subtle)]/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40'
              >
                {inner}
              </a>
            ) : (
              <div
                key={`item-${idx}`}
                className='rounded-md border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/35 px-2.5 py-2'
              >
                {inner}
              </div>
            );
          })}
          {totalCount > items.length ? (
            <div className='px-1 text-[10px] text-[var(--text-muted)]'>
              已展示前 {items.length} 条精选来源（共 {totalCount} 条结果已供模型阅读）
            </div>
          ) : null}
        </div>
      ) : (
        <div className='rounded-md border border-dashed border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)]'>
          该历史记录未保存明细列表，新发起的联网检索将完整呈现来源标题、链接与正文摘录。
        </div>
      )}
    </div>
  );
}

function WebFetchResultCard({
  preview,
  argUrl,
}: {
  preview?: Record<string, unknown>;
  argUrl?: string;
}) {
  const href = safeExternalHref(preview?.url) ?? safeExternalHref(argUrl);
  const title = typeof preview?.title === 'string' && preview.title.trim() ? preview.title.trim() : '';
  const excerpt =
    (typeof preview?.excerpt === 'string' && preview.excerpt.trim()) ||
    (typeof preview?.content === 'string' && preview.content.trim()) ||
    '';
  const contentLen = typeof preview?.content_length === 'number' ? preview.content_length : 0;
  const truncated = preview?.truncated === true;

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2 text-[10.5px]'>
        {href ? (
          <a
            href={href}
            target='_blank'
            rel='noopener noreferrer'
            className='inline-flex min-w-0 max-w-full items-center gap-1.5 font-medium text-[var(--action-primary)] hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40'
          >
            <span className='shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-px font-mono text-[9.5px] text-[var(--text-muted)]'>
              {extractDomainLabel(href)}
            </span>
            <span className='truncate'>{title || href}</span>
            <ArrowUpRight size={11} className='shrink-0' aria-hidden='true' />
          </a>
        ) : (
          <span className='truncate font-medium text-[var(--text-primary)]'>{title || '网页内容'}</span>
        )}
        <div className='flex shrink-0 items-center gap-1.5'>
          {contentLen > 0 ? (
            <span className='rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)] tabular-nums'>
              {contentLen} 字
            </span>
          ) : null}
          {truncated ? (
            <span className='rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]'>
              已截断精简
            </span>
          ) : null}
        </div>
      </div>
      {excerpt ? (
        <div className='rounded-md border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap'>
          {excerpt}
        </div>
      ) : null}
    </div>
  );
}

function renderArrayPreview(arr: unknown[]): React.ReactNode {
  if (arr.length === 0) {
    return <span className='text-[var(--text-muted)]'>—</span>;
  }
  const hasObjects = arr.some((item) => item && typeof item === 'object');
  if (hasObjects) {
    return (
      <div className='space-y-1'>
        {arr.map((item, idx) => {
          if (!item || typeof item !== 'object') {
            return (
              <div key={idx} className='text-[10.5px] text-[var(--text-muted)]'>
                {String(item)}
              </div>
            );
          }
          const obj = item as Record<string, unknown>;
          const primary =
            (typeof obj.title === 'string' && obj.title) ||
            (typeof obj.name === 'string' && obj.name) ||
            (typeof obj.agent_title === 'string' && obj.agent_title) ||
            `#${idx + 1}`;
          const secondary =
            (typeof obj.category === 'string' ? obj.category : '') ||
            (typeof obj.status === 'string' ? obj.status : '');
          const excerpt =
            (typeof obj.excerpt === 'string' && obj.excerpt.trim()) ||
            (typeof obj.snippet === 'string' && obj.snippet.trim()) ||
            '';
          return (
            <div
              key={idx}
              className='rounded-md border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 px-2 py-1.5 text-[10.5px]'
            >
              <div className='flex flex-wrap items-center gap-1.5'>
                <span className='font-medium text-[var(--text-primary)]'>{primary}</span>
                {secondary ? (
                  <span className='rounded bg-[var(--bg-surface)] px-1.5 py-px text-[9.5px] text-[var(--text-muted)]'>
                    {secondary}
                  </span>
                ) : null}
              </div>
              {excerpt ? (
                <p className='mt-0.5 line-clamp-2 leading-relaxed text-[var(--text-secondary)]'>{excerpt}</p>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className='flex flex-wrap gap-1'>
      {arr.map((item, idx) => {
        if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
          if (typeof item === 'string' && UUID_VALUE_RE.test(item.trim())) return null;
          return (
            <span
              key={idx}
              className='inline-flex items-center rounded-md bg-[var(--bg-subtle)]/75 px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]'
            >
              {String(item)}
            </span>
          );
        }
        return (
          <span key={idx} className='text-[10.5px] text-[var(--text-secondary)]'>
            {JSON.stringify(item)}
          </span>
        );
      })}
    </div>
  );
}

function PreviewKeyValueList({
  data,
  t,
}: {
  data: Record<string, unknown>;
  t: TranslateFn;
}) {
  const entries = Object.entries(data).filter(([key, val]) => {
    if (val === undefined || val === null || val === '') return false;
    if (HIDDEN_TECH_KEYS.has(key)) return false;
    if (typeof val === 'string' && UUID_VALUE_RE.test(val.trim())) return false;
    return true;
  });
  if (entries.length === 0) {
    return <span className='text-[11px] text-[var(--text-muted)]'>{t('agentApproval.noParams')}</span>;
  }

  return (
    <dl className='grid grid-cols-[minmax(68px,auto)_1fr] gap-x-3 gap-y-1 text-[11px] leading-relaxed'>
      {entries.map(([key, val]) => {
        const label = translateField(t, key);
        return (
          <React.Fragment key={key}>
            <dt className='truncate font-medium text-[var(--text-muted)]'>{label}</dt>
            <dd className='min-w-0 break-words text-[var(--text-secondary)]'>
              {Array.isArray(val) ? (
                renderArrayPreview(val)
              ) : val && typeof val === 'object' ? (
                <div className='space-y-0.5 pl-2 border-l border-[var(--border-subtle)]'>
                  {Object.entries(val as Record<string, unknown>)
                    .filter(([subKey, subVal]) => {
                      if (subVal === undefined || subVal === null || subVal === '') return false;
                      if (HIDDEN_TECH_KEYS.has(subKey)) return false;
                      if (typeof subVal === 'string' && UUID_VALUE_RE.test(subVal.trim())) return false;
                      return true;
                    })
                    .map(([subKey, subVal]) => (
                      <div key={subKey} className='flex flex-wrap items-baseline gap-1.5'>
                        <span className='text-[10.5px] text-[var(--text-muted)]'>
                          {translateField(t, subKey)}:
                        </span>
                        <span className='break-words text-[var(--text-primary)]'>
                          {Array.isArray(subVal) ? renderArrayPreview(subVal) : formatScalarValue(subKey, subVal, t)}
                        </span>
                      </div>
                    ))}
                </div>
              ) : (
                <span className='whitespace-pre-wrap font-normal text-[var(--text-primary)]'>
                  {formatScalarValue(key, val, t)}
                </span>
              )}
            </dd>
          </React.Fragment>
        );
      })}
    </dl>
  );
}

interface InlineRelationPreviewItem {
  id?: string;
  subject_name: string;
  predicate: string;
  object_name: string;
  weight?: number;
  operation?: string;
}

function extractInlineRelations(preview?: Record<string, unknown>): InlineRelationPreviewItem[] {
  if (!preview) return [];
  const items: InlineRelationPreviewItem[] = [];
  const pushOne = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const obj = raw as Record<string, unknown>;
    const sub = typeof obj.subject_name === 'string' ? obj.subject_name.trim() : '';
    const pred =
      (typeof obj.predicate === 'string' && obj.predicate.trim()) ||
      (typeof obj.relation_type === 'string' && obj.relation_type.trim()) ||
      '';
    const end = typeof obj.object_name === 'string' ? obj.object_name.trim() : '';
    if (!sub || !pred || !end) return;
    items.push({
      id: typeof obj.id === 'string' ? obj.id : undefined,
      subject_name: sub,
      predicate: pred,
      object_name: end,
      weight: typeof obj.weight === 'number' ? obj.weight : undefined,
      operation: typeof obj.operation === 'string' ? obj.operation : undefined,
    });
  };
  if (preview.relation) pushOne(preview.relation);
  if (Array.isArray(preview.relations)) {
    for (const r of preview.relations.slice(0, 6)) pushOne(r);
  }
  return items;
}

function filterPreviewForInlineRelations(
  preview: Record<string, unknown> | undefined,
  hasInlineRelations: boolean
): Record<string, unknown> | undefined {
  if (!preview || !hasInlineRelations) return preview;
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(preview)) {
    if (k === 'relation' || k === 'relations') continue;
    next[k] = v;
  }
  return next;
}

function RelationPreviewList({
  items,
  isDelete,
  indented = true,
  onNavigateRelation,
}: {
  items: InlineRelationPreviewItem[];
  isDelete?: boolean;
  indented?: boolean;
  onNavigateRelation?: (relationId?: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 py-0.5', indented && 'ml-5')}>
      {items.map((rel, idx) => {
        const clickable = !isDelete && Boolean(onNavigateRelation);
        return (
          <button
            key={`${rel.id ?? idx}-${rel.subject_name}-${rel.predicate}-${rel.object_name}`}
            type='button'
            disabled={!clickable}
            onClick={() => onNavigateRelation?.(rel.id)}
            title={clickable ? '点击在全书关系图谱中定位高亮' : undefined}
            className={cn(
              'group/rel inline-flex items-center gap-1.5 text-[11px] transition-colors',
              isDelete
                ? 'text-[var(--status-danger)] line-through opacity-80'
                : 'text-[var(--text-secondary)]',
              clickable && 'hover:text-[var(--action-primary)] cursor-pointer'
            )}
          >
            <span className='font-semibold text-[var(--text-primary)] max-w-[84px] truncate'>
              {rel.subject_name}
            </span>
            <span className='text-[var(--text-muted)]' aria-hidden='true'>—</span>
            <span className='rounded bg-[var(--action-primary)]/10 px-1 py-px text-[10px] font-medium text-[var(--action-primary)] max-w-[112px] truncate'>
              {rel.predicate}
            </span>
            <ArrowRight size={10} className='shrink-0 text-[var(--text-muted)]' aria-hidden='true' />
            <span className='font-semibold text-[var(--text-primary)] max-w-[84px] truncate'>
              {rel.object_name}
            </span>
            {rel.weight !== undefined ? (
              <span className='font-mono text-[10px] text-[var(--text-muted)] tabular-nums'>
                · {rel.weight}
              </span>
            ) : null}
            {clickable ? (
              <ArrowUpRight
                size={11}
                className='shrink-0 text-[var(--action-primary)] opacity-60 transition-opacity group-hover/rel:opacity-100'
                aria-hidden='true'
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function resolveToolMotionKind(toolKey?: string | null, action?: string): MotionIconKind {
  const act = (action || '').toLowerCase();
  const key = (toolKey || '').toLowerCase();
  if (
    key === 'delegate_subagent' ||
    key === 'list_subagents' ||
    key === 'query_agents' ||
    act.includes('subagent')
  ) {
    return 'spawn';
  }
  if (key === 'ask_user') {
    return 'clarify';
  }
  if (key === 'novel_chapter_delete' || act === 'delete_relation' || act.includes('delete')) {
    return 'delete';
  }
  if (key === 'novel_generate_image' || act.includes('image') || act.includes('cover')) {
    return 'image';
  }
  if (key === 'novel_outline') {
    return 'outline';
  }
  if (key === 'novel_project') {
    return ['create', 'update_meta', 'upsert_volume', 'update'].includes(act) ? 'nib' : 'radar';
  }
  if (key === 'novel_chapters') {
    return [
      'create',
      'write_draft',
      'update',
      'create_chapter',
      'update_chapter',
      'save_body',
      'rewrite_chapter',
      'draft',
      'write',
    ].includes(act)
      ? 'nib'
      : 'radar';
  }
  if (key === 'novel_worldview') {
    if (act === 'check_facts') return 'guard';
    if (
      ['upsert_character', 'upsert_lore', 'upsert_relation', 'batch_upsert_relations'].includes(
        act
      )
    ) {
      return 'link';
    }
    return 'radar';
  }
  if (key === 'novel_knowledge') {
    return ['save_note', 'create', 'update'].includes(act) ? 'nib' : 'radar';
  }
  if (
    key === 'novel_compliance' ||
    key === 'compliance' ||
    act.includes('audit') ||
    act.includes('check') ||
    act.includes('verify')
  ) {
    return 'guard';
  }
  if (
    key === 'web_research' ||
    key === 'web_search' ||
    act.includes('list') ||
    act.includes('get') ||
    act.includes('search') ||
    act.includes('read') ||
    act.includes('query')
  ) {
    return 'radar';
  }
  return 'run';
}

export const ToolExecutionTimeline: React.FC<ToolExecutionTimelineProps> = ({
  activeTools,
  completedTools,
  guardDecisions = [],
  seenTools,
  animPack,
  resolveToolLabel,
  formatGuardDecision,
  onNavigateRelation,
  compactHeaderLabel,
  defaultCollapsed = false,
  hideHeader = false,
  hideAgentPrefix = false,
}) => {
  const { t } = useTranslation();
  const [groupOpen, setGroupOpen] = useState(!defaultCollapsed);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Match AI guard decisions directly to the completed tool invocation row when possible.
  const { guardByToolIdx, unattachedGuards } = useMemo(() => {
    const byIdx = new Map<number, ToolGuardDecidedPayload[]>();
    const remaining: ToolGuardDecidedPayload[] = [];
    for (const decision of guardDecisions) {
      let matchedIdx = -1;
      for (let i = completedTools.length - 1; i >= 0; i -= 1) {
        const tool = completedTools[i];
        const tk = tool.tool_key ?? seenTools?.get(tool.invocation_id)?.key;
        if (tool.node_id === decision.node_id && (!decision.tool_key || decision.tool_key === tk)) {
          matchedIdx = i;
          break;
        }
      }
      if (matchedIdx < 0 && decision.tool_key) {
        for (let i = completedTools.length - 1; i >= 0; i -= 1) {
          const tool = completedTools[i];
          const tk = tool.tool_key ?? seenTools?.get(tool.invocation_id)?.key;
          if (tk === decision.tool_key) {
            matchedIdx = i;
            break;
          }
        }
      }
      if (matchedIdx >= 0) {
        const list = byIdx.get(matchedIdx) ?? [];
        list.push(decision);
        byIdx.set(matchedIdx, list);
      } else {
        remaining.push(decision);
      }
    }
    return { guardByToolIdx: byIdx, unattachedGuards: remaining };
  }, [guardDecisions, completedTools, seenTools]);

  const totalCount = activeTools.length + completedTools.length;
  const hasGuards = guardDecisions.length > 0;
  const failCount = useMemo(
    () => completedTools.filter((item) => !item.success).length,
    [completedTools]
  );
  const totalDurationText = useMemo(() => {
    const sum = completedTools.reduce((acc, item) => acc + (item.duration_ms ?? 0), 0);
    return sum > 0 ? formatDuration(sum) : null;
  }, [completedTools]);

  const completedRowKeys = useMemo(
    () => completedTools.map((tool, idx) => `${tool.invocation_id}-${idx}`),
    [completedTools]
  );
  const allCompletedExpanded =
    completedRowKeys.length > 0 && completedRowKeys.every((k) => Boolean(expandedIds[k]));

  const toggleAllCompleted = () => {
    setExpandedIds((prev) => {
      const next = { ...prev };
      const targetState = !allCompletedExpanded;
      for (const k of completedRowKeys) next[k] = targetState;
      return next;
    });
  };

  const statusText = useMemo(() => {
    if (compactHeaderLabel) return compactHeaderLabel;
    if (activeTools.length > 0) {
      return `执行步骤 · 进行中 ${activeTools.length} · 已完成 ${completedTools.length}`;
    }
    if (completedTools.length >= 2) {
      const allWeb = completedTools.every((item) => {
        const tk = item.tool_key ?? seenTools?.get(item.invocation_id)?.key;
        return tk === 'web_research';
      });
      if (allWeb) {
        let totalHits = 0;
        let fetchCount = 0;
        for (const item of completedTools) {
          const rp = item.result_preview as Record<string, unknown> | undefined;
          const ap = item.arguments_preview as Record<string, unknown> | undefined;
          const act = resolveActionFromPreviews(ap, rp);
          if (act === 'fetch') {
            fetchCount += 1;
          } else if (rp) {
            if (typeof rp.results_count === 'number') totalHits += rp.results_count;
            else if (Array.isArray(rp.results)) totalHits += rp.results.length;
          }
        }
        const parts = [`联网考据 × ${completedTools.length}`];
        if (totalHits > 0) parts.push(`命中 ${totalHits} 条网页`);
        if (fetchCount > 0) parts.push(`抓页 ${fetchCount} 篇`);
        if (failCount > 0) parts.push(`${failCount} 项异常`);
        return parts.join(' · ');
      }
    }
    if (failCount > 0) {
      return `执行步骤 · 共 ${completedTools.length} 步（${failCount} 步异常）`;
    }
    return `执行步骤 · 共 ${completedTools.length} 步`;
  }, [activeTools.length, compactHeaderLabel, completedTools, failCount, seenTools]);

  if (totalCount === 0 && !hasGuards) return null;

  const toggleItem = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className='space-y-1 bg-transparent'>
      {!hideHeader && totalCount > 0 ? (
        <div className='flex items-center justify-between gap-2'>
          <button
            type='button'
            onClick={() => setGroupOpen((v) => !v)}
            className='inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]/65 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40 cursor-pointer'
          >
            <ChevronRight
              size={12}
              className={cn('shrink-0 text-[var(--text-muted)] transition-transform duration-150', groupOpen && 'rotate-90')}
              aria-hidden='true'
            />
            {activeTools.length > 0 ? (
              <AgentMotionIcon
                kind={resolveToolMotionKind(
                  activeTools[0]?.[1]?.toolKey ?? activeTools[0]?.[1]?.toolName,
                  resolveActionFromPreviews(activeTools[0]?.[1]?.argumentsPreview)
                )}
                pack={animPack}
              />
            ) : failCount > 0 ? (
              <AlertTriangle size={12} className='shrink-0 text-[var(--status-danger)]' aria-hidden='true' />
            ) : (
              <CheckCircle2 size={12} className='shrink-0 text-[var(--status-success)]' aria-hidden='true' />
            )}
            <span className='truncate tabular-nums'>{statusText}</span>
            {totalDurationText ? (
              <span className='font-mono text-[10px] text-[var(--text-muted)] tabular-nums'>
                · {totalDurationText}
              </span>
            ) : null}
            {!groupOpen && completedTools.length > 0 ? (
              <span className='ml-1 hidden sm:inline-flex items-center gap-1.5 opacity-85'>
                {completedTools.slice(0, 4).map((tool, i) => {
                  const tk = tool.tool_key ?? seenTools?.get(tool.invocation_id)?.key;
                  const act = resolveActionFromPreviews(
                    tool.arguments_preview as Record<string, unknown> | undefined,
                    tool.result_preview as Record<string, unknown> | undefined
                  );
                  const rawArgAgent = (tool.arguments_preview as Record<string, unknown> | undefined)?.agent_key;
                  const targetAgentKey = typeof rawArgAgent === 'string' ? rawArgAgent : undefined;
                  return (
                    <ToolGlyph
                      key={`${tool.invocation_id}-mini-${i}`}
                      toolKey={tk}
                      action={act}
                      failed={!tool.success}
                      targetAgentKey={targetAgentKey}
                      size={12}
                    />
                  );
                })}
              </span>
            ) : null}
          </button>

          {groupOpen && completedTools.length > 0 ? (
            <button
              type='button'
              onClick={toggleAllCompleted}
              className='inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)]/60 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40 cursor-pointer'
            >
              <ChevronsUpDown size={11} aria-hidden='true' />
              <span>{allCompletedExpanded ? '全部收起' : '全部展开'}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {hideHeader || groupOpen ? (
        <div className={cn('space-y-0.5', !hideHeader && 'ml-2.5 border-l border-[var(--border-subtle)]/75 pl-3')}>
          {activeTools.map(([id, tool]) => {
            const toolKey = tool.toolKey ?? tool.toolName;
            const toolLabel = resolveToolLabel(toolKey, tool.toolTitle);
            const argSummary = tool.argumentsSummary;
            const primaryTitle = argSummary || toolLabel;
            const action = resolveActionFromPreviews(tool.argumentsPreview);
            const activeMotionKind = resolveToolMotionKind(toolKey, action);
            const rawArgAgent = tool.argumentsPreview?.agent_key;
            const targetAgentKey = typeof rawArgAgent === 'string' ? rawArgAgent : undefined;
            const hasArgsPreview = Boolean(tool.argumentsPreview && Object.keys(tool.argumentsPreview).length > 0);
            const isExpanded = Boolean(expandedIds[`active-${id}`]);

            return (
              <div key={id} className='space-y-1'>
                <button
                  type='button'
                  onClick={() => hasArgsPreview && toggleItem(`active-${id}`)}
                  title={argSummary ? `${toolLabel} · ${argSummary}` : toolLabel}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40',
                    hasArgsPreview ? 'hover:bg-[var(--bg-subtle)]/50 cursor-pointer' : 'cursor-default'
                  )}
                >
                  <span className='flex min-w-0 items-center gap-2'>
                    <AgentMotionIcon kind={activeMotionKind} pack={animPack} />
                    <ToolGlyph toolKey={toolKey} action={action} targetAgentKey={targetAgentKey} />
                    {!hideAgentPrefix && tool.agentTitle ? (
                      <span className='shrink-0 text-[10.5px] font-semibold text-[var(--text-secondary)]'>
                        [{tool.agentTitle}]
                      </span>
                    ) : null}
                    <span className='truncate font-medium ink-shimmer-text'>{primaryTitle}</span>
                  </span>
                  <span className='flex shrink-0 items-center gap-1.5 text-[10.5px] font-medium text-[var(--accent-gold-text)]'>
                    <span>运行中</span>
                    {hasArgsPreview ? (
                      <ChevronRight
                        size={12}
                        className={cn('text-[var(--text-muted)] transition-transform duration-150', isExpanded && 'rotate-90')}
                        aria-hidden='true'
                      />
                    ) : null}
                  </span>
                </button>
                {animPack !== 'reduced' ? (
                  <div className='mx-1 ink-sweep-track'><div className='ink-sweep-bar' /></div>
                ) : null}
                {isExpanded && hasArgsPreview && tool.argumentsPreview ? (
                  <div className='ml-5 mt-1 mb-2 border-l border-[var(--border-subtle)]/80 pl-3 py-0.5 space-y-1.5 text-[11px]'>
                    <div className='text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]'>
                      {t('agentField.operation')}
                    </div>
                    <PreviewKeyValueList data={tool.argumentsPreview} t={t} />
                  </div>
                ) : null}
              </div>
            );
          })}

          {completedTools.map((tool, idx) => {
            const remembered = seenTools?.get(tool.invocation_id);
            const toolKey = tool.tool_key ?? remembered?.key;
            const toolLabel = resolveToolLabel(toolKey, tool.tool_title ?? remembered?.title);
            const rowKey = `${tool.invocation_id}-${idx}`;
            const isExpanded = Boolean(expandedIds[rowKey]);
            const durationText = formatDuration(tool.duration_ms);
            const argSummary = tool.arguments_summary;
            const primaryTitle = argSummary || toolLabel;
            const rawArgsPreview = tool.arguments_preview as Record<string, unknown> | undefined;
            const rawResPreview = tool.result_preview as Record<string, unknown> | undefined;
            const action = resolveActionFromPreviews(rawArgsPreview, rawResPreview);
            const rawTargetAgentKey = rawResPreview?.agent_key ?? rawArgsPreview?.agent_key;
            const targetAgentKey = typeof rawTargetAgentKey === 'string' ? rawTargetAgentKey : undefined;
            const rawResSummary =
              tool.result_summary ||
              (tool.error_code
                ? translateErrorCode(t, tool.error_code)
                : tool.success
                  ? t('agentState.completed')
                  : t('agentError.fallback'));
            const attachedGuards = guardByToolIdx.get(idx) ?? [];
            const resSummary =
              toolKey === 'novel_chapters' && (action === 'read' || action === 'get') && rawResSummary.startsWith('已保存')
                ? rawResSummary.replace(/^已保存/, '已读取')
                : rawResSummary;
            const hasArgsPreview = Boolean(rawArgsPreview && Object.keys(rawArgsPreview).length > 0);
            const inlineRelations =
              toolKey === 'novel_worldview'
                ? extractInlineRelations(rawResPreview)
                : [];
            const isRelationMutation =
              action === 'upsert_relation' ||
              action === 'batch_upsert_relations' ||
              action === 'delete_relation';
            const isDeleteRelation = action === 'delete_relation';

            // Avoid duplicating inline relation pills as raw objects inside PreviewKeyValueList
            const filteredResPreview = filterPreviewForInlineRelations(rawResPreview, inlineRelations.length > 0);
            const hasResPreview = Boolean(
              filteredResPreview && Object.keys(filteredResPreview).length > 0
            );
            const isWebSearchResult =
              tool.success &&
              toolKey === 'web_research' &&
              action !== 'fetch' &&
              (action === 'search' || Array.isArray(rawResPreview?.results));
            const isWebFetchResult =
              tool.success && toolKey === 'web_research' && action === 'fetch';

            return (
              <div key={rowKey} className='group'>
                <button
                  type='button'
                  onClick={() => toggleItem(rowKey)}
                  aria-expanded={isExpanded}
                  title={argSummary ? `${toolLabel} · ${argSummary}` : toolLabel}
                  className={cn(
                    'flex w-full flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-0.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40 cursor-pointer',
                    isExpanded ? 'bg-[var(--bg-subtle)]/50' : 'hover:bg-[var(--bg-subtle)]/45'
                  )}
                >
                  <span className='flex min-w-0 flex-1 items-center gap-2'>
                    <ToolGlyph
                      toolKey={toolKey}
                      action={action}
                      failed={!tool.success}
                      targetAgentKey={targetAgentKey}
                    />
                    {!hideAgentPrefix && tool.agent_title ? (
                      <span className='shrink-0 text-[10.5px] font-semibold text-[var(--text-secondary)]'>
                        [{tool.agent_title}]
                      </span>
                    ) : null}
                    <span className='truncate font-medium text-[var(--text-primary)]'>
                      {primaryTitle}
                    </span>
                  </span>

                  <span className='flex max-w-full sm:max-w-[56%] shrink-0 items-center gap-1.5'>
                    {attachedGuards.map((dec, gIdx) => {
                      const pct = Math.round(dec.confidence <= 1 ? dec.confidence * 100 : dec.confidence);
                      const variant =
                        dec.verdict === 'approve' ? 'success' : dec.verdict === 'reject' ? 'danger' : 'warning';
                      const label =
                        dec.verdict === 'approve'
                          ? t('agentGuard.approve', pct)
                          : dec.verdict === 'reject'
                            ? t('agentGuard.reject', pct)
                            : t('agentGuard.require_human', pct);
                      return (
                        <Badge
                          key={gIdx}
                          size='sm'
                          variant={variant}
                          className='gap-1 font-medium'
                          title={dec.reason || label}
                        >
                          <ShieldCheck size={10} aria-hidden='true' />
                          <span>{label}</span>
                        </Badge>
                      );
                    })}
                    <span
                      className={cn(
                        'truncate rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                        tool.success
                          ? 'bg-[var(--bg-subtle)]/80 text-[var(--text-secondary)]'
                          : 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                      )}
                      title={resSummary}
                    >
                      {resSummary}
                    </span>
                    {durationText ? (
                      <span className='shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]/85'>
                        {durationText}
                      </span>
                    ) : null}
                    {tool.success ? (
                      <CheckCircle2 size={11} className='shrink-0 text-[var(--status-success)]' aria-hidden='true' />
                    ) : (
                      <AlertTriangle size={11} className='shrink-0 text-[var(--status-danger)]' aria-hidden='true' />
                    )}
                    <ChevronRight
                      size={12}
                      className={cn(
                        'shrink-0 text-[var(--text-muted)]/75 transition-transform duration-150 group-hover:text-[var(--text-secondary)]',
                        isExpanded && 'rotate-90'
                      )}
                      aria-hidden='true'
                    />
                  </span>
                </button>

                {!isExpanded && isRelationMutation && inlineRelations.length > 0 ? (
                  <RelationPreviewList
                    items={inlineRelations}
                    isDelete={isDeleteRelation}
                    onNavigateRelation={onNavigateRelation}
                  />
                ) : null}

                {isExpanded ? (
                  <div className='ml-5 mt-1 mb-2.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/85 p-3 space-y-2.5 text-[11px]'>
                    {inlineRelations.length > 0 ? (
                      <div className='space-y-1'>
                        <div className='text-[10px] font-semibold tracking-wide text-[var(--text-muted)]'>
                          {isRelationMutation ? `关系变更 (${inlineRelations.length})` : `命中关系链路 (${inlineRelations.length})`}
                        </div>
                        <RelationPreviewList
                          items={inlineRelations}
                          isDelete={isDeleteRelation}
                          indented={false}
                          onNavigateRelation={onNavigateRelation}
                        />
                      </div>
                    ) : null}

                    {isWebSearchResult ? (
                      <WebSearchResultList
                        preview={rawResPreview}
                        argQuery={typeof rawArgsPreview?.query === 'string' ? rawArgsPreview.query : undefined}
                      />
                    ) : isWebFetchResult ? (
                      <WebFetchResultCard
                        preview={rawResPreview}
                        argUrl={typeof rawArgsPreview?.url === 'string' ? rawArgsPreview.url : undefined}
                      />
                    ) : (
                      <>
                        {hasArgsPreview && rawArgsPreview ? (
                          <div className='space-y-1'>
                            <div className='text-[10px] font-semibold tracking-wide text-[var(--text-muted)]'>
                              调用参数
                            </div>
                            <PreviewKeyValueList data={rawArgsPreview} t={t} />
                          </div>
                        ) : argSummary ? (
                          <div className='text-[var(--text-secondary)]'>{argSummary}</div>
                        ) : null}

                        <div className='space-y-1 border-t border-[var(--border-subtle)]/60 pt-2'>
                          <div className='flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-[var(--text-muted)]'>
                            <span>返回结果</span>
                            <span
                              className={cn(
                                'rounded px-1.5 py-0.5 font-medium',
                                tool.success
                                  ? 'bg-[var(--status-success-bg)] text-[var(--status-success)]'
                                  : 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                              )}
                            >
                              {tool.success ? t('agentState.succeeded') : translateErrorCode(t, tool.error_code)}
                            </span>
                          </div>
                          {hasResPreview && filteredResPreview ? (
                            <PreviewKeyValueList data={filteredResPreview} t={t} />
                          ) : (
                            <div className={tool.success ? 'text-[var(--text-secondary)]' : 'text-[var(--status-danger)]'}>
                              {resSummary}
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}

          {unattachedGuards.map((decision, idx) => {
            const confidencePct = Math.round(
              decision.confidence <= 1 ? decision.confidence * 100 : decision.confidence
            );
            const verdictVariant =
              decision.verdict === 'approve'
                ? 'success'
                : decision.verdict === 'reject'
                  ? 'danger'
                  : 'warning';
            const guardLabel = formatGuardDecision
              ? formatGuardDecision(decision.verdict, confidencePct)
              : decision.verdict === 'approve'
                ? t('agentGuard.approve', confidencePct)
                : decision.verdict === 'reject'
                  ? t('agentGuard.reject', confidencePct)
                  : t('agentGuard.require_human', confidencePct);

            return (
              <div
                key={`${decision.node_id}-${idx}`}
                className='flex flex-col gap-1 pl-2.5 py-1 text-[11px] text-[var(--text-secondary)]'
              >
                <div className='flex flex-wrap items-center gap-1.5'>
                  <Badge size='sm' variant={verdictVariant} className='gap-1 font-semibold'>
                    <ShieldCheck size={10} aria-hidden='true' />
                    <span>{guardLabel}</span>
                  </Badge>
                  <span className='font-medium text-[var(--text-primary)]'>
                    {resolveToolLabel(decision.tool_key)}
                  </span>
                </div>
                {decision.reason ? (
                  <p className='text-[10.5px] leading-relaxed text-[var(--text-muted)]'>
                    {decision.reason}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
