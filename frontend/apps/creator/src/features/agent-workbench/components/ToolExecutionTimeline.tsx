import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  ChevronsUpDown,
  ShieldCheck,
} from 'lucide-react';
import type { ToolCompletedPayload, ToolGuardDecidedPayload } from '@inklore/contracts';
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

const ARG_FIELD_LABELS: Record<string, string> = {
  action: '操作类型',
  title: '标题',
  volume_title: '分卷名',
  name: '名称',
  query: '检索词',
  keyword: '关键词',
  novel_id: '作品 ID',
  chapter_id: '章节 ID',
  volume_id: '分卷 ID',
  node_id: '节点 ID',
  parent_id: '父节点 ID',
  doc_id: '文档 ID',
  entity_id: '实体 ID',
  relation_id: '关系 ID',
  subject_id: '主体 ID',
  subject_name: '主体实体',
  object_id: '客体 ID',
  object_name: '客体实体',
  predicate: '关系谓词',
  relation_type: '关系类型',
  weight: '羁绊强度',
  relations: '批量关系',
  agent_key: '目标子智能体',
  task_prompt: '委派任务',
  context_summary: '交接上下文',
  role_filter: '角色筛选',
  role_type: '角色定位',
  category: '分类',
  genre: '题材',
  scope: '范围',
  level: '层级',
  status: '状态',
  summary: '摘要',
  synopsis: '简介',
  description: '说明',
  content: '内容预览',
  outline_summary: '章纲摘要',
  chapter_summary: '章节摘要',
  prompt: '提示词',
  url: '目标地址',
  tags: '标签',
  limit: '条数上限',
  target_words: '目标字数',
  clue_id: '伏笔 ID',
  clue_status: '伏笔状态',
  planned_reveal_node_id: '计划回收节点',
  planted_node_id: '埋设节点',
  to_status: '目标状态',
  reason: '原因',
  story_time: '故事时间锚点',
  change_summary: '变更说明',
  expected_revision: '期望版本',
  position: '排序位置',
  pinned: '置顶状态',
  min_words: '最低字数',
  max_words: '字数上限',
  current_words: '当前字数',
  word_count: '字数统计',
  revision: '版本号',
  mode: '读取模式',
};

const ERROR_CODE_LABELS: Record<string, string> = {
  'agent.tool_arguments_invalid': '参数校验未通过',
  'agent.execution_outcome_unknown': '执行状态未知',
  'agent.tool_failed': '工具执行失败',
  'agent.timeout': '执行超时',
  'agent.cancelled': '任务已取消',
  'agent.budget_exceeded': '超出预算上限',
  'llm.wallet_insufficient': '余额不足',
  'llm.budget_exceeded': '配额预算不足',
  'outline.validation_failed': '大纲参数校验未通过',
  'outline.invalid_state': '大纲状态流转无效',
  'outline.version_conflict': '大纲版本冲突',
  'outline.not_found': '未找到大纲或伏笔',
  'content.validation_failed': '内容参数校验未通过',
  'content.version_conflict': '章节版本冲突',
  'worldview.validation_failed': '世界观参数校验未通过',
  'worldview.version_conflict': '世界观版本冲突',
};

const RESULT_FIELD_LABELS: Record<string, string> = {
  ok: '执行状态',
  action: '操作',
  novel_id: '作品 ID',
  chapter_id: '章节 ID',
  doc_id: '文档 ID',
  sub_node_id: '子节点 ID',
  bound_to_run: '绑定当前会话',
  count: '数量',
  revision: '版本号',
  world_revision: '世界观版本',
  agent_key: '子智能体键名',
  agent_title: '子智能体名称',
  model_used: '使用模型',
  reasoning_effort: '思考强度',
  scope: '范围',
  title: '标题',
  message: '说明',
  summary: '返回摘要',
  error: '错误信息',
  error_code: '错误码',
  novel: '作品信息',
  chapter: '章节信息',
  volume: '分卷信息',
  volumes: '分卷列表',
  chapters: '章节列表',
  subagents: '可用子智能体',
  entities: '实体列表',
  relations: '关系列表',
  relation: '关系链路',
  unlinked_entities: '未连线实体',
  saved_count: '保存条数',
  relations_count: '关系总数',
  deleted: '已删除',
  operation: '执行动作',
  facts: '事实条目',
  nodes: '大纲节点',
  clues: '伏笔列表',
  beats: '节拍列表',
  scenes: '场景列表',
  hits: '检索命中',
  docs: '知识库文档',
  doc: '文档详情',
  text: '文本输出',
};

