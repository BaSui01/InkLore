import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useTranslation } from '@inklore/i18n';
import type {
  AgentAnsweredQuestion,
  ArtifactView,
  CatalogDefinition,
  CatalogWorkflow,
  CatalogTaskPolicy,
  ToolCompletedPayload,
  ToolGuardDecidedPayload,
  UsageUpdatedPayload,
  WorkspaceChangedPayload,
} from '@inklore/contracts';
import type { RunTimelineItem } from '@inklore/transport';
import { AgentAvatarIcon, ModelBrandIcon, cn } from '@inklore/ui';
import { formatCnyFromMicros } from '../../../api/llm';
import type { ModelCapabilitySpec } from '../types';
import { computeRunTelemetryStats, formatDurationLabel } from './RunTelemetryStrip';
import { formatTokenCount } from '../utils/modelSpecs';

export const SUBAGENT_DEF_LABELS: Record<string, string> = {
  chief_orchestrator: '总控编排官',
  chapter_writer: '长篇正文主笔',
  worldview_archivist: '世界观与考据档案员',
  outline_architect: '大纲与结构策划',
  style_editor: '文风润色师',
  compliance_auditor: '质检与合规审校官',
  novel_architect: '小说架构引导官',
  art_director: '视觉与美术导演',
};

export const NODE_KEY_LABELS: Record<string, string> = {
  architect_lead: '小说架构总控',
  outline_design: '大纲结构策划',
  worldview_build: '世界观档案构建',
  consistency_check: '一致性与合规审校',
  structure_plan: '章节结构规划',
  draft_chapter: '正文起草',
  polish_prose: '文风润色',
  compliance_review: '合规质检',
  audit_baseline: '基线审校',
  rewrite_draft: '定向改写',
  final_polish: '终稿精修',
  root: '主控代理',
};

export const NODE_ROLE_LABELS: Record<string, string> = {
  supervisor: '主控架构师',
  structure: '结构策划',
  writer: '正文主笔',
  polisher: '文风润色',
  reviewer: '合规审校',
};

export const TOOL_KEY_LABELS: Record<string, string> = {
  novel_project: '小说与分卷管理',
  novel_chapters: '章节读写与草稿',
  novel_chapter_delete: '删除章节',
  novel_outline: '大纲与伏笔管理',
  novel_worldview: '角色卡、设定与关系图',
  novel_knowledge: '小说知识库与资料',
  novel_generate_image: 'AI 封面与插画',
  web_research: '全网考据与抓取',
  web_search: '联网检索',
  ask_user: '向作者澄清',
  delegate_subagent: '委派子智能体',
  list_subagents: '查询可用子智能体',
};

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkbenchNodeItem {
  id: string;
  node_key?: string;
  role: string;
  parent_node_id?: string | null;
  definition_key?: string;
  model_id?: string | null;
  model_used?: string | null;
  reasoning_effort?: string;
  service_tier?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_micros?: number;
  rsi_rounds?: number;
  rsi_scores?: unknown[];
  status: string;
  phase?: string;
}

export function resolveNodeTitle(
  node: WorkbenchNodeItem,
  definitions: CatalogDefinition[],
  fallbackDef: CatalogDefinition | undefined,
  index: number
): string {
  if (node.definition_key) {
    const matched = definitions.find((d) => d.definition_key === node.definition_key);
    if (matched?.title) return matched.title;
  }
  if (node.node_key && NODE_KEY_LABELS[node.node_key]) {
    return NODE_KEY_LABELS[node.node_key];
  }
  if (node.role && NODE_ROLE_LABELS[node.role]) {
    return NODE_ROLE_LABELS[node.role];
  }
  if (fallbackDef?.title) return fallbackDef.title;
  return `代理节点 #${index + 1}`;
}

