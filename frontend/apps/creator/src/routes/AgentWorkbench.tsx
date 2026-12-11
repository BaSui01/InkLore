import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  ImagePlus,
  Maximize2,
  Minimize2,
  RotateCcw,
  Settings,
  Square,
  SquarePen,
  X,
} from 'lucide-react';
import {
  type AgentModelOverride,
  type AgentApprovalMode,
  type ArtifactView,
  type CatalogDefinition,
  type CatalogWorkflow,
  type CatalogTaskPolicy,
  type Chapter,
  type CreateRunInput,
  type LlmModel,
  type AgentRunSummary,
  type ToolCompletedPayload,
  type ToolGuardDecidedPayload,
  type UsageUpdatedPayload,
  type WorkspaceChangedPayload,
  NetworkError,
  isApiError,
  isNetworkError,
} from '@inklore/contracts';
import type { RunTimelineItem } from '@inklore/transport';
import { useWorkspaceSync } from '../context/WorkspaceSyncContext';
import { useTranslation } from '@inklore/i18n';
import {
  AgentAvatarIcon,
  Badge,
  Button,
  ErrorPresenter,
  ModelBrandIcon,
  cn,
  useImeComposition,
  useToast,
  useUnsavedGuard,
} from '@inklore/ui';
import { getApiSDK, safeErrorText } from '@inklore/transport';
import { QuestionCard, RunApprovals } from '@inklore/run-ui';
import { formatCnyFromMicros, formatUsdFromNano } from '../api/llm';
import { HomeApprovalModeDropdown } from '../components/home/HomeComposerDropdowns';
import { MarkdownPreview } from '../components/editor/MarkdownPreview';
import {
  AgentMotionIcon,
  computeRunTelemetryStats,
  formatDurationLabel,
  formatTokenCount,
  isDefinitionCompatibleWithScene,
  isOrchestratorDefinition,
  ModelCapabilityCascade,
  resolveActionFromPreviews,
  resolveAgentSpecialty,
  resolveDefaultOrchestrator,
  resolveDefaultWorkflow,
  resolveEffectiveAgentModel,
  resolveToolMotionKind,
  RunChronologicalStream,
  RunTelemetryStrip,
  THINK_LABELS,
  TIER_LABELS,
  toDecisionModelSpecs,
  toModelCapabilitySpecs,
  useAgentModelPreferences,
  WorkbenchOrchestratorDropdown,
  WorkbenchSettingsModal,
  type ModelCapabilitySpec,
  type MotionIconKind,
  type OrchestrationScene,
  type OrchestrationSelectionMode,
  type WorkbenchImageAttachment,
  type WorkbenchSettingsTab,
} from '../features/agent-workbench';
import { terminalRun, useAgentRun } from './useAgentRun';

export interface AgentWorkbenchProps {
  open: boolean;
  novelId: string;
  novelRevision: number | null;
  chapterId: string;
  chapterRevision: number | null;
  chapterText: string;
  models: LlmModel[];
  modelsLoaded?: boolean;
  modelsError?: unknown;
  selectedModelId: string;
  initialAgentRole?: 'architect' | 'writer';
  initialDefinitionId?: string;
  initialWorkflowId?: string;
  initialInstruction?: string;
  initialApprovalMode?: AgentApprovalMode;
  initialTaskKind?: string;
  autoStart?: boolean;
  initialSelection?: { text: string; startOffset: number; endOffset: number } | null;
  layoutPlacement?: 'right' | 'center' | 'full';
  isFullWidth?: boolean;
  onToggleFullWidth?: () => void;
  onConsumeLaunch?: () => void;
  onNovelBound?: (novelId: string) => void;
  onRefreshWorkspace?: () => void;
  onChapterRolledBack?: (chapter: Chapter, body: string) => void;
  onNavigateSyncedResource?: (change: WorkspaceChangedPayload) => void;
  onClose: () => void;
  onPendingChange?: (pending: boolean) => void;
  onAdopt: (
    artifact: ArtifactView,
    selection: AgentWorkbenchProps['initialSelection'],
    sourceSnapshot: string
  ) => void;
}

const SUBAGENT_DEF_LABELS: Record<string, string> = {
  chief_orchestrator: '总控编排官',
  chapter_writer: '长篇正文主笔',
  worldview_archivist: '世界观与考据档案员',
  outline_architect: '大纲与结构策划',
  style_editor: '文风润色师',
  compliance_auditor: '质检与合规审校官',
  novel_architect: '小说架构引导官',
  art_director: '视觉与美术导演',
};