const ACTION_VALUE_LABELS: Record<string, string> = {
  get: '读取',
  read: '读取',
  list: '列表',
  query: '检索',
  search: '搜索',
  create: '创建',
  update: '更新',
  update_meta: '更新元信息',
  upsert_volume: '保存分卷',
  write_draft: '写入草稿',
  upsert_node: '保存大纲节点',
  upsert_beat: '保存节拍',
  upsert_scene: '保存场景',
  upsert_clue: '保存伏笔',
  upsert_character: '保存角色',
  upsert_lore: '保存设定',
  upsert_relation: '维护关系',
  batch_upsert_relations: '批量维护关系',
  delete_relation: '删除关系',
  check_facts: '校验事实',
  save_note: '保存笔记',
  created: '新建',
  updated: '更新',
};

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
      return { kind: 'web', color: 'var(--status-info)' };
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

function formatScalarValue(key: string, val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'boolean') return val ? '是' : '否';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') {
    if (key === 'action') {
      return ACTION_VALUE_LABELS[val] ?? val;
    }
    if (key === 'error_code') {
      return ERROR_CODE_LABELS[val] ?? val;
    }
    return val;
  }
  return JSON.stringify(val);
}

function renderArrayPreview(arr: unknown[]): React.ReactNode {
  if (arr.length === 0) {
    return <span className='text-[var(--text-muted)]'>空（0 项）</span>;
  }
  return (
    <div className='flex flex-wrap gap-1'>
      {arr.map((item, idx) => {
        if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
          return (
            <span
              key={idx}
              className='inline-flex items-center rounded-md bg-[var(--bg-subtle)]/75 px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]'
            >
              {String(item)}
            </span>
          );
        }
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const primary =
            (typeof obj.title === 'string' && obj.title) ||
            (typeof obj.name === 'string' && obj.name) ||
            (typeof obj.agent_key === 'string' && obj.agent_key) ||
            (typeof obj.id === 'string' && obj.id.slice(0, 8)) ||
            `#${idx + 1}`;
          const secondary =
            (typeof obj.agent_key === 'string' && obj.title ? obj.agent_key : '') ||
            (typeof obj.category === 'string' ? obj.category : '') ||
            (typeof obj.status === 'string' ? obj.status : '');
          return (
            <span
              key={idx}
              className='inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)]/75 px-1.5 py-0.5 text-[10.5px] text-[var(--text-primary)]'
            >
              <span>{primary}</span>
              {secondary ? <span className='text-[var(--text-muted)]'>({secondary})</span> : null}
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
  labels,
}: {
  data: Record<string, unknown>;
  labels: Record<string, string>;
}) {
  const entries = Object.entries(data).filter(([, val]) => val !== undefined && val !== null && val !== '');
  if (entries.length === 0) {
    return <span className='text-[11px] text-[var(--text-muted)]'>无结构化字段</span>;
  }

  return (
    <dl className='grid grid-cols-[minmax(68px,auto)_1fr] gap-x-3 gap-y-1 text-[11px] leading-relaxed'>
      {entries.map(([key, val]) => {
        const label = labels[key] ?? key;
        return (
          <React.Fragment key={key}>
            <dt className='truncate font-medium text-[var(--text-muted)]'>{label}</dt>
            <dd className='min-w-0 break-words text-[var(--text-secondary)]'>
              {Array.isArray(val) ? (
                renderArrayPreview(val)
              ) : val && typeof val === 'object' ? (
                <div className='space-y-0.5 pl-2 border-l border-[var(--border-subtle)]'>
                  {Object.entries(val as Record<string, unknown>)
                    .filter(([, subVal]) => subVal !== undefined && subVal !== null && subVal !== '')
                    .map(([subKey, subVal]) => (
                      <div key={subKey} className='flex flex-wrap items-baseline gap-1.5'>
                        <span className='text-[10.5px] text-[var(--text-muted)]'>
                          {labels[subKey] ?? ARG_FIELD_LABELS[subKey] ?? subKey}:
                        </span>
                        <span className='break-words text-[var(--text-primary)]'>
                          {Array.isArray(subVal) ? renderArrayPreview(subVal) : formatScalarValue(subKey, subVal)}
                        </span>
                      </div>
                    ))}
                </div>
              ) : (
                <span className='whitespace-pre-wrap font-normal text-[var(--text-primary)]'>
                  {formatScalarValue(key, val)}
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
  const [groupOpen, setGroupOpen] = useState(!defaultCollapsed);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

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
    if (failCount > 0) {
      return `执行步骤 · 共 ${completedTools.length} 步（${failCount} 步异常）`;
    }
    return `执行步骤 · 共 ${completedTools.length} 步`;
  }, [activeTools.length, compactHeaderLabel, completedTools.length, failCount]);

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
            className='inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]/55 hover:text-[var(--text-primary)] cursor-pointer'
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
              className='inline-flex shrink-0 items-center gap-1 px-1 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer'
            >
              <ChevronsUpDown size={11} aria-hidden='true' />
              <span>{allCompletedExpanded ? '全部收起' : '全部展开'}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {hideHeader || groupOpen ? (
        <div className={cn('space-y-0.5', !hideHeader && 'ml-2 border-l border-[var(--border-subtle)]/65 pl-3')}>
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
                    'flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-xs transition-colors',
                    hasArgsPreview ? 'hover:bg-[var(--bg-subtle)]/35 cursor-pointer' : 'cursor-default'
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
                      调用参数
                    </div>
                    <PreviewKeyValueList data={tool.argumentsPreview} labels={ARG_FIELD_LABELS} />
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
              (tool.error_code ? `失败：${ERROR_CODE_LABELS[tool.error_code] ?? tool.error_code}` : tool.success ? '已完成' : '执行失败');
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

            return (
              <div key={rowKey} className='group'>
                <button
                  type='button'
                  onClick={() => toggleItem(rowKey)}
                  aria-expanded={isExpanded}
                  title={argSummary ? `${toolLabel} · ${argSummary}` : toolLabel}
                  className='flex w-full flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-0.5 rounded px-1 py-1 text-left text-xs transition-colors hover:bg-[var(--bg-subtle)]/35 cursor-pointer'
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

                  <span className='flex max-w-full sm:max-w-[46%] shrink-0 items-center gap-1.5'>
                    <span
                      className={cn(
                        'truncate text-[11px]',
                        tool.success ? 'text-[var(--text-muted)]' : 'font-medium text-[var(--status-danger)]'
                      )}
                      title={resSummary}
                    >
                      {resSummary}
                    </span>
                    {durationText ? (
                      <span className='shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]/80'>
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
                  <div className='ml-5 mt-1 mb-2 border-l border-[var(--border-subtle)]/80 pl-3 py-0.5 space-y-2.5 text-[11px]'>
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

                    <div className='space-y-1'>
                      <div className='text-[10px] font-semibold tracking-wide text-[var(--text-muted)]'>
                        调用参数
                      </div>
                      {hasArgsPreview && rawArgsPreview ? (
                        <PreviewKeyValueList data={rawArgsPreview} labels={ARG_FIELD_LABELS} />
                      ) : argSummary ? (
                        <div className='text-[var(--text-secondary)]'>{argSummary}</div>
                      ) : (
                        <div className='text-[var(--text-muted)]'>无额外入参</div>
                      )}
                    </div>

                    <div className='space-y-1'>
                      <div className='flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-[var(--text-muted)]'>
                        <span>执行返回</span>
                        <span
                          className={cn(
                            'rounded px-1 py-0.2 font-medium',
                            tool.success
                              ? 'bg-[var(--status-success-bg)] text-[var(--status-success)]'
                              : 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                          )}
                        >
                          {tool.success ? '成功' : '失败'}
                        </span>
                        {tool.error_code ? (
                          <span
                            title={tool.error_code}
                            className='rounded px-1 py-0.2 text-[10px] font-medium text-[var(--status-danger)]'
                          >
                            {ERROR_CODE_LABELS[tool.error_code] ?? '执行异常'}
                          </span>
                        ) : null}
                      </div>
                      {hasResPreview && filteredResPreview ? (
                        <PreviewKeyValueList data={filteredResPreview} labels={RESULT_FIELD_LABELS} />
                      ) : (
                        <div className={tool.success ? 'text-[var(--text-secondary)]' : 'text-[var(--status-danger)]'}>
                          {resSummary}
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}

          {guardDecisions.map((decision, idx) => {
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
                ? `AI 代审放行 (${confidencePct}%)`
                : decision.verdict === 'reject'
                  ? `AI 拦截 (${confidencePct}%)`
                  : `转作者确认 (${confidencePct}%)`;

            return (
              <div
                key={`${decision.node_id}-${decision.tool_key}-${idx}`}
                className='flex flex-col gap-1 rounded-lg border-l-2 border-[var(--border-decorative)] pl-2.5 py-1 text-[11px] text-[var(--text-secondary)]'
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