export function resolveNodePhaseText(status: string, phase?: string): string {
  if (status === 'running') {
    if (phase === 'think') return '深度思考中';
    if (phase === 'act') return '调用工具中';
    if (phase === 'observe') return '汇总结果中';
    return '执行中';
  }
  if (status === 'queued') return '排队调度中';
  if (status === 'pending' || status === 'ready') return '等待执行';
  if (status === 'retry_wait') return '等待重试中';
  if (status === 'cancelling') return '正在取消';
  if (status === 'succeeded' || status === 'completed') return '已完成';
  if (status === 'waiting_approval') return '待确认';
  if (status === 'waiting_clarification') return '待补充';
  if (status === 'failed') return '失败';
  if (status === 'cancelled') return '已取消';
  if (status === 'skipped') return '已跳过';
  return status;
}

export function resolveToolLabel(toolKey?: string | null, toolTitle?: string | null): string {
  const key = toolKey?.trim() ?? '';
  if (key && TOOL_KEY_LABELS[key]) return TOOL_KEY_LABELS[key];
  const title = toolTitle?.trim() ?? '';
  if (title && !UUID_PATTERN.test(title)) return title;
  if (key && !UUID_PATTERN.test(key)) return key;
  return '内置工具';
}

export function renderNodeRoleIcon(
  node: Pick<WorkbenchNodeItem, 'definition_key' | 'node_key' | 'role'> & { task_kinds?: string[] },
  size = 18
) {
  return (
    <AgentAvatarIcon
      definitionKey={node.definition_key}
      taskKinds={node.task_kinds}
      role={node.role}
      nodeKey={node.node_key}
      size={size}
    />
  );
}

export interface ArchivedTurn {
  id: string;
  prompt: string;
  status: string;
  errorCode?: string;
  workflowTitle: string;
  nodes: WorkbenchNodeItem[];
  reasoningSummary: string;
  timeline?: RunTimelineItem[];
  guardDecisions?: ToolGuardDecidedPayload[];
  answeredQuestions?: AgentAnsweredQuestion[];
  completedTools: ToolCompletedPayload[];
  textBuffer: string;
  artifacts: ArtifactView[];
  usage?: UsageUpdatedPayload | null;
  usageRounds?: UsageUpdatedPayload[];
  llmRounds?: number;
  latestInputTokens?: number;
  firstEventOccurredAt?: number | null;
  firstTextOccurredAt?: number | null;
  lastEventOccurredAt?: number | null;
  terminalDurationMs?: number | null;
  contextWindow?: number;
  modelSpec?: ModelCapabilitySpec | null;
  chapterId?: string;
  preRunChapterRevision?: number | null;
  sourceSnapshot?: string;
  workspaceChanges?: WorkspaceChangedPayload[];
  createdAt?: string | null;
}

export interface ReplyFooterBarProps {
  modelSpec?: ModelCapabilitySpec | null;
  modelFallbackLabel?: string;
  usage?: UsageUpdatedPayload | null;
  llmRounds?: number;
  fallbackNodes?: WorkbenchNodeItem[];
  firstEventOccurredAt?: number | null;
  firstTextOccurredAt?: number | null;
  lastEventOccurredAt?: number | null;
  terminalDurationMs?: number | null;
  runCreatedAt?: string | null;
}