const NODE_KEY_LABELS: Record<string, string> = {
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

const NODE_ROLE_LABELS: Record<string, string> = {
  supervisor: '主控架构师',
  structure: '结构策划',
  writer: '正文主笔',
  polisher: '文风润色',
  reviewer: '合规审校',
};

const TOOL_KEY_LABELS: Record<string, string> = {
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface WorkbenchNodeItem {
  id: string;
  node_key?: string;
  role: string;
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

function resolveNodeTitle(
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

function resolveNodePhaseText(status: string, phase?: string): string {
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

function resolveToolLabel(toolKey?: string | null, toolTitle?: string | null): string {
  const key = toolKey?.trim() ?? '';
  if (key && TOOL_KEY_LABELS[key]) return TOOL_KEY_LABELS[key];
  const title = toolTitle?.trim() ?? '';
  if (title && !UUID_PATTERN.test(title)) return title;
  if (key && !UUID_PATTERN.test(key)) return key;
  return '内置工具';
}

function renderNodeRoleIcon(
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

interface ArchivedTurn {
  id: string;
  prompt: string;
  status: string;
  errorCode?: string;
  workflowTitle: string;
  nodes: WorkbenchNodeItem[];
  reasoningSummary: string;
  timeline?: RunTimelineItem[];
  guardDecisions?: ToolGuardDecidedPayload[];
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
  workspaceChanges?: WorkspaceChangedPayload[];
  createdAt?: string | null;
}

interface ReplyFooterBarProps {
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

function ReplyFooterBar({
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
        <span title={`输入 ${stats.inputTokens} / 输出 ${stats.outputTokens} tokens`}>
          ↑{formatTokenCount(stats.inputTokens)} ↓{formatTokenCount(stats.outputTokens)}
        </span>
      ) : null}
      {stats.genSpeed !== null ? (
        <span title='平均生成速度'>{stats.genSpeed.toFixed(1)} tok/s</span>
      ) : null}
      {stats.ttftMs !== null ? (
        <span title='首字响应延迟'>
          首字 {stats.ttftMs >= 1000 ? `${(stats.ttftMs / 1000).toFixed(2)}s` : `${Math.round(stats.ttftMs)}ms`}
        </span>
      ) : null}
      {stats.elapsedSec > 0 ? (
        <span title='总耗时'>{formatDurationLabel(stats.elapsedSec)}</span>
      ) : null}
      {stats.costMicros > 0 ? (
        <span title='本次折合费用'>{formatCnyFromMicros(stats.costMicros)}</span>
      ) : null}
    </div>
  );
}

interface UserPromptBubbleProps {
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

function UserPromptBubble({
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
              title='回滚到此轮次'
              aria-label='回滚到此轮次'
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
              : '将回滚此轮对话并将指令填回输入框，可重新编辑发送。'}
          </span>
          <div className='flex items-center gap-1.5'>
            <button
              type='button'
              disabled={rollingBack}
              onClick={onCancelConfirm}
              className='rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer'
            >
              取消
            </button>
            <button
              type='button'
              disabled={rollingBack}
              onClick={() => onRollback(false)}
              className='rounded-md border border-[var(--action-primary)]/40 bg-[var(--action-primary)]/10 px-2 py-1 text-[10.5px] font-semibold text-[var(--action-primary)] hover:bg-[var(--action-primary)]/18 cursor-pointer disabled:opacity-50'
            >
              {hasChapterChanges ? '仅回滚对话' : '确认回滚'}
            </button>
            {hasChapterChanges ? (
              <button
                type='button'
                disabled={rollingBack}
                onClick={() => onRollback(true)}
                className='rounded-md bg-[var(--action-primary)] px-2 py-1 text-[10.5px] font-semibold text-[var(--action-on-primary)] hover:opacity-90 cursor-pointer disabled:opacity-50'
              >
                {rollingBack ? '回滚中...' : '回滚对话并恢复章节'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function describeRunFailure(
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
        hint: code
          ? t('agentWorkbench.failure.generic.hintWithCode', code)
          : t('agentWorkbench.failure.generic.hint'),
      };
  }
}

const NOVEL_TASK_KINDS = ['outline_suggest', 'worldview_suggest', 'inspiration_analyze'] as const;
const CHAPTER_TASK_KINDS = ['chapter_draft', 'chapter_rewrite', 'compliance_audit', 'compliance_rewrite'] as const;
const ALL_WORKBENCH_TASK_KINDS = [...CHAPTER_TASK_KINDS, ...NOVEL_TASK_KINDS] as const;

function taskKindLabel(kind: string): string {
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
      return kind;
  }
}

type CatalogState = {
  definitions: CatalogDefinition[];
  workflows: CatalogWorkflow[];
  policies: CatalogTaskPolicy[];
};

const emptyCatalog: CatalogState = { definitions: [], workflows: [], policies: [] };

const DEFAULT_WORKBENCH_WIDTH = 520;
const MIN_WORKBENCH_WIDTH = 380;
const MAX_WORKBENCH_WIDTH = 2400;
const DISMISS_DISTANCE_PX = 110;
const DISMISS_VELOCITY_PX_PER_MS = 0.45;
const DRAG_START_THRESHOLD_PX = 4;
const MAX_WORKBENCH_IMAGES = 4;
const MAX_WORKBENCH_IMAGE_BYTES = 10 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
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

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

const hashText = async (value: string) => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value.replace(/\r\n?/g, '\n'))
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

interface SheetDragSession {
  pointerId: number;
  startY: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  fromHandle: boolean;
  active: boolean;
}

export function AgentWorkbench(props: AgentWorkbenchProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { publishChange } = useWorkspaceSync();
  const state = useAgentRun(props.open, props.novelId, props.chapterId, props.onNovelBound, publishChange);
  const { run, status, snapshot, artifacts } = state;
  const {
    prefs,
    updatePrefs,
    resetColumnWidths,
    scopeMode,
    setScopeMode,
    workspacePrefs,
    effectiveWorkspacePrefs,
    loading: agentPrefsLoading,
    saving: agentPrefsSaving,
    saved: agentPrefsSaved,
    error: agentPrefsError,
    clearSaved: clearAgentPrefsSaved,
    loadPreferences: loadAgentPreferences,
    savePreferences: saveAgentPreferences,
    savePreferencesBundle,
    resetToPlatformDefault,
  } = useAgentModelPreferences({ novelId: props.novelId });

  const [catalog, setCatalog] = useState<CatalogState>(emptyCatalog);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [catalogReady, setCatalogReady] = useState(false);
  const [orchestrationMode, setOrchestrationMode] = useState<OrchestrationSelectionMode>(() =>
    props.initialWorkflowId ? 'workflow' : props.initialDefinitionId ? 'manual' : 'auto'
  );
  const [definitionId, setDefinitionId] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [policyVersionId, setPolicyVersionId] = useState('');
  const [taskKind, setTaskKind] = useState(props.initialTaskKind ?? '');
  const [approvalMode, setApprovalMode] = useState<AgentApprovalMode>(
    props.initialApprovalMode ?? 'decision_auto'
  );
  const [instruction, setInstruction] = useState('');
  const [mentionedDefinitionId, setMentionedDefinitionId] = useState<string | null>(null);
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [activePrompt, setActivePrompt] = useState('');
  const [conversationTurns, setConversationTurns] = useState<ArchivedTurn[]>([]);
  const [draftTouched, setDraftTouched] = useState(false);
  const [selectorTouched, setSelectorTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [history, setHistory] = useState<AgentRunSummary[]>([]);
  const [historyChecked, setHistoryChecked] = useState(false);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [pendingRollbackTarget, setPendingRollbackTarget] = useState<
    { kind: 'archived'; index: number } | { kind: 'active' } | null
  >(null);
  const [rollingBackTurn, setRollingBackTurn] = useState(false);
  const preRunChapterRevRef = useRef<{
    runId: string;
    chapterId: string;
    revision: number;
  } | null>(null);
  const historyPopoverRef = useRef<HTMLDivElement | null>(null);
  const historyToggleRef = useRef<HTMLButtonElement | null>(null);
  const [recoveringCreate, setRecoveringCreate] = useState(() =>
    new URL(window.location.href).searchParams.has('agentCreate')
  );
  const [sourceSnapshot, setSourceSnapshot] = useState('');
  const [sourceHash, setSourceHash] = useState('');
  const [sourceVerified, setSourceVerified] = useState(false);
  const [verifiedRunId, setVerifiedRunId] = useState<string | null>(null);
  const [scopeUnknown, setScopeUnknown] = useState(false);
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [sourceRefresh, setSourceRefresh] = useState(0);
  const [sourceSelection, setSourceSelection] =
    useState<AgentWorkbenchProps['initialSelection']>(null);
  const [offline, setOffline] = useState(!navigator.onLine);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<WorkbenchSettingsTab>('layout');
  const [activeQuestionTab, setActiveQuestionTab] = useState(0);
  const [attachedImages, setAttachedImages] = useState<WorkbenchImageAttachment[]>([]);
  const [imageGateNotice, setImageGateNotice] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const openSettings = (tab: WorkbenchSettingsTab = 'layout') => {
    if (tab === 'agent') {
      clearAgentPrefsSaved();
    }
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  };

  const createIntent = useRef<{ key: string; body: CreateRunInput } | null>(null);
  const cancelIntent = useRef<{ key: string; revision: number } | null>(null);
  const createLock = useRef(false);
  const cancelLock = useRef(false);
  const seenToolsRef = useRef<Map<string, { key?: string; title?: string }>>(new Map());
  const refreshedRunIdRef = useRef<string | null>(null);
  const onRefreshWorkspaceRef = useRef(props.onRefreshWorkspace);
  onRefreshWorkspaceRef.current = props.onRefreshWorkspace;

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : true
  );
  const [isResizing, setIsResizing] = useState(false);
  const [sheetDragOffset, setSheetDragOffset] = useState(0);
  const [isSheetDragging, setIsSheetDragging] = useState(false);

  const drawerWidth = clampWidth(prefs.sideWidth, MIN_WORKBENCH_WIDTH, MAX_WORKBENCH_WIDTH);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const isDirty = draftTouched || uncertain || creating || !!createIntent.current;
  const { shake, confirmingDiscard, attemptClose, confirmDiscard, cancelDiscard } =
    useUnsavedGuard({ dirty: isDirty, onClose: props.onClose });

  useEffect(() => {
    props.onPendingChange?.(
      recoveringCreate ||
        uncertain ||
        draftTouched ||
        !!createIntent.current ||
        state.restoring ||
        creating ||
        (!!run && !terminalRun(status ?? run.status))
    );
  }, [
    props.onPendingChange,
    recoveringCreate,
    uncertain,
    draftTouched,
    state.restoring,
    creating,
    run?.id,
    run?.status,
    status,
  ]);

  const catalogGeneration = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const sheetDragRef = useRef<SheetDragSession | null>(null);
  const ime = useImeComposition();

  const loadCatalog = useCallback(async () => {
    const generation = ++catalogGeneration.current;
    setCatalogLoading(true);
    setCatalogError(null);
    setCatalogReady(false);
    try {
      const [definitions, workflows, policies] = await Promise.all([
        api.agent.listCatalogDefinitions(),
        api.agent.listCatalogWorkflows(),
        api.agent.listCatalogTaskPolicies(),
      ]);
      void loadAgentPreferences();
      if (generation !== catalogGeneration.current) return;
      setCatalog({ definitions, workflows, policies });
      setCatalogReady(true);
      const scene: OrchestrationScene =
        props.chapterId && props.chapterRevision !== null ? 'chapter' : 'workspace';
      const defaultOrchestrator = resolveDefaultOrchestrator(definitions, scene);
      const compatibleKinds: readonly string[] =
        props.chapterId && props.chapterRevision !== null
          ? ALL_WORKBENCH_TASK_KINDS
          : NOVEL_TASK_KINDS;
      setDefinitionId((current) => {
        const initDef = props.initialDefinitionId
          ? definitions.find((item) => item.id === props.initialDefinitionId)
          : undefined;
        if (initDef && initDef.task_kinds.some((kind) => compatibleKinds.includes(kind))) {
          return initDef.id;
        }
        if (!props.initialAgentRole) {
          const curDef = definitions.find((item) => item.id === current);
          if (curDef && curDef.task_kinds.some((kind) => compatibleKinds.includes(kind))) {
            return current;
          }
        }
        if (defaultOrchestrator && defaultOrchestrator.task_kinds.some((kind) => compatibleKinds.includes(kind))) {
          return defaultOrchestrator.id;
        }
        const preferredKinds =
          props.initialAgentRole === 'architect'
            ? [...NOVEL_TASK_KINDS]
            : props.initialAgentRole === 'writer'
              ? [...CHAPTER_TASK_KINDS]
              : [...ALL_WORKBENCH_TASK_KINDS];
        const roleMatch = definitions.find(
          (item) =>
            preferredKinds.some((kind) => item.task_kinds.includes(kind)) &&
            item.task_kinds.some((kind) => compatibleKinds.includes(kind))
        );
        const compatibleFallback = definitions.find((item) =>
          item.task_kinds.some((kind) => compatibleKinds.includes(kind))
        );
        return roleMatch?.id ?? compatibleFallback?.id ?? defaultOrchestrator?.id ?? definitions[0]?.id ?? '';
      });
      if (props.initialWorkflowId && workflows.some((item) => item.id === props.initialWorkflowId)) {
        setWorkflowId(props.initialWorkflowId);
        setOrchestrationMode('workflow');
      } else if (props.initialDefinitionId) {
        setOrchestrationMode('manual');
      }
    } catch (cause) {
      if (generation !== catalogGeneration.current) return;
      setCatalogError(cause);
      if (isApiError(cause) && [401, 403].includes(cause.httpStatus)) state.handleError(cause);
    } finally {
      if (generation === catalogGeneration.current) setCatalogLoading(false);
    }
  }, [api, props.chapterId, props.chapterRevision, props.initialAgentRole, props.initialDefinitionId, props.initialWorkflowId, state.handleError, loadAgentPreferences]);

  useEffect(() => {
    if (props.open && !state.denied) void loadCatalog();
    return () => { catalogGeneration.current++; };
  }, [props.open, state.denied, loadCatalog]);

  const hasChapterResource = Boolean(props.chapterId && props.chapterRevision !== null);
  const orchestrationScene: OrchestrationScene = hasChapterResource ? 'chapter' : 'workspace';
  const enabledTaskKinds = useMemo(
    () =>
      hasChapterResource
        ? [...ALL_WORKBENCH_TASK_KINDS]
        : [...NOVEL_TASK_KINDS],
    [hasChapterResource]
  );

  const autoOrchestrator = useMemo(
    () => resolveDefaultOrchestrator(catalog.definitions, orchestrationScene),
    [catalog.definitions, orchestrationScene]
  );
  const autoWorkflow = useMemo(
    () => resolveDefaultWorkflow(catalog.workflows, autoOrchestrator, orchestrationScene),
    [catalog.workflows, autoOrchestrator, orchestrationScene]
  );

  const mentionCandidates = useMemo(() => {
    const specialists = catalog.definitions.filter(
      (item) =>
        item.id !== autoOrchestrator?.id &&
        item.definition_key !== 'chief_orchestrator' &&
        !isOrchestratorDefinition(item) &&
        isDefinitionCompatibleWithScene(item, orchestrationScene)
    );
    return specialists.length > 0
      ? specialists
      : catalog.definitions.filter((item) => isDefinitionCompatibleWithScene(item, orchestrationScene));
  }, [catalog.definitions, autoOrchestrator?.id, orchestrationScene]);

  const filteredMentionCandidates = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    if (!q) return mentionCandidates;
    return mentionCandidates.filter((item) => {
      const specialty = resolveAgentSpecialty(item).toLowerCase();
      return (
        item.title.toLowerCase().includes(q) ||
        (item.definition_key ?? '').toLowerCase().includes(q) ||
        specialty.includes(q)
      );
    });
  }, [mentionCandidates, mentionQuery]);

  const mentionedDefinition = useMemo(
    () =>
      mentionedDefinitionId
        ? catalog.definitions.find((item) => item.id === mentionedDefinitionId) ?? null
        : null,
    [catalog.definitions, mentionedDefinitionId]
  );

  const selectMentionCandidate = useCallback(
    (item: CatalogDefinition) => {
      setMentionedDefinitionId(item.id);
      setMentionMenuOpen(false);
      setMentionQuery('');
      setMentionActiveIdx(0);
      setInstruction((prev) => {
        const el = textareaRef.current;
        const caret = el?.selectionStart ?? prev.length;
        const before = prev.slice(0, caret);
        const match = before.match(/(^|\s)@([^\s@]{0,24})$/);
        if (!match) return prev;
        const prefix = before.slice(0, before.length - match[0].length + match[1].length);
        const suffix = prev.slice(caret);
        return `${prefix}${suffix}`;
      });
      setSelectorTouched(true);
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    },
    []
  );

  const effectiveDefinition = useMemo(() => {
    if (mentionedDefinition) return mentionedDefinition;
    if (orchestrationMode === 'auto') {
      return autoOrchestrator ?? catalog.definitions.find((item) => item.id === definitionId) ?? catalog.definitions[0];
    }
    return catalog.definitions.find((item) => item.id === definitionId) ?? autoOrchestrator ?? catalog.definitions[0];
  }, [mentionedDefinition, orchestrationMode, autoOrchestrator, catalog.definitions, definitionId]);

  const effectiveWorkflowId = useMemo(() => {
    if (mentionedDefinition) return '';
    if (orchestrationMode === 'auto') return autoWorkflow?.id ?? '';
    if (orchestrationMode === 'workflow') return workflowId;
    return '';
  }, [mentionedDefinition, orchestrationMode, autoWorkflow?.id, workflowId]);

  const definition = effectiveDefinition;
  const policies = useMemo(
    () =>
      catalog.policies.filter((item) =>
        item.task_kinds.some(
          (kind) =>
            enabledTaskKinds.includes(kind as (typeof ALL_WORKBENCH_TASK_KINDS)[number]) &&
            definition?.task_kinds.includes(kind)
        )
      ),
    [catalog.policies, definition, enabledTaskKinds]
  );
  const policy = policies.find((item) => item.policy_version_id === policyVersionId);
  const legalKinds = useMemo(
    () =>
      policy?.task_kinds.filter(
        (kind) =>
          enabledTaskKinds.includes(kind as (typeof ALL_WORKBENCH_TASK_KINDS)[number]) &&
          definition?.task_kinds.includes(kind)
      ) ?? [],
    [policy, definition, enabledTaskKinds]
  );

  useEffect(() => {
    if (policies.length === 0) return;

    const findPolicyForKinds = (kinds: readonly string[]) => {
      for (const kind of kinds) {
        const matched = policies.find((p) => p.task_kinds.includes(kind));
        if (matched) return { policy: matched, kind };
      }
      return null;
    };

    const currentPolicyValid = policies.some((p) => p.policy_version_id === policyVersionId);
    const isCurrentNovelTask = NOVEL_TASK_KINDS.includes(
      taskKind as (typeof NOVEL_TASK_KINDS)[number]
    );
    const requestedTaskKind = props.initialTaskKind;

    if (
      hasChapterResource &&
      !run &&
      requestedTaskKind &&
      CHAPTER_TASK_KINDS.includes(requestedTaskKind as (typeof CHAPTER_TASK_KINDS)[number])
    ) {
      const target = findPolicyForKinds([requestedTaskKind]);
      if (target) {
        if (target.policy.policy_version_id !== policyVersionId) {
          setPolicyVersionId(target.policy.policy_version_id);
        }
        if (taskKind !== target.kind) {
          setTaskKind(target.kind);
        }
        return;
      }
    }

    const shouldPreferChapterTask =
      hasChapterResource &&
      !run &&
      (Boolean(props.initialSelection) ||
        (!selectorTouched && props.initialAgentRole !== 'architect'));

    if (shouldPreferChapterTask && (!currentPolicyValid || isCurrentNovelTask || !taskKind)) {
      const target = findPolicyForKinds(CHAPTER_TASK_KINDS);
      if (target) {
        if (target.policy.policy_version_id !== policyVersionId) {
          setPolicyVersionId(target.policy.policy_version_id);
        }
        if (taskKind !== target.kind) {
          setTaskKind(target.kind);
        }
        return;
      }
    }

    if (!currentPolicyValid) {
      const preferredKinds =
        props.initialAgentRole === 'architect'
          ? [...NOVEL_TASK_KINDS]
          : [...CHAPTER_TASK_KINDS];
      const target = findPolicyForKinds(preferredKinds);
      setPolicyVersionId((target?.policy ?? policies[0]).policy_version_id);
    }
  }, [
    policies,
    policyVersionId,
    taskKind,
    hasChapterResource,
    run,
    selectorTouched,
    props.initialSelection,
    props.initialAgentRole,
    props.initialTaskKind,
  ]);

  useEffect(() => {
    if (legalKinds.length > 0 && !legalKinds.includes(taskKind)) {
      if (props.initialTaskKind && legalKinds.includes(props.initialTaskKind)) {
        setTaskKind(props.initialTaskKind);
        return;
      }
      const preferredOrder =
        props.initialAgentRole === 'architect' && !props.initialSelection
          ? [...NOVEL_TASK_KINDS, ...CHAPTER_TASK_KINDS]
          : [...CHAPTER_TASK_KINDS, ...NOVEL_TASK_KINDS];
      const preferred = preferredOrder.find((k) => legalKinds.includes(k));
      setTaskKind(preferred ?? legalKinds[0]);
    }
  }, [legalKinds, taskKind, props.initialAgentRole, props.initialTaskKind, props.initialSelection]);

  useEffect(() => {
    if (props.initialApprovalMode && !run && !selectorTouched) {
      setApprovalMode(props.initialApprovalMode);
    } else if (!props.initialApprovalMode && !run && !selectorTouched && effectiveWorkspacePrefs.approval_mode) {
      setApprovalMode(effectiveWorkspacePrefs.approval_mode);
    }
  }, [props.initialApprovalMode, effectiveWorkspacePrefs.approval_mode, run, selectorTouched]);

  useEffect(() => {
    if (!catalogReady || selectorTouched || run || !props.initialAgentRole) return;
    if (hasChapterResource && (props.initialSelection || (props.initialTaskKind && CHAPTER_TASK_KINDS.includes(props.initialTaskKind as (typeof CHAPTER_TASK_KINDS)[number])))) {
      return;
    }
    const preferredKinds =
      props.initialAgentRole === 'architect' ? [...NOVEL_TASK_KINDS] : [...CHAPTER_TASK_KINDS];
    const requestedDef = props.initialDefinitionId
      ? catalog.definitions.find(
          (item) =>
            item.id === props.initialDefinitionId &&
            item.task_kinds.some((kind) =>
              enabledTaskKinds.includes(kind as (typeof ALL_WORKBENCH_TASK_KINDS)[number])
            )
        )
      : undefined;
    const matchingDef =
      requestedDef ??
      resolveDefaultOrchestrator(
        catalog.definitions.filter((item) =>
          preferredKinds.some((kind) => item.task_kinds.includes(kind))
        ),
        hasChapterResource ? 'chapter' : 'workspace'
      ) ??
      catalog.definitions.find((item) =>
        preferredKinds.some((kind) => item.task_kinds.includes(kind))
      );
    const nextDef = matchingDef ?? catalog.definitions[0];
    if (nextDef && nextDef.id !== definitionId) {
      setDefinitionId(nextDef.id);
    }
    if (
      props.initialWorkflowId &&
      catalog.workflows.some((wf) => wf.id === props.initialWorkflowId) &&
      workflowId !== props.initialWorkflowId
    ) {
      setWorkflowId(props.initialWorkflowId);
      setOrchestrationMode('workflow');
    } else if (props.initialDefinitionId && requestedDef) {
      setOrchestrationMode('manual');
    }
    const matchingPolicies = catalog.policies.filter((item) =>
      item.task_kinds.some(
        (kind) =>
          enabledTaskKinds.includes(kind as (typeof ALL_WORKBENCH_TASK_KINDS)[number]) &&
          nextDef?.task_kinds.includes(kind)
      )
    );
    let preferredPolicy: (typeof matchingPolicies)[number] | undefined;
    for (const kind of preferredKinds) {
      preferredPolicy = matchingPolicies.find((p) => p.task_kinds.includes(kind));
      if (preferredPolicy) break;
    }
    preferredPolicy = preferredPolicy ?? matchingPolicies[0];
    if (preferredPolicy && preferredPolicy.policy_version_id !== policyVersionId) {
      setPolicyVersionId(preferredPolicy.policy_version_id);
    }
    const nextLegalKinds =
      preferredPolicy?.task_kinds.filter(
        (kind) =>
          enabledTaskKinds.includes(kind as (typeof ALL_WORKBENCH_TASK_KINDS)[number]) &&
          nextDef?.task_kinds.includes(kind)
      ) ?? [];
    const preferredOrder =
      props.initialAgentRole === 'architect'
        ? [...NOVEL_TASK_KINDS, ...CHAPTER_TASK_KINDS]
        : [...CHAPTER_TASK_KINDS, ...NOVEL_TASK_KINDS];
    const nextKind = preferredOrder.find((k) => nextLegalKinds.includes(k)) ?? nextLegalKinds[0];
    if (nextKind && nextKind !== taskKind) {
      setTaskKind(nextKind);
    }
  }, [
    catalogReady,
    catalog.definitions,
    catalog.workflows,
    catalog.policies,
    enabledTaskKinds,
    props.initialAgentRole,
    props.initialDefinitionId,
    props.initialWorkflowId,
    props.initialSelection,
    props.initialTaskKind,
    hasChapterResource,
    selectorTouched,
    run,
    definitionId,
    workflowId,
    policyVersionId,
    taskKind,
  ]);

  useEffect(() => {
    if (!props.open || !props.initialInstruction || draftTouched) return;
    if (run && !terminalRun(run.status)) return;
    setInstruction(props.initialInstruction);
    if (!props.autoStart) {
      props.onConsumeLaunch?.();
    }
  }, [props.open, props.initialInstruction, props.autoStart, props.onConsumeLaunch, run, draftTouched]);

  const modelSpecs = useMemo<ModelCapabilitySpec[]>(
    () => toModelCapabilitySpecs(props.models),
    [props.models]
  );
  const decisionModels = useMemo<ModelCapabilitySpec[]>(
    () => toDecisionModelSpecs(props.models),
    [props.models]
  );

  const effectiveModelDefId = definition?.id ?? definitionId;
  const effectiveSelection = useMemo(
    () => resolveEffectiveAgentModel(prefs, effectiveModelDefId, modelSpecs),
    [prefs, effectiveModelDefId, modelSpecs]
  );

  const selectedModel = effectiveSelection.model;
  const activeThinking = effectiveSelection.thinkingEffort;
  const activeTier = effectiveSelection.serviceTier;
  const activeModelId = effectiveSelection.modelId;
  const noModelsAvailable = props.modelsLoaded !== false && modelSpecs.length === 0;
  const selectionInvalid =
    modelSpecs.length > 0 && Boolean(effectiveSelection.modelId) && !selectedModel;
  const modelMissing = modelSpecs.length > 0 && !selectedModel;
  const supportsVision = Boolean(selectedModel?.supportsVision);
  const visionMismatch = attachedImages.length > 0 && !supportsVision;

  useEffect(() => {
    if (supportsVision && imageGateNotice) {
      setImageGateNotice(null);
    }
  }, [supportsVision, imageGateNotice]);

  const appendImageFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith('image/'));
      if (imageFiles.length === 0) return;
      if (!supportsVision) {
        setImageGateNotice(t('agentWorkbench.pasteVisionBlocked'));
        return;
      }
      if (attachedImages.length + imageFiles.length > MAX_WORKBENCH_IMAGES) {
        setImageGateNotice(t('agentWorkbench.imageCountLimit', MAX_WORKBENCH_IMAGES));
        return;
      }
      const next: WorkbenchImageAttachment[] = [];
      for (const file of imageFiles) {
        if (file.size > MAX_WORKBENCH_IMAGE_BYTES) {
          setImageGateNotice(t('agentWorkbench.imageSizeLimit', file.name || 'image'));
          return;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          next.push({
            id: crypto.randomUUID(),
            name: file.name || `pasted-image.${file.type.split('/')[1] || 'png'}`,
            mimeType: file.type,
            sizeBytes: file.size,
            dataUrl,
          });
        } catch {
          setImageGateNotice(t('common.failed'));
          return;
        }
      }
      if (next.length > 0) {
        setAttachedImages((prev) => [...prev, ...next].slice(0, MAX_WORKBENCH_IMAGES));
        setImageGateNotice(null);
      }
    },
    [attachedImages.length, supportsVision, t]
  );

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    if (state.denied) {
      setCatalog(emptyCatalog);
      setCatalogReady(false);
      setInstruction('');
      setDraftTouched(false);
      setSourceSnapshot('');
      setSourceHash('');
      setSourceVerified(false);
      setSourceSelection(null);
      setVerifiedRunId(null);
      setScopeUnknown(false);
      createIntent.current = null;
      cancelIntent.current = null;
      setHistory([]);
      setUncertain(false);
    }
  }, [state.denied]);

  useEffect(() => {
    createIntent.current = null;
  }, [props.chapterId, props.chapterRevision, props.novelRevision]);

  useEffect(() => {
    if (!props.open || isDesktop) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => previous?.focus();
  }, [props.open, isDesktop]);

  useEffect(() => {
    if (!props.open || settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.isComposing &&
        !ime.isComposingRef.current &&
        !ime.justEndedRef.current
      ) {
        if (isDesktop && !panel.current?.contains(document.activeElement)) {
          return;
        }
        event.preventDefault();
        attemptClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.open, isDesktop, settingsOpen, attemptClose, ime]);

  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDesktop || e.button !== 0) return;
      e.preventDefault();
      const panelEl = panel.current;
      if (!panelEl) return;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
      setIsResizing(true);
      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = panelEl.getBoundingClientRect();
        const maxAllowed = Math.min(
          MAX_WORKBENCH_WIDTH,
          Math.max(MIN_WORKBENCH_WIDTH, window.innerWidth - 260)
        );
        const nextWidth = clampWidth(
          Math.round(rect.right - moveEvent.clientX),
          MIN_WORKBENCH_WIDTH,
          maxAllowed
        );
        updatePrefs({ sideWidth: nextWidth });
      };
      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        setIsResizing(false);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
      };
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [isDesktop, updatePrefs]
  );

  const handleSplitterDoubleClick = useCallback(() => {
    updatePrefs({ sideWidth: DEFAULT_WORKBENCH_WIDTH });
  }, [updatePrefs]);

  const handleSplitterKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isDesktop) return;
      const maxAllowed = Math.min(
        MAX_WORKBENCH_WIDTH,
        Math.max(MIN_WORKBENCH_WIDTH, window.innerWidth - 260)
      );
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        updatePrefs({ sideWidth: clampWidth(drawerWidth + 24, MIN_WORKBENCH_WIDTH, maxAllowed) });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        updatePrefs({ sideWidth: clampWidth(drawerWidth - 24, MIN_WORKBENCH_WIDTH, maxAllowed) });
      }
    },
    [isDesktop, drawerWidth, updatePrefs]
  );

  const endSheetDrag = useCallback(
    (shouldDismiss: boolean) => {
      sheetDragRef.current = null;
      setIsSheetDragging(false);
      setSheetDragOffset(0);
      if (shouldDismiss) attemptClose();
    },
    [attemptClose]
  );

  useEffect(() => {
    if (!props.open || isDesktop) {
      sheetDragRef.current = null;
      setIsSheetDragging(false);
      setSheetDragOffset(0);
      return;
    }
    const handlePointerMove = (e: PointerEvent) => {
      const session = sheetDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      const dy = e.clientY - session.startY;
      if (!session.active) {
        if (session.fromHandle) {
          if (Math.abs(dy) >= 1) { session.active = true; setIsSheetDragging(true); }
        } else {
          const scrollEl = contentRef.current;
          if ((!scrollEl || scrollEl.scrollTop <= 0) && dy > DRAG_START_THRESHOLD_PX) {
            session.active = true; session.startY = e.clientY; session.lastY = e.clientY;
            session.lastTime = performance.now(); setIsSheetDragging(true); return;
          }
          if (dy < -DRAG_START_THRESHOLD_PX) { sheetDragRef.current = null; return; }
        }
      }
      if (!session.active) return;
      const now = performance.now();
      const dt = Math.max(1, now - session.lastTime);
      session.velocity = session.velocity * 0.4 + ((e.clientY - session.lastY) / dt) * 0.6;
      session.lastY = e.clientY;
      session.lastTime = now;
      setSheetDragOffset(Math.max(0, e.clientY - session.startY));
    };
    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const session = sheetDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      if (!session.active) { sheetDragRef.current = null; return; }
      const finalDy = Math.max(0, e.clientY - session.startY);
      endSheetDrag(
        e.type === 'pointerup' &&
          (finalDy > DISMISS_DISTANCE_PX || session.velocity > DISMISS_VELOCITY_PX_PER_MS)
      );
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUpOrCancel);
    window.addEventListener('pointercancel', handlePointerUpOrCancel);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUpOrCancel);
      window.removeEventListener('pointercancel', handlePointerUpOrCancel);
    };
  }, [props.open, isDesktop, endSheetDrag]);

  const startSheetDrag = useCallback(
    (e: React.PointerEvent, fromHandle: boolean) => {
      if (isDesktop || !props.open) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (!fromHandle && contentRef.current && contentRef.current.scrollTop > 0) return;
      sheetDragRef.current = {
        pointerId: e.pointerId, startY: e.clientY, lastY: e.clientY,
        lastTime: performance.now(), velocity: 0, fromHandle, active: fromHandle,
      };
      if (fromHandle) setIsSheetDragging(true);
    },
    [isDesktop, props.open]
  );

  const restoreHistory = useCallback(async () => {
    setHistoryChecked(false);
    try {
      let cursor: string | undefined;
      const items: AgentRunSummary[] = [];
      const seen = new Set<string>();
      do {
        const page = await api.agent.listRuns(cursor);
        items.push(
          ...page.items.filter((item) =>
            props.novelId
              ? item.resource?.novel_id === props.novelId &&
                (item.resource?.resource_id === props.chapterId ||
                  item.resource?.resource_id === props.novelId)
              : item.resource?.resource_type === 'workspace'
          )
        );
        cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
        if (cursor && seen.has(cursor)) throw new NetworkError('Run history cursor repeated');
        if (cursor) seen.add(cursor);
      } while (cursor && items.length < 20);
      setHistory(items);
      setHistoryChecked(true);
    } catch (cause) {
      state.handleError(cause);
    }
  }, [api, props.chapterId, props.novelId, state.handleError]);

  useEffect(() => {
    if (props.open && recoveringCreate && !run && !state.denied)
      void restoreHistory();
  }, [props.open, recoveringCreate, run, state.denied, restoreHistory]);

  const clearCreatePointer = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('agentCreate');
    window.history.replaceState(window.history.state, '', url);
    setRecoveringCreate(false);
  };

  useEffect(() => {
    setConversationTurns([]);
    setActivePrompt('');
  }, [props.novelId]);

  const executeSubmit = async (overrideInstruction?: string) => {
    if (createLock.current || offline || state.denied || ime.isComposingRef.current || ime.justEndedRef.current) return;
    if (!createIntent.current && (!selectedModel || selectionInvalid || noModelsAvailable || visionMismatch)) return;
    const promptText = (overrideInstruction ?? instruction).trim();
    const isNovelTask = NOVEL_TASK_KINDS.includes(taskKind as (typeof NOVEL_TASK_KINDS)[number]);
    const targetReady = isNovelTask
      ? !props.novelId || props.novelRevision !== null
      : Boolean(props.chapterId && props.chapterRevision !== null);
    if (
      !createIntent.current &&
      (!definition || !policy || !catalogReady || !targetReady || !legalKinds.includes(taskKind) || !promptText || [...promptText].length > 8000)
    ) return;

    if (!createIntent.current && run && terminalRun(activeRunStatus ?? run.status)) {
      const prevTitle =
        catalog.workflows.find((w) => w.id === (run.workflow_id || effectiveWorkflowId))?.title ||
        definition?.title ||
        '智能体编排';
      const prevChapterId =
        run.resource?.resource_type === 'chapter'
          ? run.resource.resource_id
          : preRunChapterRevRef.current?.runId === run.id
            ? preRunChapterRevRef.current.chapterId
            : snapshot?.workspaceChanges?.find(
                (chg) => chg.resource_type === 'chapter' && chg.resource_id
              )?.resource_id;
      const prevChapterRevision =
        run.resource?.resource_type === 'chapter'
          ? run.resource.source_revision
          : preRunChapterRevRef.current?.runId === run.id &&
              preRunChapterRevRef.current.chapterId === prevChapterId
            ? preRunChapterRevRef.current.revision
            : null;
      setConversationTurns((prev) => [
        ...prev,
        {
          id: run.id,
          prompt: activePrompt || run.instruction || run.prompt || '',
          status: activeRunStatus ?? run.status,
          errorCode: run.error_code,
          workflowTitle: prevTitle,
          nodes,
          reasoningSummary: snapshot?.reasoningSummary ?? '',
          timeline: snapshot?.timeline ?? [],
          guardDecisions: snapshot?.guardDecisions ?? [],
          completedTools: completedTools.map((tool) => {
            const remembered = seenToolsRef.current.get(tool.invocation_id);
            return {
              ...tool,
              tool_key: tool.tool_key ?? remembered?.key,
              tool_title: tool.tool_title ?? remembered?.title,
            };
          }),
          textBuffer: snapshot?.textBuffer ?? '',
          artifacts,
          usage: snapshot?.usage ?? null,
          usageRounds: snapshot?.usageRounds ?? [],
          llmRounds: snapshot?.llmRounds ?? 0,
          latestInputTokens: snapshot?.latestInputTokens ?? 0,
          firstEventOccurredAt: snapshot?.firstEventOccurredAt ?? null,
          firstTextOccurredAt: snapshot?.firstTextOccurredAt ?? null,
          lastEventOccurredAt: snapshot?.lastEventOccurredAt ?? null,
          terminalDurationMs: snapshot?.terminalDurationMs ?? null,
          contextWindow: activeContextWindow,
          modelSpec: replyModelSpec,
          chapterId: prevChapterId,
          preRunChapterRevision: prevChapterRevision,
          workspaceChanges: snapshot?.workspaceChanges ?? [],
          createdAt: run.created_at ?? null,
        },
      ]);
      setPendingRollbackTarget(null);
      state.clear();
      state.setError(null);
      seenToolsRef.current.clear();
      refreshedRunIdRef.current = null;
    }

    createLock.current = true;
    setCreating(true);
    state.setError(null);
    try {
      const runOverrides: Record<string, AgentModelOverride> = {};
      for (const [defKey, ov] of Object.entries(prefs.agentModelPrefs ?? {})) {
        if (!ov) continue;
        const item: AgentModelOverride = {};
        if (ov.modelId) item.model_id = ov.modelId;
        if (ov.thinkingEffort) {
          item.reasoning_effort = ov.thinkingEffort;
          item.thinking_enabled = ov.thinkingEffort !== 'off';
        }
        if (ov.serviceTier) {
          item.service_tier = ov.serviceTier;
          item.fast_mode = ov.serviceTier === 'fast' || ov.serviceTier === 'ultrafast';
        }
        if (Object.keys(item).length > 0) {
          runOverrides[defKey] = item;
        }
      }
      const hasRunOverrides = Object.keys(runOverrides).length > 0;

      if (!createIntent.current) {
        if (isNovelTask) {
          setSourceSnapshot('');
          setSourceHash('');
          setSourceVerified(false);
          setSourceSelection(null);
          createIntent.current = {
            key: crypto.randomUUID(),
            body: {
              task_kind: taskKind,
              task_policy_version_id: policy!.policy_version_id,
              ...(props.novelId
                ? {
                    resource: {
                      resource_id: props.novelId,
                      resource_type: 'novel',
                      source_revision: props.novelRevision!,
                      novel_id: props.novelId,
                    },
                  }
                : {}),
              instruction: promptText,
              definition_id: definition!.id,
              ...(effectiveWorkflowId ? { workflow_id: effectiveWorkflowId } : {}),
              model_id: selectedModel!.id,
              ...(effectiveWorkspacePrefs.decision_model_id
                ? { decision_model_id: effectiveWorkspacePrefs.decision_model_id }
                : {}),
              thinking_enabled: activeThinking !== 'off',
              reasoning_effort: activeThinking as CreateRunInput['reasoning_effort'],
              service_tier: activeTier,
              fast_mode: activeTier === 'fast' || activeTier === 'ultrafast',
              ...(activeThinking === 'off' && effectiveWorkspacePrefs.temperature != null
                ? { temperature: effectiveWorkspacePrefs.temperature }
                : {}),
              web_search_enabled: effectiveWorkspacePrefs.web_search_enabled ?? true,
              mcp_enabled: effectiveWorkspacePrefs.mcp_enabled ?? true,
              ...(effectiveWorkspacePrefs.max_budget_micros != null &&
              effectiveWorkspacePrefs.max_budget_micros > 0
                ? { max_budget_micros: effectiveWorkspacePrefs.max_budget_micros }
                : {}),
              ...(hasRunOverrides ? { agent_overrides: runOverrides } : {}),
              approval_mode: approvalMode,
            },
          };
        } else {
          const source = props.chapterText.replace(/\r\n?/g, '\n');
          const hash = await hashText(source);
          setSourceSnapshot(source);
          setSourceHash(hash);
          setSourceVerified(false);
          setSourceSelection(props.initialSelection);
          createIntent.current = {
            key: crypto.randomUUID(),
            body: {
              task_kind: taskKind,
              task_policy_version_id: policy!.policy_version_id,
              resource: {
                resource_id: props.chapterId,
                resource_type: 'chapter',
                source_revision: props.chapterRevision!,
                novel_id: props.novelId,
                source_hash: hash,
                ...(props.initialSelection
                  ? {
                      selection: {
                        start_offset: props.initialSelection.startOffset,
                        end_offset: props.initialSelection.endOffset,
                        source_hash: hash,
                      },
                    }
                  : {}),
              },
              instruction: promptText,
              definition_id: definition!.id,
              ...(effectiveWorkflowId ? { workflow_id: effectiveWorkflowId } : {}),
              model_id: selectedModel!.id,
              ...(effectiveWorkspacePrefs.decision_model_id
                ? { decision_model_id: effectiveWorkspacePrefs.decision_model_id }
                : {}),
              thinking_enabled: activeThinking !== 'off',
              reasoning_effort: activeThinking as CreateRunInput['reasoning_effort'],
              service_tier: activeTier,
              fast_mode: activeTier === 'fast' || activeTier === 'ultrafast',
              ...(activeThinking === 'off' && effectiveWorkspacePrefs.temperature != null
                ? { temperature: effectiveWorkspacePrefs.temperature }
                : {}),
              web_search_enabled: effectiveWorkspacePrefs.web_search_enabled ?? true,
              mcp_enabled: effectiveWorkspacePrefs.mcp_enabled ?? true,
              ...(effectiveWorkspacePrefs.max_budget_micros != null &&
              effectiveWorkspacePrefs.max_budget_micros > 0
                ? { max_budget_micros: effectiveWorkspacePrefs.max_budget_micros }
                : {}),
              ...(hasRunOverrides ? { agent_overrides: runOverrides } : {}),
              approval_mode: approvalMode,
            },
          };
        }
      }
      const url = new URL(window.location.href);
      url.searchParams.set('agentCreate', createIntent.current.key);
      if (!isNovelTask && props.chapterId) url.searchParams.set('agentChapter', props.chapterId);
      window.history.replaceState(window.history.state, '', url);
      const created = await api.agent.createRun(createIntent.current.body, createIntent.current.key);
      if (props.chapterId && props.chapterRevision != null) {
        preRunChapterRevRef.current = {
          runId: created.id,
          chapterId: props.chapterId,
          revision: props.chapterRevision,
        };
      } else {
        preRunChapterRevRef.current = null;
      }
      setVerifiedRunId(created.id);
      setScopeUnknown(false);
      setPendingRollbackTarget(null);
      setActivePrompt(promptText);
      autoFollowRef.current = true;
      setShowScrollBottom(false);
      setInstruction('');
      setMentionedDefinitionId(null);
      setMentionMenuOpen(false);
      setMentionQuery('');
      state.adopt(created);
      createIntent.current = null;
      setUncertain(false);
      setDraftTouched(false);
      clearCreatePointer();
    } catch (cause) {
      const unknown =
        isNetworkError(cause) ||
        (isApiError(cause) && (cause.httpStatus >= 500 || cause.code === 'platform.operation_in_progress'));
      setUncertain(unknown);
      if (!unknown) { createIntent.current = null; clearCreatePointer(); }
      state.handleError(cause);
      if (isApiError(cause) && cause.code === 'agent.task_policy_version_changed') void loadCatalog();
    } finally {
      createLock.current = false;
      setCreating(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void executeSubmit();
  };

  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!props.open || !props.autoStart) {
      autoStartedRef.current = false;
      return;
    }
    if (
      autoStartedRef.current ||
      run ||
      creating ||
      uncertain ||
      offline ||
      state.denied ||
      !catalogReady ||
      !definition ||
      !policy ||
      !legalKinds.includes(taskKind) ||
      !selectedModel ||
      selectionInvalid ||
      noModelsAvailable ||
      modelMissing ||
      visionMismatch ||
      !instruction.trim()
    ) {
      return;
    }
    const isNovelTask = NOVEL_TASK_KINDS.includes(taskKind as (typeof NOVEL_TASK_KINDS)[number]);
    const targetReady = isNovelTask
      ? !props.novelId || props.novelRevision !== null
      : Boolean(props.chapterId && props.chapterRevision !== null);
    if (!targetReady) return;
    if (
      props.initialWorkflowId &&
      catalog.workflows.some((wf) => wf.id === props.initialWorkflowId) &&
      workflowId !== props.initialWorkflowId
    ) {
      return;
    }
    autoStartedRef.current = true;
    props.onConsumeLaunch?.();
    void executeSubmit();
  });

  const cancel = async () => {
    if (!run || terminalRun(run.status) || cancelLock.current || offline) return;
    cancelLock.current = true;
    setCancelling(true);
    try {
      const current = await state.refresh();
      if (!current || terminalRun(current.status)) return;
      if (!cancelIntent.current) cancelIntent.current = { key: crypto.randomUUID(), revision: current.revision };
      state.adopt(
        await api.agent.cancelRun(
          run.id,
          { expected_revision: cancelIntent.current.revision },
          cancelIntent.current.key
        )
      );
      cancelIntent.current = null;
    } catch (cause) {
      state.handleError(cause);
      if (isApiError(cause) && cause.httpStatus === 409 && cause.code !== 'platform.operation_in_progress') {
        cancelIntent.current = null;
        void state.refresh().catch(() => {});
      }
    } finally {
      cancelLock.current = false;
      setCancelling(false);
    }
  };

  useEffect(() => {
    if (!run?.resource) return;
    if (run.resource.resource_type === 'workspace') {
      setScopeUnknown(false);
      setSourceUnavailable(false);
      setSourceSnapshot('');
      setSourceHash('');
      setSourceVerified(true);
      setVerifiedRunId(run.id);
      setSourceSelection(null);
      return;
    }
    if (run.resource.resource_type === 'novel') {
      if (verifiedRunId === run.id && sourceVerified) return;
      if (props.novelRevision === null || run.resource.source_revision !== props.novelRevision) {
        setSourceHash(''); setSourceVerified(false); setVerifiedRunId(null); setSourceUnavailable(true); return;
      }
      let alive = true;
      void (async () => {
        try {
          const novel = await api.content.getNovel(props.novelId);
          if (!alive) return;
          if (novel.revision !== run.resource!.source_revision) {
            setSourceHash(''); setSourceVerified(false); setVerifiedRunId(null); setSourceUnavailable(true); return;
          }
          setScopeUnknown(false);
          setSourceUnavailable(false);
          setSourceSnapshot(novel.summary || novel.title);
          setSourceHash('');
          setSourceVerified(true);
          setVerifiedRunId(run.id);
          setSourceSelection(null);
        } catch (cause) {
          if (alive) { setSourceHash(''); setSourceVerified(false); setVerifiedRunId(null); setSourceUnavailable(true); state.handleError(cause); }
        }
      })();
      return () => { alive = false; };
    }

    if ((verifiedRunId === run.id && sourceHash && sourceVerified) || props.chapterRevision === null) return;
    if (run.resource.source_revision !== props.chapterRevision) {
      setSourceHash(''); setSourceVerified(false); setVerifiedRunId(null); setSourceUnavailable(true); return;
    }
    let alive = true;
    void (async () => {
      try {
        const value = await api.content.getChapterBody(props.chapterId);
        const body = value.body.replace(/\r\n?/g, '\n');
        const digest = await hashText(body);
        if (!alive) return;
        const selected = run.resource!.selection;
        const codepoints = Array.from(body);
        if (
          value.chapter.revision !== run.resource!.source_revision ||
          run.resource!.source_hash !== digest ||
          (selected &&
            (selected.source_hash !== digest ||
              !Number.isSafeInteger(selected.start_offset) ||
              !Number.isSafeInteger(selected.end_offset) ||
              selected.start_offset < 0 ||
              selected.end_offset <= selected.start_offset ||
              selected.end_offset > codepoints.length))
        ) {
          setSourceHash(''); setSourceVerified(false); setVerifiedRunId(null); setSourceUnavailable(true); return;
        }
        setScopeUnknown(!selected && !run.resource!.selection_scope_verified);
        setSourceUnavailable(false);
        setSourceSnapshot(body);
        setSourceHash(digest);
        setSourceVerified(true);
        setVerifiedRunId(run.id);
        setSourceSelection(
          selected
            ? {
                startOffset: selected.start_offset,
                endOffset: selected.end_offset,
                text: codepoints.slice(selected.start_offset, selected.end_offset).join(''),
              }
            : null
        );
      } catch (cause) {
        if (alive) { setSourceHash(''); setSourceVerified(false); setVerifiedRunId(null); setSourceUnavailable(true); state.handleError(cause); }
      }
    })();
    return () => { alive = false; };
  }, [run?.id, props.novelId, props.novelRevision, props.chapterId, props.chapterRevision, api, sourceHash, sourceVerified, sourceRefresh, verifiedRunId, state.handleError]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    const next = Math.max(44, Math.min(168, el.scrollHeight));
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 168 ? 'auto' : 'hidden';
  }, [instruction, mentionedDefinition]);

  useEffect(() => {
    if (!historyMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        historyPopoverRef.current?.contains(target) ||
        historyToggleRef.current?.contains(target)
      ) {
        return;
      }
      setHistoryMenuOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHistoryMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [historyMenuOpen]);

  const layoutPlacement = props.layoutPlacement ?? 'right';
  const isWideContainer =
    isDesktop && (layoutPlacement === 'full' || layoutPlacement === 'center' || drawerWidth >= 720);
  const panelStyle: React.CSSProperties | undefined = isDesktop
    ? props.open && layoutPlacement === 'right'
      ? { width: `${drawerWidth}px`, maxWidth: 'calc(100vw - 260px)' }
      : undefined
    : isSheetDragging || sheetDragOffset > 0
      ? { transform: `translateY(${sheetDragOffset}px)`, transition: isSheetDragging ? 'none' : 'transform 220ms var(--ease-fluid)' }
      : undefined;

  const activeRunStatus = status ?? run?.status ?? null;
  const isRunActive = Boolean(activeRunStatus && !terminalRun(activeRunStatus));
  const activeApprovalMode: AgentApprovalMode =
    isRunActive && run?.approval_mode ? run.approval_mode : approvalMode;
  const activeResourceRevision =
    run?.resource?.resource_type === 'workspace'
      ? run.resource.source_revision
      : run?.resource?.resource_type === 'novel'
        ? (props.novelRevision ?? run.resource.source_revision)
        : props.chapterRevision;

  const startNewSession = useCallback(() => {
    if (isRunActive) return;
    setHistoryMenuOpen(false);
    setPendingRollbackTarget(null);
    preRunChapterRevRef.current = null;
    state.clear();
    setConversationTurns([]);
    setActivePrompt('');
    setInstruction('');
    setMentionedDefinitionId(null);
    setMentionMenuOpen(false);
    setDraftTouched(false);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  }, [isRunActive, state]);

  const resolveRollbackContext = useCallback(
    (target: { kind: 'archived'; index: number } | { kind: 'active' }) => {
      const archivedSlice =
        target.kind === 'archived' ? conversationTurns.slice(target.index) : [];
      const activePromptStr = run ? (activePrompt || run.instruction || run.prompt || '').trim() : '';
      const activeChapterId = run
        ? run.resource?.resource_type === 'chapter'
          ? run.resource.resource_id
          : preRunChapterRevRef.current?.runId === run.id
            ? preRunChapterRevRef.current.chapterId
            : snapshot?.workspaceChanges?.find(
                (chg) => chg.resource_type === 'chapter' && chg.resource_id
              )?.resource_id
        : undefined;
      const activePreRev = run
        ? run.resource?.resource_type === 'chapter'
          ? run.resource.source_revision
          : preRunChapterRevRef.current?.runId === run.id &&
              preRunChapterRevRef.current.chapterId === activeChapterId
            ? preRunChapterRevRef.current.revision
            : null
        : null;
      const activeChanges = snapshot?.workspaceChanges ?? [];
      const activeCompleted = snapshot?.completedTools ?? [];
      const didToolWriteChapter = (tool: ToolCompletedPayload) => {
        const key = tool.tool_key ?? seenToolsRef.current.get(tool.invocation_id)?.key;
        if (key !== 'novel_chapters') return false;
        const summary = `${tool.result_summary ?? ''} ${tool.arguments_summary ?? ''}`;
        return /(保存|写入|修改|更新|定稿|创建|save|write|update|confirm|create)/i.test(summary);
      };
      const activeWriteTool = activeCompleted.some(didToolWriteChapter);

      const rewoundDescriptors = [
        ...archivedSlice.map((tItem) => ({
          prompt: tItem.prompt,
          chapterId: tItem.chapterId,
          preRev: tItem.preRunChapterRevision ?? null,
          createdAt: tItem.createdAt ?? null,
          changes: tItem.workspaceChanges ?? [],
          wroteChapter:
            (tItem.workspaceChanges ?? []).some(
              (c) => c.resource_type === 'chapter' && c.action === 'updated'
            ) || tItem.completedTools.some(didToolWriteChapter),
        })),
        ...(run
          ? [
              {
                prompt: activePromptStr,
                chapterId: activeChapterId,
                preRev: activePreRev,
                createdAt: run.created_at ?? null,
                changes: activeChanges,
                wroteChapter:
                  activeChanges.some(
                    (c) => c.resource_type === 'chapter' && c.action === 'updated'
                  ) || activeWriteTool,
              },
            ]
          : []),
      ];

      const restoredPrompt =
        target.kind === 'archived'
          ? (conversationTurns[target.index]?.prompt ?? '').trim()
          : activePromptStr;

      const updatedChangeChapterId = rewoundDescriptors
        .flatMap((item) => item.changes)
        .find((chg) => chg.resource_type === 'chapter' && chg.action === 'updated' && chg.resource_id)
        ?.resource_id;
      const firstChapterHolder = rewoundDescriptors.find(
        (item) => item.wroteChapter && item.chapterId
      );
      const targetChapterId = updatedChangeChapterId || firstChapterHolder?.chapterId || undefined;
      const matchedFirst = targetChapterId
        ? rewoundDescriptors.find((item) => item.chapterId === targetChapterId)
        : undefined;
      const hasChapterChanges = Boolean(
        targetChapterId && rewoundDescriptors.some((item) => item.wroteChapter)
      );

      return {
        restoredPrompt,
        hasChapterChanges,
        targetChapterId,
        preRev: matchedFirst?.preRev ?? null,
        targetCreatedAt: matchedFirst?.createdAt ?? null,
      };
    },
    [activePrompt, conversationTurns, run, snapshot?.completedTools, snapshot?.workspaceChanges]
  );

  const executeTurnRollback = useCallback(
    async (
      target: { kind: 'archived'; index: number } | { kind: 'active' },
      restoreChapter: boolean
    ) => {
      if (isRunActive || rollingBackTurn) return;
      const ctx = resolveRollbackContext(target);
      setRollingBackTurn(true);
      try {
        if (restoreChapter && ctx.targetChapterId) {
          const [latestChapterRes, versions] = await Promise.all([
            api.content.getChapterBody(ctx.targetChapterId),
            api.content.listChapterVersions(ctx.targetChapterId, 50),
          ]);
          const latestChapter = latestChapterRes.chapter;
          const sortedDesc = versions.toSorted(
            (a, b) => b.chapter_revision - a.chapter_revision
          );
          let targetVersion =
            ctx.preRev != null
              ? sortedDesc.find((v) => v.chapter_revision <= ctx.preRev!)
              : undefined;
          if (!targetVersion && ctx.targetCreatedAt) {
            const cutoff = Date.parse(ctx.targetCreatedAt);
            if (!Number.isNaN(cutoff)) {
              targetVersion = sortedDesc.find((v) => Date.parse(v.created_at) <= cutoff);
            }
          }
          if (!targetVersion) {
            toast.error('未找到该轮次执行前的可恢复章节版本');
            return;
          }
          if (latestChapter.revision !== targetVersion.chapter_revision) {
            const { chapter: updated, body } = await api.content.rollbackChapter(
              ctx.targetChapterId,
              latestChapter.revision,
              targetVersion.id,
              crypto.randomUUID()
            );
            props.onChapterRolledBack?.(updated, body);
            props.onRefreshWorkspace?.();
          }
        }

        if (target.kind === 'archived') {
          setConversationTurns((prev) => prev.slice(0, target.index));
        }
        state.clear();
        state.setError(null);
        seenToolsRef.current.clear();
        refreshedRunIdRef.current = null;
        preRunChapterRevRef.current = null;
        setActivePrompt('');

        const nextUrl = new URL(window.location.href);
        if (nextUrl.searchParams.has('agentRun')) {
          nextUrl.searchParams.delete('agentRun');
          window.history.replaceState(window.history.state, '', nextUrl);
        }

        if (ctx.restoredPrompt) {
          setInstruction(ctx.restoredPrompt);
          setDraftTouched(true);
        }
        setPendingRollbackTarget(null);
        toast.success(
          restoreChapter && ctx.targetChapterId
            ? '已回滚对话并恢复章节版本'
            : '已回滚到此轮，指令已填入输入框'
        );
        window.requestAnimationFrame(() => textareaRef.current?.focus());
      } catch (cause) {
        toast.error(safeErrorText(cause, t));
      } finally {
        setRollingBackTurn(false);
      }
    },
    [
      api,
      isRunActive,
      props,
      resolveRollbackContext,
      rollingBackTurn,
      state,
      t,
      toast,
    ]
  );

  useEffect(() => {
    seenToolsRef.current.clear();
  }, [run?.id]);

  useEffect(() => {
    if (!snapshot?.activeTools) return;
    for (const [id, tool] of snapshot.activeTools.entries()) {
      seenToolsRef.current.set(id, { key: tool.toolKey ?? tool.toolName, title: tool.toolTitle });
    }
  }, [snapshot?.activeTools]);

  useEffect(() => {
    if (!run?.id) {
      refreshedRunIdRef.current = null;
      return;
    }
    if (
      (activeRunStatus === 'succeeded' || activeRunStatus === 'completed') &&
      refreshedRunIdRef.current !== run.id
    ) {
      refreshedRunIdRef.current = run.id;
      onRefreshWorkspaceRef.current?.();
    }
  }, [run?.id, activeRunStatus]);

  const activeToolCount = snapshot?.activeTools.size ?? 0;
  const hasReasoningSummary = Boolean(snapshot?.reasoningSummary);

  const nodes = useMemo<WorkbenchNodeItem[]>(() => {
    const baseNodes = run?.nodes ?? [];
    const liveMap = snapshot?.nodeStates;
    const isRunTerminal = Boolean(activeRunStatus && terminalRun(activeRunStatus));
    const normalizeStatus = (raw: string) => {
      if (isRunTerminal && (raw === 'running' || raw === 'pending' || raw === 'ready')) {
        return activeRunStatus === 'succeeded'
          ? 'succeeded'
          : activeRunStatus === 'cancelled'
            ? 'cancelled'
            : 'failed';
      }
      return raw;
    };
    const inferPhase = (nodeStatus: string) =>
      nodeStatus === 'running'
        ? activeToolCount > 0
          ? 'act'
          : hasReasoningSummary
            ? 'think'
            : undefined
        : undefined;

    const merged: WorkbenchNodeItem[] = baseNodes.map((n) => {
      const live = liveMap?.get(n.id);
      const nextStatus = normalizeStatus(live?.status ?? n.status);
      return {
        id: n.id,
        node_key: n.node_key,
        role: n.role,
        definition_key: n.definition_key,
        model_id: n.model_id,
        model_used: n.model_used,
        reasoning_effort: n.reasoning_effort,
        service_tier: n.service_tier,
        input_tokens: n.input_tokens,
        output_tokens: n.output_tokens,
        cost_micros: n.cost_micros,
        rsi_rounds: n.rsi_rounds,
        rsi_scores: n.rsi_scores,
        status: nextStatus,
        phase: inferPhase(nextStatus),
      };
    });
    if (liveMap && merged.length === 0) {
      for (const live of liveMap.values()) {
        if (!merged.some((item) => item.id === live.node_id)) {
          const nextStatus = normalizeStatus(live.status);
          merged.push({
            id: live.node_id,
            node_key: merged.length === 0 ? 'root' : undefined,
            role: 'supervisor',
            definition_key: definition?.definition_key,
            model_id: selectedModel?.id ?? null,
            reasoning_effort: activeThinking,
            status: nextStatus,
            phase: inferPhase(nextStatus),
          });
        }
      }
    }
    return merged;
  }, [run?.nodes, snapshot?.nodeStates, activeRunStatus, activeToolCount, hasReasoningSummary, definition?.definition_key, selectedModel?.id, activeThinking]);

  const leadNode = useMemo(
    () => nodes.find((n) => n.node_key === 'root' || n.role === 'supervisor') ?? nodes[0] ?? null,
    [nodes]
  );

  const pendingQuestions = run?.pending_questions ?? [];
  const safeQuestionIdx = Math.min(activeQuestionTab, Math.max(0, pendingQuestions.length - 1));
  const currentQuestion = pendingQuestions[safeQuestionIdx] ?? null;
  const activeTools = snapshot ? Array.from(snapshot.activeTools.entries()) : [];
  const completedTools = snapshot?.completedTools ?? [];
  const guardDecisions = snapshot?.guardDecisions ?? [];
  const usage = snapshot?.usage;
  const totalSteps = completedTools.length + activeTools.length;
  const replyModelSpec = useMemo(() => {
    const matched = modelSpecs.find(
      (m) =>
        (usage?.model_used && (m.id === usage.model_used || m.upstreamName === usage.model_used || m.label === usage.model_used)) ||
        (leadNode?.model_used && (m.id === leadNode.model_used || m.upstreamName === leadNode.model_used || m.label === leadNode.model_used)) ||
        (leadNode?.model_id && m.id === leadNode.model_id)
    );
    return matched ?? selectedModel ?? null;
  }, [modelSpecs, usage?.model_used, leadNode?.model_used, leadNode?.model_id, selectedModel]);
  const activeContextWindow = replyModelSpec?.contextWindow;

  const resolveTelemetryModelLabel = useCallback(
    (modelUsed?: string | null): string | undefined => {
      if (!modelUsed) return undefined;
      const found = modelSpecs.find(
        (m) => m.id === modelUsed || m.upstreamName === modelUsed || m.label === modelUsed
      );
      if (found) return found.label;
      return /^[0-9a-f]{8}-/i.test(modelUsed) ? selectedModel?.label : modelUsed;
    },
    [modelSpecs, selectedModel?.label]
  );

  const resolveTelemetryNodeLabel = useCallback(
    (nodeKey?: string | null): string | undefined => {
      if (!nodeKey) return undefined;
      if (NODE_KEY_LABELS[nodeKey]) return NODE_KEY_LABELS[nodeKey];
      const matchedNode = nodes.find((n) => n.node_key === nodeKey);
      if (matchedNode) {
        return resolveNodeTitle(matchedNode, catalog.definitions, definition, 0);
      }
      const subMatch = /^sub_(.+?)_\d+_[0-9a-f]+$/i.exec(nodeKey);
      if (subMatch) {
        const defKey = subMatch[1];
        const defTitle = catalog.definitions.find((d) => d.definition_key === defKey)?.title;
        if (defTitle) return defTitle;
        if (SUBAGENT_DEF_LABELS[defKey]) return SUBAGENT_DEF_LABELS[defKey];
      }
      return nodeKey;
    },
    [nodes, catalog.definitions, definition]
  );

  useEffect(() => {
    if (!props.open || !autoFollowRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      const el = contentRef.current;
      if (!el || !autoFollowRef.current) return;
      el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [
    props.open,
    run?.id,
    isRunActive,
    snapshot?.lastSeq,
    snapshot?.textBuffer.length,
    snapshot?.timeline.length,
    conversationTurns.length,
  ]);

  const workbenchPanel = (
    <section
      ref={panel}
      hidden={!props.open}
      aria-hidden={!props.open || undefined}
      tabIndex={isDesktop ? undefined : -1}
      style={panelStyle}
      className={cn(
        isDesktop
          ? props.open
            ? cn(
                'relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-surface)] text-[var(--text-primary)] overflow-hidden select-text focus:outline-none',
                layoutPlacement === 'right'
                  ? 'order-3 shrink-0 border-l border-[var(--border-decorative)]'
                  : layoutPlacement === 'center'
                    ? 'order-2 flex-1'
                    : 'order-2 w-full flex-1'
              )
            : 'hidden'
          : 'relative z-10 flex w-full min-w-0 flex-col bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.28)] overflow-hidden select-text focus:outline-none max-h-[88dvh] rounded-t-2xl border-t border-x',
        shake && 'inklore-shake'
      )}
      role={isDesktop ? 'complementary' : 'dialog'}
      aria-modal={isDesktop ? undefined : 'true'}
      aria-labelledby='agent-workbench-title'
    >
      {isDesktop && layoutPlacement === 'right' ? (
        <div
          role='separator'
          aria-orientation='vertical'
          aria-label={t('workbench.resizeLabel')}
          aria-valuenow={drawerWidth}
          aria-valuemin={MIN_WORKBENCH_WIDTH}
          aria-valuemax={MAX_WORKBENCH_WIDTH}
          tabIndex={0}
          title={t('workbench.resizeTitle', drawerWidth, DEFAULT_WORKBENCH_WIDTH)}
          onPointerDown={handleSplitterPointerDown}
          onDoubleClick={handleSplitterDoubleClick}
          onKeyDown={handleSplitterKeyDown}
          className='group absolute -left-[4px] top-0 bottom-0 z-30 flex w-[8px] cursor-col-resize items-center justify-center select-none focus-visible:outline-none'
        >
          <span aria-hidden='true' className={cn('h-full w-[2px] transition-colors', isResizing ? 'bg-[var(--action-primary)]' : 'bg-transparent group-hover:bg-[var(--action-primary)] group-focus-visible:bg-[var(--action-primary)]')} />
        </div>
      ) : !isDesktop ? (
        <div onPointerDown={(e) => startSheetDrag(e, true)} className='flex items-center justify-center pt-2.5 pb-1 shrink-0 cursor-grab active:cursor-grabbing touch-none select-none'>
          <span aria-hidden='true' className='block w-[36px] h-[4px] rounded-full bg-[var(--border-decorative)]' />
        </div>
      ) : null}

      <header className={cn('relative flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 sm:px-4', isDesktop ? 'h-10' : 'h-11')}>
          <div className='flex min-w-0 items-center gap-2'>
            <AgentAvatarIcon
              definitionKey={definition?.definition_key ?? 'chief_orchestrator'}
              taskKinds={definition?.task_kinds}
              size={18}
              animated={isRunActive}
            />
            <h2 id='agent-workbench-title' className='truncate text-xs font-bold text-[var(--text-primary)]'>
              {t('agentWorkbench.title')}
            </h2>
            {(() => {
              if (!activeRunStatus) return null;
              const hasActiveSub = Boolean(
                snapshot?.timeline.some(
                  (item) =>
                    item.kind === 'subagent' &&
                    (item.status === 'running' ||
                      item.status === 'pending' ||
                      item.status === 'ready' ||
                      item.status === 'retry_wait')
                )
              );
              let badgeLabel = t(`agentState.${activeRunStatus}`);
              let badgeTone: 'primary' | 'warning' | 'danger' | 'neutral' = 'primary';
              let animateDot = isRunActive;

              if (isRunActive && state.connection === 'reconnecting') {
                badgeLabel = '重连事件流';
                badgeTone = 'warning';
              } else if (activeRunStatus === 'waiting_clarification') {
                badgeLabel = t('agentState.waiting_clarification');
                badgeTone = 'warning';
                animateDot = false;
              } else if (activeRunStatus === 'waiting_approval') {
                badgeLabel = t('agentState.waiting_approval');
                badgeTone = 'warning';
                animateDot = false;
              } else if (activeRunStatus === 'queued') {
                badgeLabel = t('agentState.queued');
                badgeTone = 'neutral';
              } else if (activeRunStatus === 'cancelling') {
                badgeLabel = t('agentState.cancelling');
                badgeTone = 'warning';
              } else if (isRunActive) {
                if (hasActiveSub) badgeLabel = '子代理执行中';
                else if (activeTools.length > 0) badgeLabel = '调用工具中';
                else if (snapshot?.textBuffer) badgeLabel = '生成正文中';
                else if (leadNode?.phase === 'observe') badgeLabel = '整理结果中';
                else badgeLabel = '思考中';
                badgeTone = 'primary';
              } else if (activeRunStatus === 'failed') {
                badgeLabel = t('agentState.failed');
                badgeTone = 'danger';
                animateDot = false;
              } else if (activeRunStatus === 'cancelled') {
                badgeLabel = t('agentState.cancelled');
                badgeTone = 'neutral';
                animateDot = false;
              } else {
                return null;
              }

              const toneClasses =
                badgeTone === 'danger'
                  ? 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                  : badgeTone === 'warning'
                    ? 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
                    : badgeTone === 'neutral'
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      : 'bg-[var(--action-primary)]/10 text-[var(--action-primary)]';
              const dotClasses =
                badgeTone === 'danger'
                  ? 'bg-[var(--status-danger)]'
                  : badgeTone === 'warning'
                    ? 'bg-[var(--status-warning)]'
                    : badgeTone === 'neutral'
                      ? 'bg-[var(--text-muted)]'
                      : 'bg-[var(--action-primary)]';

              return (
                <span
                  data-testid='workbench-run-status-pill'
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                    toneClasses
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', dotClasses, animateDot && 'animate-pulse')} />
                  <span>{badgeLabel}</span>
                </span>
              );
            })()}
          </div>
          <div className='flex items-center gap-0.5'>
            <Button
              type='button'
              variant='ghost'
              size='icon'
              disabled={isRunActive || (!run && conversationTurns.length === 0 && !instruction.trim())}
              onClick={startNewSession}
              aria-label='新建会话'
              title='新建空白会话'
            >
              <SquarePen size={14} />
            </Button>
            {isDesktop && props.onToggleFullWidth ? (
              <Button
                type='button'
                variant={props.isFullWidth ? 'secondary' : 'ghost'}
                size='icon'
                onClick={props.onToggleFullWidth}
                aria-label={props.isFullWidth ? '退出全页展开' : '全页展开工作台'}
                title={props.isFullWidth ? '退出全页展开' : '全页展开工作台'}
              >
                {props.isFullWidth ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </Button>
            ) : null}
            <Button
              ref={historyToggleRef}
              type='button'
              variant={historyMenuOpen ? 'secondary' : 'ghost'}
              size='icon'
              onClick={() => {
                const next = !historyMenuOpen;
                setHistoryMenuOpen(next);
                if (next) void restoreHistory();
              }}
              aria-label='历史会话切换'
              title='切换历史会话'
            >
              <History size={14} />
            </Button>
            <Button type='button' variant='ghost' size='icon' onClick={() => openSettings('layout')} aria-label='工作台设置' title='工作台设置与模型偏好'>
              <Settings size={14} />
            </Button>
            <Button type='button' variant='ghost' size='icon' onClick={attemptClose} aria-label={t('common.close')}>
              <X size={14} />
            </Button>
          </div>
          {historyMenuOpen ? (
            <div
              ref={historyPopoverRef}
              className='absolute right-3 top-11 z-40 w-76 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 p-2 shadow-xl backdrop-blur-md space-y-1.5'
            >
              <div className='flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)]'>
                <span>最近会话记录</span>
                <button
                  type='button'
                  disabled={isRunActive}
                  onClick={startNewSession}
                  className='inline-flex items-center gap-1 text-[var(--action-primary)] hover:underline disabled:opacity-45 cursor-pointer'
                >
                  <SquarePen size={11} aria-hidden='true' />
                  <span>新建会话</span>
                </button>
              </div>
              <div className='max-h-60 overflow-y-auto space-y-0.5'>
                {history.length === 0 ? (
                  <p className='px-2 py-4 text-center text-[11px] text-[var(--text-muted)]'>
                    {historyChecked ? '暂无历史运行会话' : '正在加载历史会话...'}
                  </p>
                ) : (
                  history.slice(0, 12).map((item) => {
                    const isSuccess = item.status === 'succeeded' || item.status === 'completed';
                    const isFailed = item.status === 'failed' || item.status === 'cancelled';
                    const timeStr = (() => {
                      const ts = Date.parse(item.created_at);
                      if (!Number.isFinite(ts)) return '';
                      return new Date(ts).toLocaleString('zh-CN', {
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                    })();
                    return (
                      <button
                        key={item.id}
                        type='button'
                        onClick={() => {
                          setHistoryMenuOpen(false);
                          void state.refresh(item.id).catch(() => {});
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11.5px] transition-colors cursor-pointer',
                          run?.id === item.id
                            ? 'bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold'
                            : 'hover:bg-[var(--bg-subtle)]/75 text-[var(--text-primary)]'
                        )}
                      >
                        <span className='flex min-w-0 items-center gap-2'>
                          <span
                            className={cn(
                              'h-1.5 w-1.5 shrink-0 rounded-full',
                              isSuccess
                                ? 'bg-[var(--status-success)]'
                                : isFailed
                                  ? 'bg-[var(--status-danger)]'
                                  : 'bg-[var(--status-warning)] animate-pulse'
                            )}
                          />
                          <span className='min-w-0'>
                            <span className='block truncate font-medium'>{taskKindLabel(item.task_kind)}</span>
                            {timeStr ? (
                              <span className='block font-mono text-[10px] text-[var(--text-muted)]'>
                                {timeStr}
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <span className='shrink-0 text-[10px] font-medium text-[var(--text-muted)]'>
                          {t(`agentState.${item.status}`)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          ) : null}
        </header>

        {confirmingDiscard ? (
          <div role='alert' className='flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--status-warning)]/40 bg-[var(--bg-subtle)] px-4 py-2.5'>
            <div className='flex items-center gap-2 text-xs text-[var(--text-primary)]'>
              <AlertTriangle className='h-4 w-4 text-[var(--status-warning)]' />
              <span>{t('ui.unsavedTitle')}</span>
            </div>
            <div className='flex items-center gap-2'>
              <Button type='button' variant='outline' size='sm' onClick={cancelDiscard}>{t('ui.unsavedKeepEditing')}</Button>
              <Button type='button' variant='danger' size='sm' onClick={confirmDiscard}>{t('ui.unsavedDiscard')}</Button>
            </div>
          </div>
        ) : null}

        {offline ||
        state.denied ||
        state.error != null ||
        (isRunActive && (state.connection === 'reconnecting' || state.stale)) ? (
          <div className='shrink-0 space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-4 py-2'>
            {offline ? (
              <p className='rounded-lg bg-[var(--status-warning-bg)] px-3 py-1.5 text-xs text-[var(--status-warning)]' role='status'>
                {t('agentWorkbench.offline')}
              </p>
            ) : null}
            {state.denied ? (
              <p className='rounded-lg bg-[var(--status-danger-bg)] px-3 py-1.5 text-xs text-[var(--status-danger)]' role='alert'>
                {t('agentQuestion.denied')}
              </p>
            ) : null}
            {state.error != null ? (
              <ErrorPresenter
                error={state.error}
                variant='inline'
                onRetry={
                  run || state.restoreId
                    ? () => {
                        state.reconnectStream();
                        void state.refresh().catch(() => {});
                      }
                    : undefined
                }
              />
            ) : null}
            {isRunActive && !offline && state.error == null && (state.connection === 'reconnecting' || state.stale) ? (
              <div
                role='status'
                className='flex items-center justify-between gap-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-bg)] px-3 py-1.5 text-[11.5px] text-[var(--status-warning)]'
              >
                <span>
                  {state.connection === 'reconnecting'
                    ? '实时事件流连接中断，正在尝试重新连接…'
                    : '运行状态可能已更新，建议刷新同步最新进度。'}
                </span>
                <button
                  type='button'
                  onClick={() => {
                    state.reconnectStream();
                    void state.refresh().catch(() => {});
                  }}
                  className='shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold underline-offset-2 hover:underline cursor-pointer'
                >
                  立即重连
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          ref={contentRef}
          onPointerDown={(e) => startSheetDrag(e, false)}
          onScroll={(e) => {
            const el = e.currentTarget;
            const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            if (distanceFromBottom > 64) {
              autoFollowRef.current = false;
              setShowScrollBottom((prev) => (prev ? prev : true));
            } else if (distanceFromBottom <= 32) {
              autoFollowRef.current = true;
              setShowScrollBottom((prev) => (prev ? false : prev));
            }
          }}
          className='relative flex-1 overflow-y-auto px-4 py-4'
        >
          <div className={cn('w-full space-y-4', isWideContainer && 'mx-auto max-w-[820px]')}>
          {state.restoring ? <p className='text-xs text-[var(--text-secondary)]' role='status'>{t('agentQuestion.restoring')}</p> : null}
          {props.modelsError != null ? <ErrorPresenter error={props.modelsError} variant='inline' /> : null}
          {noModelsAvailable ? (
            <div role='alert' className='flex items-start gap-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]'>
              <AlertTriangle size={14} className='mt-0.5 shrink-0' aria-hidden='true' />
              <span>{t('agentWorkbench.noModelsBlocked')}</span>
            </div>
          ) : null}
          {selectionInvalid ? (
            <div role='alert' className='flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]'>
              <AlertTriangle size={14} className='mt-0.5 shrink-0' aria-hidden='true' />
              <span>{t('agentWorkbench.modelSelectionInvalid')}</span>
            </div>
          ) : null}
          {catalogError != null ? <ErrorPresenter error={catalogError} variant='inline' onRetry={() => void loadCatalog()} /> : null}

          {!run && !state.denied && !state.restoring && recoveringCreate ? (
            <section className='space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs'>
              <p className='text-[var(--text-secondary)]'>{t('agentQuestion.restoreCreate')}</p>
              <div className='flex flex-wrap gap-2'>
                <Button size='sm' variant='outline' disabled={offline} onClick={() => void restoreHistory()}>{t('common.refresh')}</Button>
                {history.map((item) => (
                  <Button key={item.id} size='sm' variant='outline' onClick={() => void state.refresh(item.id).then((v) => { if (v) clearCreatePointer(); }).catch(() => {})}>
                    {t('agentQuestion.resume', item.id, t(`agentState.${item.status}`))}
                  </Button>
                ))}
                <Button size='sm' variant='outline' disabled={!historyChecked || offline} onClick={() => { createIntent.current = null; setUncertain(false); state.setError(null); clearCreatePointer(); }}>
                  {t('agentQuestion.abandonCreate')}
                </Button>
              </div>
            </section>
          ) : null}

          {conversationTurns.map((turn, turnIdx) => {
            const turnFail = turn.status === 'failed' ? describeRunFailure(turn.errorCode, t) : null;
            const isConfirmingRollback =
              pendingRollbackTarget?.kind === 'archived' && pendingRollbackTarget.index === turnIdx;
            const rollbackMeta = isConfirmingRollback
              ? resolveRollbackContext({ kind: 'archived', index: turnIdx })
              : null;
            return (
              <div key={turn.id} className='space-y-3 border-b border-[var(--border-subtle)]/70 pb-4 opacity-85'>
                {turn.prompt ? (
                  <UserPromptBubble
                    prompt={turn.prompt}
                    disabled={isRunActive}
                    rollingBack={rollingBackTurn}
                    isConfirming={isConfirmingRollback}
                    hasChapterChanges={Boolean(rollbackMeta?.hasChapterChanges)}
                    chapterNotice='检测到该轮次及之后包含章节内容改动，请选择回滚方式：'
                    onToggleConfirm={() =>
                      setPendingRollbackTarget(
                        isConfirmingRollback ? null : { kind: 'archived', index: turnIdx }
                      )
                    }
                    onCancelConfirm={() => setPendingRollbackTarget(null)}
                    onRollback={(restoreChapter) =>
                      void executeTurnRollback({ kind: 'archived', index: turnIdx }, restoreChapter)
                    }
                  />
                ) : null}
                <div className='space-y-2 pt-1 text-xs'>
                  <div className='flex items-center justify-between gap-2'>
                    <span className='flex items-center gap-1.5 font-semibold text-[var(--text-primary)]'>
                      {renderNodeRoleIcon(
                        turn.nodes[0] ?? {
                          definition_key: definition?.definition_key,
                          role: 'supervisor',
                          task_kinds: definition?.task_kinds,
                        },
                        18
                      )}
                      <span>{turn.workflowTitle}</span>
                    </span>
                    <Badge size='sm' variant={turn.status === 'succeeded' || turn.status === 'completed' ? 'success' : 'danger'}>
                      {t(`agentState.${turn.status}`)}
                    </Badge>
                  </div>
                  <RunChronologicalStream
                    timeline={turn.timeline ?? []}
                    guardDecisions={turn.guardDecisions ?? []}
                    nodes={turn.nodes}
                    definitions={catalog.definitions}
                    leadDefinition={definition}
                    leadNodeId={turn.nodes.find((n) => n.node_key === 'root' || n.role === 'supervisor')?.id ?? turn.nodes[0]?.id}
                    modelSpecs={modelSpecs}
                    selectedModel={turn.modelSpec ?? selectedModel}
                    artifacts={turn.artifacts}
                    animPack={prefs.animPack}
                    isRunActive={false}
                    fallbackReasoningSummary={turn.reasoningSummary}
                    fallbackCompletedTools={turn.completedTools}
                    resolveToolLabel={resolveToolLabel}
                    resolveNodeTitle={resolveNodeTitle}
                    resolveNodePhaseText={resolveNodePhaseText}
                    formatGuardDecision={(verdict, confidencePct) =>
                      t('agentWorkbench.guardDecision', verdict, confidencePct)
                    }
                    onNavigateRelation={(relId) =>
                      props.onNavigateSyncedResource?.({
                        novel_id: props.novelId,
                        resource_type: 'relation',
                        resource_id: relId,
                        action: 'updated',
                      })
                    }
                  />
                  {turn.textBuffer ? (
                    <div className='space-y-2 pt-0.5'>
                      <div className='max-h-56 overflow-auto'>
                        <MarkdownPreview
                          content={turn.textBuffer}
                          className='text-xs leading-relaxed text-[var(--text-secondary)] [&_p]:mb-1.5 [&_p:last-child]:mb-0'
                        />
                      </div>
                      <ReplyFooterBar
                        modelSpec={turn.modelSpec ?? selectedModel}
                        modelFallbackLabel={resolveTelemetryModelLabel(turn.usage?.model_used)}
                        usage={turn.usage}
                        llmRounds={turn.llmRounds}
                        fallbackNodes={turn.nodes}
                        firstEventOccurredAt={turn.firstEventOccurredAt}
                        firstTextOccurredAt={turn.firstTextOccurredAt}
                        lastEventOccurredAt={turn.lastEventOccurredAt}
                        terminalDurationMs={turn.terminalDurationMs}
                      />
                    </div>
                  ) : (
                    <RunTelemetryStrip
                      usage={turn.usage}
                      usageRounds={turn.usageRounds}
                      llmRounds={turn.llmRounds}
                      latestInputTokens={turn.latestInputTokens}
                      totalSteps={turn.completedTools.length}
                      contextWindow={turn.contextWindow}
                      isRunning={false}
                      firstEventOccurredAt={turn.firstEventOccurredAt}
                      firstTextOccurredAt={turn.firstTextOccurredAt}
                      lastEventOccurredAt={turn.lastEventOccurredAt}
                      terminalDurationMs={turn.terminalDurationMs}
                      resolveModelLabel={resolveTelemetryModelLabel}
                      resolveNodeLabel={resolveTelemetryNodeLabel}
                      fallbackNodes={turn.nodes}
                    />
                  )}
                  {turnFail ? (
                    <div className='rounded-lg bg-[var(--status-danger-bg)]/80 px-2.5 py-1.5 text-[11px] text-[var(--status-danger)]'>
                      {turnFail.title}：{turnFail.hint}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}

          {!run && !state.denied && !state.restoring && !recoveringCreate && conversationTurns.length === 0 ? (
            <div className='flex flex-col items-center justify-center gap-4 py-10 text-center'>
              <AgentAvatarIcon definitionKey='chief_orchestrator' size={42} animated />
              <div className='space-y-1 max-w-sm'>
                <div className='text-sm font-bold text-[var(--text-primary)]'>墨境编辑部已就绪</div>
                <p className='text-xs leading-relaxed text-[var(--text-muted)]'>
                  总控编排官将按需调度专职子代理，输入 <span className='font-mono text-[var(--action-primary)]'>@</span> 可单轮点名特定助手
                </p>
              </div>
              {catalogLoading ? (
                <p className='text-xs text-[var(--text-muted)]'>{t('agentWorkbench.loadingCatalog')}</p>
              ) : catalogReady && (catalog.definitions.length === 0 || catalog.policies.length === 0) ? (
                <p className='text-xs text-[var(--text-muted)]'>{t('agentQuestion.emptyPolicies')}</p>
              ) : catalogReady && legalKinds.length === 0 ? (
                <p className='text-xs text-[var(--text-muted)]'>
                  {!hasChapterResource ? t('agentWorkbench.needChapterForTask') : t('agentWorkbench.unsupportedTask')}
                </p>
              ) : (
                <div className='grid w-full max-w-md grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 text-left'>
                  {(hasChapterResource
                    ? [
                        '梳理当前章节涉及的人物与关系脉络',
                        '核查本章设定与前文事实是否一致',
                        '紧接当前剧情起草下一段冲突场景',
                        '分析本章节奏张力并提出润色建议',
                      ]
                    : [
                        '梳理全书核心人物关系网与缺漏连线',
                        '构思下一卷的主线冲突与分章大纲',
                        '设定主角或核心反派的完整档案卡',
                        '检查现有世界观词条并补全因果链条',
                      ]
                  ).map((promptSample) => (
                    <button
                      key={promptSample}
                      type='button'
                      onClick={() => {
                        setInstruction(promptSample);
                        setDraftTouched(true);
                        window.requestAnimationFrame(() => textareaRef.current?.focus());
                      }}
                      className='rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-paper)]/75 px-3 py-2 text-[11.5px] leading-snug text-[var(--text-secondary)] transition-colors hover:border-[var(--action-primary)]/40 hover:bg-[var(--bg-paper)] hover:text-[var(--text-primary)] cursor-pointer'
                    >
                      {promptSample}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {run ? (
            <div className='space-y-3.5'>
              {scopeUnknown || (sourceUnavailable && !sourceHash) ? (
                <div role='alert' className='flex items-center justify-between gap-2 rounded-lg bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]'>
                  <span>{t('agentQuestion.sourceUnavailable')}</span>
                  <Button size='sm' variant='outline' disabled={offline} onClick={() => setSourceRefresh((v) => v + 1)}>{t('common.refresh')}</Button>
                </div>
              ) : null}

              {(() => {
                const displayPrompt = (activePrompt || run.instruction || run.prompt || '').trim();
                if (!displayPrompt) return null;
                const isConfirmingRollback = pendingRollbackTarget?.kind === 'active';
                const rollbackMeta = isConfirmingRollback
                  ? resolveRollbackContext({ kind: 'active' })
                  : null;
                return (
                  <UserPromptBubble
                    prompt={displayPrompt}
                    disabled={isRunActive}
                    rollingBack={rollingBackTurn}
                    isConfirming={isConfirmingRollback}
                    hasChapterChanges={Boolean(rollbackMeta?.hasChapterChanges)}
                    chapterNotice='检测到该轮次包含章节内容改动，请选择回滚方式：'
                    onToggleConfirm={() =>
                      setPendingRollbackTarget(
                        isConfirmingRollback ? null : { kind: 'active' }
                      )
                    }
                    onCancelConfirm={() => setPendingRollbackTarget(null)}
                    onRollback={(restoreChapter) =>
                      void executeTurnRollback({ kind: 'active' }, restoreChapter)
                    }
                  />
                );
              })()}

              <div className='space-y-2.5 pt-0.5'>
                {/* Lead Agent Header - blended into conversation flow */}
                <div className='flex items-center justify-between gap-2'>
                  <div className='flex min-w-0 items-center gap-2'>
                    <AgentAvatarIcon
                      definitionKey={leadNode?.definition_key ?? definition?.definition_key}
                      taskKinds={definition?.task_kinds}
                      role={leadNode?.role ?? 'supervisor'}
                      nodeKey={leadNode?.node_key}
                      size={24}
                      animated={isRunActive}
                    />
                    <div className='min-w-0'>
                      <div className='flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]'>
                        <span className='truncate'>
                          {leadNode
                            ? resolveNodeTitle(leadNode, catalog.definitions, definition, 0)
                            : definition?.title || '主控代理'}
                        </span>
                        <span className='shrink-0 rounded-full bg-[var(--action-primary)]/12 px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--action-primary)]'>
                          主控
                        </span>
                      </div>
                      <div className={cn('flex items-center gap-1 text-[10.5px]', isRunActive ? 'font-semibold ink-shimmer-text' : 'text-[var(--text-muted)]')}>
                        {isRunActive ? (() => {
                          let leadMotionKind: MotionIconKind = 'orbit';
                          if (activeRunStatus === 'queued' || leadNode?.status === 'pending' || leadNode?.status === 'ready') {
                            leadMotionKind = 'queued';
                          } else if (activeRunStatus === 'waiting_approval' || activeRunStatus === 'waiting_clarification') {
                            leadMotionKind = 'clarify';
                          } else if (activeRunStatus === 'cancelling') {
                            leadMotionKind = 'delete';
                          } else if (leadNode?.status === 'retry_wait') {
                            leadMotionKind = 'retry';
                          } else if (activeTools.length > 0) {
                            const headTool = activeTools[0][1];
                            leadMotionKind = resolveToolMotionKind(
                              headTool.toolKey ?? headTool.toolName,
                              resolveActionFromPreviews(headTool.argumentsPreview)
                            );
                          } else if (snapshot?.textBuffer) {
                            leadMotionKind = 'nib';
                          } else if (leadNode?.phase === 'think') {
                            leadMotionKind = 'think';
                          } else if (leadNode?.phase === 'observe') {
                            leadMotionKind = 'observe';
                          }
                          return <AgentMotionIcon kind={leadMotionKind} pack={prefs.animPack} />;
                        })() : activeRunStatus === 'failed' || activeRunStatus === 'cancelled' || leadNode?.status === 'failed' ? (
                          <AlertTriangle size={11} className='shrink-0 text-[var(--status-danger)]' aria-hidden='true' />
                        ) : activeRunStatus === 'succeeded' || activeRunStatus === 'completed' || leadNode?.status === 'succeeded' ? (
                          <CheckCircle2 size={11} className='shrink-0 text-[var(--status-success)]' aria-hidden='true' />
                        ) : null}
                        <span className='truncate'>
                          {!isRunActive && activeRunStatus
                            ? t(`agentState.${activeRunStatus}`)
                            : leadNode
                              ? resolveNodePhaseText(leadNode.status, leadNode.phase)
                              : activeRunStatus
                                ? t(`agentState.${activeRunStatus}`)
                                : '就绪'}
                          {catalog.workflows.find((w) => w.id === (run.workflow_id || workflowId))
                            ? ` · ${catalog.workflows.find((w) => w.id === (run.workflow_id || workflowId))!.title}`
                            : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {isRunActive ? (
                  <div className='ink-sweep-track'><div className='ink-sweep-bar' /></div>
                ) : null}

                <div className='space-y-2.5'>
                  {/* Chronological Reasoning, Tools & Subagents Stream */}
                  <RunChronologicalStream
                    timeline={snapshot?.timeline ?? []}
                    guardDecisions={guardDecisions}
                    nodes={nodes}
                    definitions={catalog.definitions}
                    leadDefinition={definition}
                    leadNodeId={leadNode?.id}
                    modelSpecs={modelSpecs}
                    selectedModel={selectedModel}
                    artifacts={artifacts}
                    seenTools={seenToolsRef.current}
                    animPack={prefs.animPack}
                    isRunActive={isRunActive}
                    fallbackReasoningSummary={snapshot?.reasoningSummary ?? ''}
                    fallbackActiveTools={activeTools}
                    fallbackCompletedTools={completedTools}
                    resolveToolLabel={resolveToolLabel}
                    resolveNodeTitle={resolveNodeTitle}
                    resolveNodePhaseText={resolveNodePhaseText}
                    formatGuardDecision={(verdict, confidencePct) =>
                      t('agentWorkbench.guardDecision', verdict, confidencePct)
                    }
                    onNavigateRelation={(relId) =>
                      props.onNavigateSyncedResource?.({
                        novel_id: props.novelId,
                        resource_type: 'relation',
                        resource_id: relId,
                        action: 'updated',
                      })
                    }
                  />

                  {snapshot?.workspaceChanges && snapshot.workspaceChanges.length > 0 ? (
                    <div className='flex flex-wrap items-center gap-1.5 pt-0.5'>
                      {snapshot.workspaceChanges.slice(-8).map((chg, idx) => {
                        const actionLabel =
                          chg.action === 'created'
                            ? 'AI 新建'
                            : chg.action === 'deleted'
                              ? 'AI 删除'
                              : chg.action === 'renamed'
                                ? 'AI 重命名'
                                : 'AI 更新';
                        const targetLabel = chg.title || chg.resource_type;
                        const canNavigate = chg.action !== 'deleted' && Boolean(props.onNavigateSyncedResource);
                        return (
                          <button
                            key={`${chg.resource_type}-${chg.resource_id ?? idx}-${idx}`}
                            type='button'
                            disabled={!canNavigate}
                            onClick={() => props.onNavigateSyncedResource?.(chg)}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full border border-[var(--action-primary)]/30 bg-[var(--action-primary)]/8 px-2.5 py-0.5 text-[11px] font-medium text-[var(--action-primary)] transition-colors',
                              canNavigate ? 'hover:bg-[var(--action-primary)]/15 cursor-pointer' : 'opacity-75 cursor-default'
                            )}
                          >
                            <span className='h-1.5 w-1.5 rounded-full bg-[var(--action-primary)]' />
                            <span>{actionLabel}</span>
                            <span className='max-w-[200px] truncate text-[var(--text-primary)]'>{targetLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {/* Streamed Prose Response (Markdown rendered) */}
                  {snapshot?.textBuffer ? (
                    <div className='pt-1 space-y-1.5'>
                      <MarkdownPreview
                        content={snapshot.textBuffer}
                        className='text-[13px] leading-relaxed text-[var(--text-primary)] [&_p]:mb-2 [&_p:last-child]:mb-0 [&_ul]:my-1.5 [&_ol]:my-1.5'
                      />
                      {isRunActive ? (
                        <span className='mt-1 inline-block h-4 w-0.5 animate-pulse bg-[var(--accent-gold)] align-middle' />
                      ) : (
                        <ReplyFooterBar
                          modelSpec={replyModelSpec}
                          modelFallbackLabel={resolveTelemetryModelLabel(usage?.model_used)}
                          usage={usage}
                          llmRounds={snapshot?.llmRounds}
                          fallbackNodes={nodes}
                          firstEventOccurredAt={snapshot?.firstEventOccurredAt}
                          firstTextOccurredAt={snapshot?.firstTextOccurredAt}
                          lastEventOccurredAt={snapshot?.lastEventOccurredAt}
                          terminalDurationMs={snapshot?.terminalDurationMs}
                          runCreatedAt={run?.created_at}
                        />
                      )}
                    </div>
                  ) : null}

                  {/* Run Failure Diagnostic Card */}
                  {activeRunStatus === 'failed' ? (() => {
                    const effectiveErrorCode = run.error_code || snapshot?.failureCode || undefined;
                    const failInfo = describeRunFailure(effectiveErrorCode, t);
                    const failedSubNotes = (snapshot?.timeline ?? [])
                      .filter(
                        (item): item is Extract<NonNullable<typeof snapshot>['timeline'][number], { kind: 'subagent' }> =>
                          item.kind === 'subagent' &&
                          (item.status === 'failed' || Boolean(item.errorCode || item.errorMessage))
                      )
                      .map((sub) => ({
                        title: sub.agentTitle || sub.agentKey || '子代理',
                        code: sub.errorCode,
                        message: sub.errorMessage,
                      }));
                    const retryText = activePrompt || run.instruction || run.prompt || '';
                    return (
                      <div role='alert' className='space-y-2 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] p-3 text-xs'>
                        <div className='flex items-start justify-between gap-2'>
                          <div className='flex items-start gap-2 text-[var(--status-danger)]'>
                            <AlertTriangle size={15} className='mt-0.5 shrink-0' aria-hidden='true' />
                            <div>
                              <div className='font-bold'>{failInfo.title}</div>
                              <p className='mt-0.5 text-[11.5px] leading-relaxed opacity-90'>
                                {snapshot?.failureMessage || failInfo.hint}
                              </p>
                              {failedSubNotes.length > 0 ? (
                                <ul className='mt-1.5 space-y-0.5 text-[11px] text-[var(--text-secondary)]'>
                                  {failedSubNotes.map((item, idx) => (
                                    <li key={idx}>
                                      · {item.title}：{item.message || item.code || '执行中断'}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </div>
                          </div>
                          {failInfo.badge || effectiveErrorCode ? (
                            <span
                              title={effectiveErrorCode || undefined}
                              className='shrink-0 rounded-full border border-[var(--status-danger)]/25 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-danger)]'
                            >
                              {failInfo.badge || effectiveErrorCode}
                            </span>
                          ) : null}
                        </div>
                        {retryText ? (
                          <div className='flex justify-end'>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              icon={<RotateCcw size={12} />}
                              disabled={offline || creating}
                              onClick={() => void executeSubmit(retryText)}
                            >
                              {t('agentWorkbench.failure.retryButton')}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })() : null}
                </div>
              </div>

              {pendingQuestions.length > 0 && currentQuestion ? (
                <div className='ink-inline-hitl'>
                  {pendingQuestions.length > 1 ? (
                    <div className='ink-hitl-tabs'>
                      {pendingQuestions.map((q, idx) => (
                        <button key={q.id} type='button' className={`ink-hitl-tab ${idx === safeQuestionIdx ? 'active' : ''}`} onClick={() => setActiveQuestionTab(idx)}>
                          <span>{`问题 ${idx + 1}`}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <QuestionCard
                    key={currentQuestion.id}
                    question={currentQuestion}
                    disabled={offline || (activeRunStatus ?? run.status) !== 'waiting_clarification'}
                    sourceChanged={currentQuestion.source_revision !== activeResourceRevision}
                    onRefresh={() => state.refresh()}
                    onAnswered={() => {
                      autoFollowRef.current = true;
                      setShowScrollBottom(false);
                      if (state.connection !== 'open' || state.stale) {
                        state.reconnectStream();
                      }
                    }}
                    onDenied={state.handleError}
                    renderMarkdown={(content) => (
                      <MarkdownPreview content={content} className='text-[13px] leading-relaxed' />
                    )}
                  />
                </div>
              ) : null}

              {run.status === 'waiting_approval' ? (
                <div className='ink-inline-hitl'>
                  <RunApprovals
                    runId={run.id}
                    runRevision={run.revision}
                    sourceRevision={activeResourceRevision}
                    disabled={offline}
                    onRefresh={() => state.refresh()}
                    onDenied={state.handleError}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          </div>
          {showScrollBottom ? (
            <div className='sticky bottom-2 z-20 flex justify-center pointer-events-none'>
              <button
                type='button'
                onClick={() => {
                  autoFollowRef.current = true;
                  setShowScrollBottom(false);
                  contentRef.current?.scrollTo({
                    top: contentRef.current.scrollHeight,
                    behavior: 'smooth',
                  });
                }}
                className='pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[var(--border-decorative)] bg-[var(--bg-surface)]/92 px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] shadow-md backdrop-blur-md transition-colors hover:text-[var(--text-primary)] cursor-pointer'
              >
                <ArrowDown size={11} aria-hidden='true' />
                <span>回到底部</span>
              </button>
            </div>
          ) : null}
        </div>

        <div className={cn(
          'shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 sm:px-3.5 sm:py-2.5',
          !isDesktop && 'pb-[max(0.625rem,env(safe-area-inset-bottom))]'
        )}>
          <form
            onSubmit={submit}
            className={cn(
              'relative flex w-full flex-col rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] shadow-[0_4px_18px_-8px_rgba(20,25,21,0.10)] transition-colors focus-within:border-[var(--action-primary)] focus-within:ring-2 focus-within:ring-[var(--focus-ring)]/20',
              isWideContainer && 'mx-auto max-w-[820px]'
            )}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && ime.shouldBlockKeyAction(event)) { event.preventDefault(); event.stopPropagation(); }
            }}
          >
            {mentionMenuOpen && !isRunActive ? (
              <div
                role='listbox'
                aria-label='点名专职子代理'
                className='absolute bottom-full left-0 right-0 z-40 mb-1.5 overflow-hidden rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 shadow-lg backdrop-blur-md'
              >
                <div className='flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-[10.5px] font-semibold text-[var(--text-muted)]'>
                  <span>点名专职子代理（仅本次生效，发送后自动回到编排）</span>
                  {mentionQuery ? (
                    <span className='font-mono text-[var(--action-primary)]'>@{mentionQuery}</span>
                  ) : null}
                </div>
                {filteredMentionCandidates.length > 0 ? (
                  <div className='max-h-52 overflow-y-auto p-1'>
                    {filteredMentionCandidates.map((item, idx) => {
                      const active = idx === mentionActiveIdx;
                      return (
                        <button
                          key={item.id}
                          type='button'
                          role='option'
                          aria-selected={active}
                          onMouseEnter={() => setMentionActiveIdx(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            selectMentionCandidate(item);
                          }}
                          className={cn(
                            'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer',
                            active
                              ? 'bg-[var(--action-primary)]/10 text-[var(--text-primary)]'
                              : 'hover:bg-[var(--bg-subtle)]/65 text-[var(--text-primary)]'
                          )}
                        >
                          <AgentAvatarIcon
                            definitionKey={item.definition_key}
                            taskKinds={item.task_kinds}
                            role={item.node_role}
                            size={20}
                            animated={false}
                          />
                          <span className='min-w-0 flex-1'>
                            <span className='block truncate text-[12px] font-semibold'>
                              {item.title}
                            </span>
                            <span className='block truncate text-[10.5px] text-[var(--text-muted)]'>
                              {resolveAgentSpecialty(item)}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className='px-3 py-3 text-center text-[11px] text-[var(--text-muted)]'>
                    未找到匹配的子代理
                  </div>
                )}
              </div>
            ) : null}
            <input
              ref={imageInputRef}
              type='file'
              accept='image/png,image/jpeg,image/webp,image/gif'
              multiple
              className='hidden'
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length > 0) void appendImageFiles(files);
              }}
            />
            <div className='px-3 pt-2 pb-1'>
              {props.initialSelection ? (
                <div className='mb-1.5 flex items-center gap-2 text-[10.5px] text-[var(--action-primary)]'>
                  <span className='rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 font-semibold'>{t('agentWorkbench.selectionCount', Array.from(props.initialSelection.text).length)}</span>
                  <span className='font-mono tabular-nums text-[var(--text-muted)]'>{props.initialSelection.startOffset}–{props.initialSelection.endOffset}</span>
                </div>
              ) : null}
              {attachedImages.length > 0 ? (
                <div className='mb-2 flex flex-wrap gap-1.5'>
                  {attachedImages.map((img) => (
                    <div
                      key={img.id}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg border px-1.5 py-1 text-[11px]',
                        visionMismatch
                          ? 'border-[var(--status-danger)]/50 bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-primary)]'
                      )}
                    >
                      <img src={img.dataUrl} alt={img.name} loading='lazy' decoding='async' className='h-6 w-6 rounded object-cover' />
                      <span className='max-w-[110px] truncate'>{img.name}</span>
                      <button
                        type='button'
                        aria-label={t('agentWorkbench.removeImage', img.name)}
                        onClick={() => setAttachedImages((prev) => prev.filter((item) => item.id !== img.id))}
                        className='rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                      >
                        <X size={11} aria-hidden='true' />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              {visionMismatch ? (
                <div
                  role='alert'
                  className='mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-danger)]'
                >
                  <span className='flex items-center gap-1.5'>
                    <AlertTriangle size={12} className='shrink-0' aria-hidden='true' />
                    <span>{t('agentWorkbench.visionMismatchWarning')}</span>
                  </span>
                  <button
                    type='button'
                    onClick={() => setAttachedImages([])}
                    className='rounded border border-[var(--status-danger)]/40 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-danger)] hover:opacity-90'
                  >
                    {t('agentWorkbench.removeAllImages')}
                  </button>
                </div>
              ) : null}
              {imageGateNotice && !visionMismatch ? (
                <div
                  role='status'
                  className='mb-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]'
                >
                  <span>{imageGateNotice}</span>
                  <button
                    type='button'
                    aria-label={t('common.close')}
                    onClick={() => setImageGateNotice(null)}
                    className='rounded p-0.5 hover:opacity-80'
                  >
                    <X size={11} aria-hidden='true' />
                  </button>
                </div>
              ) : null}
              {mentionedDefinition ? (
                <div className='mb-1.5 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/75 pb-1.5 text-[11px]'>
                  <span className='inline-flex min-w-0 items-center gap-1.5 text-[var(--action-primary)]'>
                    <AgentAvatarIcon
                      definitionKey={mentionedDefinition.definition_key}
                      taskKinds={mentionedDefinition.task_kinds}
                      role={mentionedDefinition.node_role}
                      size={15}
                      animated={false}
                    />
                    <span className='truncate font-semibold'>@{mentionedDefinition.title}</span>
                    <span className='shrink-0 text-[10px] text-[var(--text-muted)]'>
                      · 仅本次生效
                    </span>
                  </span>
                  <button
                    type='button'
                    onClick={() => setMentionedDefinitionId(null)}
                    aria-label='取消本次子代理点名'
                    className='rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer'
                  >
                    <X size={11} aria-hidden='true' />
                  </button>
                </div>
              ) : null}
              <textarea
                ref={textareaRef}
                id='agent-wb-instruction'
                rows={1}
                maxLength={16000}
                disabled={creating || uncertain || isRunActive}
                placeholder='输入创作指令，敲 @ 点名子代理，Enter 发送…'
                value={instruction}
                onChange={(e) => {
                  const val = e.target.value;
                  setInstruction(val);
                  setDraftTouched(true);
                  const caret = e.target.selectionStart ?? val.length;
                  const match = val.slice(0, caret).match(/(?:^|\s)@([^\s@]{0,24})$/);
                  if (match && mentionCandidates.length > 0) {
                    setMentionMenuOpen(true);
                    setMentionQuery(match[1] ?? '');
                    setMentionActiveIdx(0);
                  } else {
                    setMentionMenuOpen(false);
                    setMentionQuery('');
                  }
                }}
                onPaste={(e) => {
                  const itemFiles = Array.from(e.clipboardData?.items ?? [])
                    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
                    .map((item) => item.getAsFile())
                    .filter((f): f is File => Boolean(f));
                  const directFiles = Array.from(e.clipboardData?.files ?? []).filter((f) =>
                    f.type.startsWith('image/')
                  );
                  const images = itemFiles.length > 0 ? itemFiles : directFiles;
                  if (images.length === 0) return;
                  e.preventDefault();
                  void appendImageFiles(images);
                }}
                onKeyDown={(e) => {
                  if (mentionMenuOpen) {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setMentionMenuOpen(false);
                      return;
                    }
                    if (filteredMentionCandidates.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setMentionActiveIdx((i) => (i + 1) % filteredMentionCandidates.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setMentionActiveIdx(
                          (i) => (i - 1 + filteredMentionCandidates.length) % filteredMentionCandidates.length
                        );
                        return;
                      }
                      if (
                        (e.key === 'Enter' || e.key === 'Tab') &&
                        !e.nativeEvent.isComposing &&
                        !ime.isComposingRef.current
                      ) {
                        e.preventDefault();
                        const picked =
                          filteredMentionCandidates[mentionActiveIdx] ?? filteredMentionCandidates[0];
                        if (picked) selectMentionCandidate(picked);
                        return;
                      }
                    }
                  }
                  if (e.key === 'Backspace' && instruction === '' && mentionedDefinitionId) {
                    e.preventDefault();
                    setMentionedDefinitionId(null);
                    return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !ime.isComposingRef.current) {
                    e.preventDefault(); e.currentTarget.form?.requestSubmit();
                  }
                }}
                onCompositionStart={ime.handleCompositionStart}
                onCompositionEnd={ime.handleCompositionEnd}
                className='inklore-field-sizing min-h-[44px] max-h-[168px] overflow-y-auto w-full resize-none border-none bg-transparent text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none'
              />
            </div>

            <div className='flex flex-wrap items-center justify-between gap-1 sm:gap-1.5 border-t border-[var(--border-subtle)] px-2 sm:px-2.5 py-2'>
              <div className='flex min-w-0 flex-wrap items-center gap-1 sm:gap-1.5'>
                <WorkbenchOrchestratorDropdown
                  definitions={catalog.definitions}
                  workflows={catalog.workflows}
                  mode={orchestrationMode}
                  definitionId={
                    orchestrationMode === 'auto'
                      ? (autoOrchestrator?.id ?? definitionId)
                      : definitionId || (autoOrchestrator?.id ?? '')
                  }
                  workflowId={effectiveWorkflowId}
                  models={modelSpecs}
                  defaultModel={modelSpecs.find((m) => m.id === prefs.modelId) ?? selectedModel ?? null}
                  agentModelPrefs={prefs.agentModelPrefs}
                  hasChapterResource={hasChapterResource}
                  preferredPlacement='up'
                  disabled={creating || uncertain || isRunActive}
                  onSelectAutoMode={() => {
                    setOrchestrationMode('auto');
                    setWorkflowId('');
                    if (autoOrchestrator) setDefinitionId(autoOrchestrator.id);
                    setSelectorTouched(true);
                    setDraftTouched(true);
                  }}
                  onSelectDefinition={(id) => {
                    setOrchestrationMode('manual');
                    setWorkflowId('');
                    setDefinitionId(id);
                    setSelectorTouched(true);
                    setDraftTouched(true);
                  }}
                  onSelectWorkflow={(id) => {
                    if (!id) {
                      setOrchestrationMode('auto');
                      setWorkflowId('');
                    } else {
                      setOrchestrationMode('workflow');
                      setWorkflowId(id);
                    }
                    setSelectorTouched(true);
                    setDraftTouched(true);
                  }}
                />
                <HomeApprovalModeDropdown
                  approvalMode={activeApprovalMode}
                  onSelectApprovalMode={(mode) => {
                    setApprovalMode(mode);
                    setSelectorTouched(true);
                    const nextUrl = new URL(window.location.href);
                    nextUrl.searchParams.set('approvalMode', mode);
                    window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
                  }}
                  disabled={creating || uncertain || isRunActive}
                  preferredPlacement='up'
                  activeReviewerModel={(() => {
                    const reviewerId = effectiveWorkspacePrefs.decision_model_id ?? '';
                    if (!reviewerId) return null;
                    const dm = decisionModels.find((m) => m.id === reviewerId);
                    if (dm) {
                      return {
                        label: dm.label,
                        provider: dm.provider,
                        upstreamName: dm.upstreamName,
                        isDecision: true,
                      };
                    }
                    const lm = modelSpecs.find((m) => m.id === reviewerId);
                    return lm
                      ? {
                          label: lm.label,
                          provider: lm.provider,
                          upstreamName: lm.upstreamName,
                          isDecision: false,
                        }
                      : null;
                  })()}
                  hasPlatformDecisionModel={decisionModels.length > 0}
                  onOpenReviewerSettings={() => openSettings('agent')}
                />
                <ModelCapabilityCascade
                  models={modelSpecs}
                  selectedModelId={activeModelId}
                  selectedThinking={activeThinking}
                  selectedTier={activeTier}
                  thinkTitle='思考强度'
                  tierTitle='响应速度'
                  thinkLabels={THINK_LABELS}
                  tierLabels={TIER_LABELS}
                  selectionInvalid={selectionInvalid}
                  loading={props.modelsLoaded === false}
                  disabled={creating || uncertain || isRunActive}
                  preferredPlacement='up'
                  onSelect={(next) => {
                    const targetDefId = effectiveModelDefId;
                    if (
                      (orchestrationMode === 'manual' && targetDefId) ||
                      (targetDefId && prefs.agentModelPrefs?.[targetDefId])
                    ) {
                      updatePrefs({
                        agentModelPrefs: {
                          ...prefs.agentModelPrefs,
                          [targetDefId]: {
                            modelId: next.modelId,
                            thinkingEffort: next.thinkingEffort,
                            serviceTier: next.serviceTier,
                          },
                        },
                      });
                    } else {
                      updatePrefs(next);
                    }
                  }}
                />
              </div>

              <div className='flex shrink-0 items-center gap-1.5'>
                {mentionCandidates.length > 0 ? (
                  <button
                    type='button'
                    disabled={creating || uncertain || isRunActive}
                    onClick={() => {
                      setMentionMenuOpen((v) => !v);
                      setMentionQuery('');
                      setMentionActiveIdx(0);
                      window.requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                    aria-label='点名专职子代理（仅本次生效）'
                    title='点名专职子代理（仅本次生效）'
                    className={cn(
                      'inline-flex h-7 w-7 items-center justify-center rounded-lg border text-[11px] font-semibold transition-colors',
                      mentionedDefinition || mentionMenuOpen
                        ? 'border-[var(--action-primary)]/45 bg-[var(--action-primary)]/10 text-[var(--action-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]',
                      (creating || uncertain || isRunActive) && 'cursor-not-allowed opacity-50'
                    )}
                  >
                    <AtSign size={13} aria-hidden='true' />
                  </button>
                ) : null}
                <button
                  type='button'
                  disabled={!supportsVision || offline || creating || uncertain || isRunActive}
                  onClick={() => imageInputRef.current?.click()}
                  aria-label={
                    !selectedModel
                      ? t('agentWorkbench.attachImageNoModel')
                      : !selectedModel.supportsVision
                        ? t('agentWorkbench.attachImageNoVision', selectedModel.label)
                        : t('agentWorkbench.attachImage')
                  }
                  title={
                    !selectedModel
                      ? t('agentWorkbench.attachImageNoModel')
                      : !selectedModel.supportsVision
                        ? t('agentWorkbench.attachImageNoVision', selectedModel.label)
                        : t('agentWorkbench.attachImageTip')
                  }
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-lg border text-[11px] font-semibold transition-colors',
                    supportsVision
                      ? 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-surface)]'
                      : 'cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-muted)] opacity-50'
                  )}
                >
                  <ImagePlus size={13} aria-hidden='true' />
                </button>
                {isRunActive ? (
                  <button type='button' disabled={cancelling || offline} onClick={() => void cancel()} aria-label={t('agentWorkbench.cancelRun')} className='grid h-7 w-7 place-items-center rounded-lg bg-[var(--status-danger)] text-white hover:opacity-90 disabled:opacity-50'>
                    <Square size={11} />
                  </button>
                ) : (
                  <button
                    type='submit'
                    disabled={
                      offline ||
                      creating ||
                      (!uncertain &&
                        (!selectedModel ||
                          selectionInvalid ||
                          noModelsAvailable ||
                          modelMissing ||
                          visionMismatch ||
                          !taskKind ||
                          !policy ||
                          !instruction.trim() ||
                          (NOVEL_TASK_KINDS.includes(taskKind as (typeof NOVEL_TASK_KINDS)[number])
                            ? Boolean(props.novelId) && props.novelRevision === null
                            : !props.chapterId || props.chapterRevision === null)))
                    }
                    aria-label={t('agentWorkbench.createRun')}
                    className='grid h-7 w-7 place-items-center rounded-lg bg-[var(--action-primary)] text-[var(--action-on-primary)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40'
                  >
                    <ArrowUp size={13} />
                  </button>
                )}
              </div>
            </div>
            {run ? (
              <RunTelemetryStrip
                placement='composer-footer'
                usage={usage}
                usageRounds={snapshot?.usageRounds}
                llmRounds={snapshot?.llmRounds}
                latestInputTokens={snapshot?.latestInputTokens}
                totalSteps={totalSteps}
                contextWindow={activeContextWindow}
                isRunning={isRunActive}
                streamChars={snapshot?.textBuffer.length ?? 0}
                firstEventOccurredAt={snapshot?.firstEventOccurredAt}
                firstTextOccurredAt={snapshot?.firstTextOccurredAt}
                lastEventOccurredAt={snapshot?.lastEventOccurredAt}
                terminalDurationMs={snapshot?.terminalDurationMs}
                runCreatedAt={run.created_at}
                maxBudgetMicros={effectiveWorkspacePrefs.max_budget_micros}
                resolveModelLabel={resolveTelemetryModelLabel}
                resolveNodeLabel={resolveTelemetryNodeLabel}
                fallbackNodes={nodes}
              />
            ) : null}
          </form>
        </div>

        <WorkbenchSettingsModal
          open={settingsOpen}
          prefs={prefs}
          initialTab={settingsInitialTab}
          novelId={props.novelId}
          prefScope={scopeMode}
          onChangePrefScope={setScopeMode}
          models={modelSpecs}
          decisionModels={decisionModels}
          selectedModel={selectedModel}
          selectionInvalid={selectionInvalid}
          definitions={catalog.definitions}
          workflows={catalog.workflows}
          workspacePrefs={workspacePrefs}
          agentPrefsLoading={agentPrefsLoading}
          agentPrefsSaving={agentPrefsSaving}
          agentPrefsSaved={agentPrefsSaved}
          agentPrefsError={agentPrefsError}
          onSaveAgentPrefs={saveAgentPreferences}
          onSavePreferencesBundle={savePreferencesBundle}
          onResetPlatformDefaults={resetToPlatformDefault}
          wallet={state.wallet}
          walletLoading={state.walletLoading}
          walletError={state.walletError}
          onRefreshWallet={() => void state.refreshWallet()}
          onUpdate={updatePrefs}
          onResetWidths={resetColumnWidths}
          onClose={() => setSettingsOpen(false)}
        />
      </section>
  );

  if (isDesktop) {
    return workbenchPanel;
  }

  const mobileOverlay = (
    <div
      hidden={!props.open}
      aria-hidden={!props.open || undefined}
      className={props.open ? 'fixed inset-0 z-40 flex items-end' : 'hidden'}
      role='presentation'
    >
      <div
        className='fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs inklore-backdrop-enter'
        onClick={attemptClose}
        aria-hidden='true'
      />
      {workbenchPanel}
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(mobileOverlay, document.body)
    : mobileOverlay;
}
