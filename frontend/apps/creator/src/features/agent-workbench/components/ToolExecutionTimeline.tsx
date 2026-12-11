import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookMarked,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronRight,
  Compass,
  FileText,
  GitBranch,
  Globe,
  HelpCircle,
  Image,
  Search,
  ShieldCheck,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react';
import type { ToolCompletedPayload, ToolGuardDecidedPayload } from '@inklore/contracts';
import { Badge, cn } from '@inklore/ui';
import { AgentMotionIcon } from './AgentMotionIcons';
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

function renderToolIcon(toolKey?: string | null) {
  const cls = 'shrink-0 text-[var(--text-muted)]';
  switch (toolKey) {
    case 'novel_project':
      return <BookOpen size={13} className={cls} aria-hidden='true' />;
    case 'novel_chapters':
      return <FileText size={13} className={cls} aria-hidden='true' />;
    case 'novel_chapter_delete':
      return <Trash2 size={13} className={cls} aria-hidden='true' />;
    case 'novel_outline':
      return <GitBranch size={13} className={cls} aria-hidden='true' />;
    case 'novel_worldview':
      return <Globe size={13} className={cls} aria-hidden='true' />;
    case 'novel_knowledge':
      return <BookMarked size={13} className={cls} aria-hidden='true' />;
    case 'novel_generate_image':
      return <Image size={13} className={cls} aria-hidden='true' />;
    case 'list_subagents':
      return <Users size={13} className={cls} aria-hidden='true' />;
    case 'delegate_subagent':
      return <Bot size={13} className={cls} aria-hidden='true' />;
    case 'ask_user':
      return <HelpCircle size={13} className={cls} aria-hidden='true' />;
    case 'web_research':
      return <Search size={13} className={cls} aria-hidden='true' />;
    default:
      return <Wrench size={13} className={cls} aria-hidden='true' />;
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

function RelationPreviewList({
  items,
  isDelete,
  onNavigateRelation,
}: {
  items: InlineRelationPreviewItem[];
  isDelete?: boolean;
  onNavigateRelation?: (relationId?: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className='ml-5 mb-1 flex flex-wrap items-center gap-1.5'>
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
              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition-colors',
              isDelete
                ? 'border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)]/50 text-[var(--status-danger)] line-through opacity-85'
                : 'border-[var(--border-subtle)] bg-[var(--bg-paper)]/85 text-[var(--text-primary)]',
              clickable && 'hover:border-[var(--action-primary)]/60 hover:bg-[var(--action-primary)]/8 cursor-pointer'
            )}
          >
            <span className='font-semibold max-w-[78px] truncate'>{rel.subject_name}</span>
            <ArrowRight size={10} className='shrink-0 text-[var(--text-muted)]' aria-hidden='true' />
            <span className='rounded bg-[var(--action-primary)]/10 px-1 py-0 text-[10px] font-medium text-[var(--action-primary)] max-w-[96px] truncate'>
              {rel.predicate}
            </span>
            <ArrowRight size={10} className='shrink-0 text-[var(--text-muted)]' aria-hidden='true' />
            <span className='font-semibold max-w-[78px] truncate'>{rel.object_name}</span>
            {rel.weight !== undefined ? (
              <span className='font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums'>
                {rel.weight}
              </span>
            ) : null}
            {clickable ? (
              <Compass size={10} className='shrink-0 text-[var(--action-primary)] opacity-75' aria-hidden='true' />
            ) : null}
          </button>
        );
      })}
    </div>
  );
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
}) => {
  const [groupOpen, setGroupOpen] = useState(!defaultCollapsed);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const totalCount = activeTools.length + completedTools.length;
  const hasGuards = guardDecisions.length > 0;

  const statusText = useMemo(() => {
    if (compactHeaderLabel) return compactHeaderLabel;
    if (activeTools.length > 0) {
      return `执行步骤 · 进行中 ${activeTools.length} · 已完成 ${completedTools.length}`;
    }
    const failCount = completedTools.filter((item) => !item.success).length;
    if (failCount > 0) {
      return `执行步骤 · 共 ${completedTools.length} 步（${failCount} 步异常）`;
    }
    return `执行步骤 · 共 ${completedTools.length} 步`;
  }, [activeTools.length, compactHeaderLabel, completedTools]);

  if (totalCount === 0 && !hasGuards) return null;

  const toggleItem = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className='space-y-1 bg-transparent'>
      {totalCount > 0 ? (
        <button
          type='button'
          onClick={() => setGroupOpen((v) => !v)}
          className='inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)]/50 hover:text-[var(--text-secondary)]'
        >
          <ChevronRight
            size={12}
            className={cn('transition-transform duration-150', groupOpen && 'rotate-90')}
            aria-hidden='true'
          />
          <span className='tabular-nums'>{statusText}</span>
        </button>
      ) : null}

      {groupOpen ? (
        <div className='ml-1.5 space-y-0.5 border-l border-[var(--border-subtle)]/85 pl-3'>
          {activeTools.map(([id, tool]) => {
            const toolKey = tool.toolKey ?? tool.toolName;
            const toolLabel = resolveToolLabel(toolKey, tool.toolTitle);
            const argSummary = tool.argumentsSummary;
            const hasArgsPreview = Boolean(tool.argumentsPreview && Object.keys(tool.argumentsPreview).length > 0);
            const isExpanded = Boolean(expandedIds[`active-${id}`]);

            return (
              <div key={id} className='space-y-1'>
                <button
                  type='button'
                  onClick={() => hasArgsPreview && toggleItem(`active-${id}`)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors',
                    hasArgsPreview ? 'hover:bg-[var(--bg-subtle)]/55 cursor-pointer' : 'cursor-default'
                  )}
                >
                  <span className='flex min-w-0 items-center gap-2'>
                    <AgentMotionIcon kind='radar' pack={animPack} />
                    {renderToolIcon(toolKey)}
                    {tool.agentTitle ? (
                      <span className='shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]'>
                        {tool.agentTitle}
                      </span>
                    ) : null}
                    <span className='shrink-0 font-medium ink-shimmer-text'>{toolLabel}</span>
                    {argSummary ? (
                      <span className='truncate text-[11.5px] text-[var(--text-secondary)]'>
                        · {argSummary}
                      </span>
                    ) : null}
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
                <div className='mx-2 ink-sweep-track'><div className='ink-sweep-bar' /></div>
                {isExpanded && hasArgsPreview && tool.argumentsPreview ? (
                  <div className='ml-5 border-l border-[var(--border-subtle)] pl-3 py-1 space-y-1 text-[11px]'>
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
            const resSummary =
              tool.result_summary ||
              (tool.error_code ? `失败：${tool.error_code}` : tool.success ? '已完成' : '执行失败');
            const hasArgsPreview = Boolean(
              tool.arguments_preview && Object.keys(tool.arguments_preview).length > 0
            );
            const hasResPreview = Boolean(
              tool.result_preview && Object.keys(tool.result_preview).length > 0
            );
            const inlineRelations =
              toolKey === 'novel_worldview'
                ? extractInlineRelations(tool.result_preview as Record<string, unknown> | undefined)
                : [];
            const isDeleteRelation =
              tool.result_preview &&
              (tool.result_preview as Record<string, unknown>).action === 'delete_relation';

            return (
              <div key={rowKey} className='group'>
                <button
                  type='button'
                  onClick={() => toggleItem(rowKey)}
                  aria-expanded={isExpanded}
                  className='flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-[var(--bg-subtle)]/50'
                >
                  <span className='flex min-w-0 items-center gap-1.5'>
                    {tool.success ? (
                      <CheckCircle2 size={12} className='shrink-0 text-[var(--status-success)]' aria-hidden='true' />
                    ) : (
                      <AlertTriangle size={12} className='shrink-0 text-[var(--status-danger)]' aria-hidden='true' />
                    )}
                    {renderToolIcon(toolKey)}
                    {tool.agent_title ? (
                      <span className='shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]'>
                        {tool.agent_title}
                      </span>
                    ) : null}
                    <span className='shrink-0 font-medium text-[var(--text-primary)]'>{toolLabel}</span>
                    {argSummary ? (
                      <span className='truncate text-[11.5px] text-[var(--text-secondary)]'>
                        · {argSummary}
                      </span>
                    ) : null}
                  </span>

                  <span className='flex max-w-[46%] shrink-0 items-center gap-1.5'>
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
                    <ChevronRight
                      size={12}
                      className={cn(
                        'shrink-0 text-[var(--text-muted)]/70 transition-transform duration-150 group-hover:text-[var(--text-secondary)]',
                        isExpanded && 'rotate-90'
                      )}
                      aria-hidden='true'
                    />
                  </span>
                </button>

                {inlineRelations.length > 0 ? (
                  <RelationPreviewList
                    items={inlineRelations}
                    isDelete={Boolean(isDeleteRelation)}
                    onNavigateRelation={onNavigateRelation}
                  />
                ) : null}

                {isExpanded ? (
                  <div className='ml-5 mt-0.5 mb-1.5 space-y-2 border-l border-[var(--border-subtle)] pl-3 py-1 text-[11px]'>
                    <div className='space-y-1'>
                      <div className='text-[10px] font-semibold tracking-wide text-[var(--text-muted)]'>
                        调用参数
                      </div>
                      {hasArgsPreview && tool.arguments_preview ? (
                        <PreviewKeyValueList data={tool.arguments_preview} labels={ARG_FIELD_LABELS} />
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
                          <span className='font-mono text-[10px] text-[var(--status-danger)]'>
                            {tool.error_code}
                          </span>
                        ) : null}
                      </div>
                      {hasResPreview && tool.result_preview ? (
                        <PreviewKeyValueList data={tool.result_preview} labels={RESULT_FIELD_LABELS} />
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
              : `${decision.verdict} (${confidencePct}%)`;

            return (
              <div
                key={`${decision.node_id}-${decision.tool_key}-${idx}`}
                className='flex flex-wrap items-center gap-1.5 px-2 py-0.5 text-[11px] text-[var(--text-muted)]'
              >
                <Badge size='sm' variant={verdictVariant} className='gap-1 font-semibold'>
                  <ShieldCheck size={10} aria-hidden='true' />
                  <span>{guardLabel}</span>
                </Badge>
                <span className='font-medium text-[var(--text-secondary)]'>
                  {resolveToolLabel(decision.tool_key)}
                </span>
                {decision.reason ? (
                  <span className='truncate max-w-full text-[var(--text-muted)]'>
                    · {decision.reason}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