export function ReplyFooterBar({
  modelSpec,
  modelFallbackLabel,
  usage,
  llmRounds,
  fallbackNodes,
  firstEventOccurredAt,
  firstTextOccurredAt,
  lastEventOccurredAt,
  terminalDurationMs,
  runCreatedAt,
}: ReplyFooterBarProps) {
  const { t } = useTranslation();
  const stats = computeRunTelemetryStats({
    usage,
    llmRounds,
    fallbackNodes,
    isRunning: false,
    firstEventOccurredAt,
    firstTextOccurredAt,
    lastEventOccurredAt,
    terminalDurationMs,
    runCreatedAt,
  });

  const displayLabel = modelSpec?.label || modelFallbackLabel;
  const hasTelemetry =
    Boolean(displayLabel) ||
    stats.inputTokens > 0 ||
    stats.outputTokens > 0 ||
    stats.elapsedSec > 0 ||
    stats.costMicros > 0;

  if (!hasTelemetry) return null;

  return (
    <div className='flex flex-wrap items-center justify-start gap-x-2.5 gap-y-1 border-t border-[var(--border-subtle)]/45 pt-2 text-[10.5px] text-[var(--text-muted)] tabular-nums'>
      {displayLabel ? (
        <span className='inline-flex items-center gap-1 font-medium text-[var(--text-secondary)]'>
          <ModelBrandIcon
            name={modelSpec?.upstreamName || displayLabel}
            provider={modelSpec?.provider}
            size={11}
          />
          <span className='max-w-[160px] truncate'>{displayLabel}</span>
        </span>
      ) : null}
      {stats.inputTokens > 0 || stats.outputTokens > 0 ? (
        <span title={t('agentWorkbench.telemetry.inputOutput', stats.inputTokens, stats.outputTokens)}>
          ↑{formatTokenCount(stats.inputTokens)} ↓{formatTokenCount(stats.outputTokens)}
        </span>
      ) : null}
      {stats.genSpeed !== null ? (
        <span title={t('agentWorkbench.telemetry.avgSpeed')}>{stats.genSpeed.toFixed(1)} tok/s</span>
      ) : null}
      {stats.ttftMs !== null ? (
        <span title={t('agentWorkbench.telemetry.ttftTitle')}>
          {t('agentWorkbench.telemetry.ttftLabel')}{' '}
          {stats.ttftMs >= 1000 ? `${(stats.ttftMs / 1000).toFixed(2)}s` : `${Math.round(stats.ttftMs)}ms`}
        </span>
      ) : null}
      {stats.elapsedSec > 0 ? (
        <span title={t('agentWorkbench.telemetry.totalTime')}>{formatDurationLabel(stats.elapsedSec)}</span>
      ) : null}
      {stats.costMicros > 0 ? (
        <span title={t('agentWorkbench.telemetry.costTitle')}>{formatCnyFromMicros(stats.costMicros)}</span>
      ) : null}
    </div>
  );
}

export interface UserPromptBubbleProps {
  prompt: string;
  disabled: boolean;
  rollingBack: boolean;
  isConfirming: boolean;
  hasChapterChanges: boolean;
  chapterNotice: string;
  onToggleConfirm: () => void;
  onCancelConfirm: () => void;
  onRollback: (restoreChapter: boolean) => void;
}

export function UserPromptBubble({
  prompt,
  disabled,
  rollingBack,
  isConfirming,
  hasChapterChanges,
  chapterNotice,
  onToggleConfirm,
  onCancelConfirm,
  onRollback,
}: UserPromptBubbleProps) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const showRollbackIcon = hovered || isConfirming;

  return (
    <div
      className='flex flex-col items-end gap-1'
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHovered(false);
        }
      }}
    >
      <div className='relative flex max-w-full flex-col items-end'>
        <div className='max-w-[88%] rounded-2xl rounded-br-sm bg-[var(--action-primary)] px-3.5 py-2 text-xs leading-relaxed text-[var(--action-on-primary)]'>
          {prompt}
        </div>
        {showRollbackIcon ? (
          <div className='absolute top-full right-0.5 z-10 pt-0.5'>
            <button
              type='button'
              title={t('agentWorkbench.promptRollback')}
              aria-label={t('agentWorkbench.promptRollback')}
              disabled={disabled || rollingBack}
              onClick={onToggleConfirm}
              className={cn(
                'inline-flex h-5 w-5 items-center justify-center rounded-md bg-[var(--bg-canvas)]/90 text-[var(--text-muted)] backdrop-blur-sm transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer',
                isConfirming && 'bg-[var(--action-primary)]/12 text-[var(--action-primary)]'
              )}
            >
              <RotateCcw size={12} aria-hidden='true' />
            </button>
          </div>
        ) : null}
      </div>
      {isConfirming ? (
        <div
          role='alert'
          className='mt-6 flex max-w-[92%] flex-wrap items-center justify-end gap-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-secondary)] shadow-sm'
        >
          <span>
            {hasChapterChanges
              ? chapterNotice
              : t('agentWorkbench.rollbackConfirmHint')}
          </span>
          <div className='flex items-center gap-1.5'>
            <button
              type='button'
              disabled={rollingBack}
              onClick={onCancelConfirm}
              className='rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer'
            >
              {t('common.cancel')}
            </button>
            <button
              type='button'
              disabled={rollingBack}
              onClick={() => onRollback(false)}
              className='rounded-md border border-[var(--action-primary)]/40 bg-[var(--action-primary)]/10 px-2 py-1 text-[10.5px] font-semibold text-[var(--action-primary)] hover:bg-[var(--action-primary)]/18 cursor-pointer disabled:opacity-50'
            >
              {hasChapterChanges
                ? t('agentWorkbench.rollbackOnlyChat')
                : t('agentWorkbench.rollbackConfirm')}
            </button>
            {hasChapterChanges ? (
              <button
                type='button'
                disabled={rollingBack}
                onClick={() => onRollback(true)}
                className='rounded-md bg-[var(--action-primary)] px-2 py-1 text-[10.5px] font-semibold text-[var(--action-on-primary)] hover:opacity-90 cursor-pointer disabled:opacity-50'
              >
                {rollingBack
                  ? t('agentWorkbench.rollbackBusy')
                  : t('agentWorkbench.rollbackWithChapter')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function describeRunFailure(
  code: string | undefined,
  t: (key: string, ...args: string[]) => string
): { badge: string; title: string; hint: string } {
  switch (code) {
    case 'llm.budget_exceeded':
      return {
        badge: t('agentWorkbench.failure.budgetExceeded.badge'),
        title: t('agentWorkbench.failure.budgetExceeded.title'),
        hint: t('agentWorkbench.failure.budgetExceeded.hint'),
      };
    case 'llm.wallet_insufficient':
      return {
        badge: t('agentWorkbench.failure.walletInsufficient.badge'),
        title: t('agentWorkbench.failure.walletInsufficient.title'),
        hint: t('agentWorkbench.failure.walletInsufficient.hint'),
      };
    case 'llm.provider_not_configured':
    case 'llm_provider_not_configured':
      return {
        badge: t('agentWorkbench.failure.providerNotConfigured.badge'),
        title: t('agentWorkbench.failure.providerNotConfigured.title'),
        hint: t('agentWorkbench.failure.providerNotConfigured.hint'),
      };
    case 'llm.capacity_exceeded':
      return {
        badge: t('agentWorkbench.failure.capacityExceeded.badge'),
        title: t('agentWorkbench.failure.capacityExceeded.title'),
        hint: t('agentWorkbench.failure.capacityExceeded.hint'),
      };
    case 'llm.capacity_unavailable':
      return {
        badge: t('agentWorkbench.failure.capacityUnavailable.badge'),
        title: t('agentWorkbench.failure.capacityUnavailable.title'),
        hint: t('agentWorkbench.failure.capacityUnavailable.hint'),
      };
    case 'llm.upstream_timeout':
      return {
        badge: t('agentWorkbench.failure.upstreamTimeout.badge'),
        title: t('agentWorkbench.failure.upstreamTimeout.title'),
        hint: t('agentWorkbench.failure.upstreamTimeout.hint'),
      };
    case 'llm.upstream_protocol_error':
      return {
        badge: t('agentWorkbench.failure.upstreamProtocolError.badge'),
        title: t('agentWorkbench.failure.upstreamProtocolError.title'),
        hint: t('agentWorkbench.failure.upstreamProtocolError.hint'),
      };
    case 'agent.budget_exceeded':
      return {
        badge: t('agentWorkbench.failure.agentBudgetExceeded.badge'),
        title: t('agentWorkbench.failure.agentBudgetExceeded.title'),
        hint: t('agentWorkbench.failure.agentBudgetExceeded.hint'),
      };
    case 'llm_call_failed':
    case 'llm.upstream_outcome_unknown':
      return {
        badge: t('agentWorkbench.failure.upstreamDisconnected.badge'),
        title: t('agentWorkbench.failure.upstreamDisconnected.title'),
        hint: t('agentWorkbench.failure.upstreamDisconnected.hint'),
      };
    case 'agent.execution_outcome_unknown':
      return {
        badge: t('agentWorkbench.failure.executionOutcomeUnknown.badge'),
        title: t('agentWorkbench.failure.executionOutcomeUnknown.title'),
        hint: t('agentWorkbench.failure.executionOutcomeUnknown.hint'),
      };
    case 'agent.loop_detected':
      return {
        badge: t('agentWorkbench.failure.loopDetected.badge'),
        title: t('agentWorkbench.failure.loopDetected.title'),
        hint: t('agentWorkbench.failure.loopDetected.hint'),
      };
    case 'agent.max_iterations_exceeded':
      return {
        badge: t('agentWorkbench.failure.maxIterationsExceeded.badge'),
        title: t('agentWorkbench.failure.maxIterationsExceeded.title'),
        hint: t('agentWorkbench.failure.maxIterationsExceeded.hint'),
      };
    case 'agent.timeout':
      return {
        badge: t('agentWorkbench.failure.timeout.badge'),
        title: t('agentWorkbench.failure.timeout.title'),
        hint: t('agentWorkbench.failure.timeout.hint'),
      };
    case 'agent.invalid_configuration':
      return {
        badge: t('agentWorkbench.failure.invalidConfiguration.badge'),
        title: t('agentWorkbench.failure.invalidConfiguration.title'),
        hint: t('agentWorkbench.failure.invalidConfiguration.hint'),
      };
    default:
      return {
        badge: t('agentWorkbench.failure.generic.badge'),
        title: t('agentWorkbench.failure.generic.title'),
        hint: t('agentWorkbench.failure.generic.hint'),
      };
  }
}

export const NOVEL_TASK_KINDS = ['outline_suggest', 'worldview_suggest', 'inspiration_analyze'] as const;
export const CHAPTER_TASK_KINDS = ['chapter_draft', 'chapter_rewrite', 'compliance_audit', 'compliance_rewrite'] as const;
export const ALL_WORKBENCH_TASK_KINDS = [...CHAPTER_TASK_KINDS, ...NOVEL_TASK_KINDS] as const;

export function taskKindLabel(
  kind: string,
  t?: (key: string, ...args: Array<string | number>) => string
): string {
  if (t) {
    const i18nKey = `agentWorkbench.taskKind.${kind}`;
    const resolved = t(i18nKey);
    if (resolved && resolved !== i18nKey) return resolved;
  }
  switch (kind) {
    case 'chapter_draft':
      return '续写章节';
    case 'chapter_rewrite':
      return '润色改写';
    case 'outline_suggest':
      return '大纲策划';
    case 'worldview_suggest':
      return '世界观推演';
    case 'inspiration_analyze':
      return '灵感拆解';
    case 'compliance_audit':
      return '合规质检';
    case 'compliance_rewrite':
      return '合规改写';
    default:
      return kind.replace(/_/g, ' ');
  }
}

export type CatalogState = {
  definitions: CatalogDefinition[];
  workflows: CatalogWorkflow[];
  policies: CatalogTaskPolicy[];
};

export const emptyCatalog: CatalogState = { definitions: [], workflows: [], policies: [] };

export const DEFAULT_WORKBENCH_WIDTH = 520;
export const MIN_WORKBENCH_WIDTH = 380;
export const MAX_WORKBENCH_WIDTH = 2400;
export const DISMISS_DISTANCE_PX = 110;
export const DISMISS_VELOCITY_PX_PER_MS = 0.45;
export const DRAG_START_THRESHOLD_PX = 4;
export const MAX_WORKBENCH_IMAGES = 4;
export const MAX_WORKBENCH_IMAGE_BYTES = 10 * 1024 * 1024;

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read image file'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

export function clampWidth(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export const hashText = async (value: string) => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value.replace(/\r\n?/g, '\n'))
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

export interface SheetDragSession {
  pointerId: number;
  startY: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  fromHandle: boolean;
  active: boolean;
}
