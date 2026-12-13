import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  type AgentModelOverride,
  type AgentApprovalMode,
  type ArtifactView,
  type CatalogDefinition,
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
import { useWorkspaceSync } from '../context/WorkspaceSyncContext';
import { useTranslation } from '@inklore/i18n';
import {
  AgentAvatarIcon,
  Badge,
  Button,
  ErrorPresenter,
  cn,
  useImeComposition,
  useToast,
  useUnsavedGuard,
} from '@inklore/ui';
import { getApiSDK, reportSafeDiagnostic, safeErrorText, type RunTimelineSubagentItem } from '@inklore/transport';
import { QuestionCard, RunApprovals } from '@inklore/run-ui';
import { MarkdownPreview } from '../components/editor/MarkdownPreview';
import {
  AgentSessionTabBar,
  type AgentSessionTabItem,
  ArtifactAdoptPanel,
  isDefinitionCompatibleWithScene,
  isOrchestratorDefinition,
  resolveAgentSpecialty,
  resolveDefaultOrchestrator,
  resolveDefaultWorkflow,
  resolveEffectiveAgentModel,
  RsiScoreTimeline,
  RunChronologicalStream,
  RunPipelineTrack,
  RunTelemetryStrip,
  SubagentSessionView,
  toDecisionModelSpecs,
  toModelCapabilitySpecs,
  useAgentModelPreferences,
  WorkbenchSettingsModal,
  type ModelCapabilitySpec,
  type OrchestrationScene,
  type OrchestrationSelectionMode,
  type WorkbenchImageAttachment,
  type WorkbenchSettingsTab,
} from '../features/agent-workbench';
import { AgentWorkbenchComposer } from '../features/agent-workbench/components/AgentWorkbenchComposer';
import { AgentWorkbenchHeader } from '../features/agent-workbench/components/AgentWorkbenchHeader';
import {
  ALL_WORKBENCH_TASK_KINDS,
  CHAPTER_TASK_KINDS,
  DEFAULT_WORKBENCH_WIDTH,
  DISMISS_DISTANCE_PX,
  DISMISS_VELOCITY_PX_PER_MS,
  DRAG_START_THRESHOLD_PX,
  MAX_WORKBENCH_IMAGES,
  MAX_WORKBENCH_IMAGE_BYTES,
  MAX_WORKBENCH_WIDTH,
  MIN_WORKBENCH_WIDTH,
  NODE_KEY_LABELS,
  NOVEL_TASK_KINDS,
  ReplyFooterBar,
  SUBAGENT_DEF_LABELS,
  UserPromptBubble,
  clampWidth,
  describeRunFailure,
  emptyCatalog,
  hashText,
  readFileAsDataUrl,
  renderNodeRoleIcon,
  resolveNodePhaseText,
  resolveNodeTitle,
  resolveToolLabel,
  taskKindLabel,
  type ArchivedTurn,
  type CatalogState,
  type SheetDragSession,
  type WorkbenchNodeItem,
} from '../features/agent-workbench/components/agentWorkbenchHelpers';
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
  initialDefinitionKey?: string;
  initialWorkflowId?: string;
  initialInstruction?: string;
  initialApprovalMode?: AgentApprovalMode;
  initialTaskKind?: string;
  autoStart?: boolean;
  initialSelection?: { text: string; startOffset: number; endOffset: number } | null;
  activeChapterTitle?: string;
  characters?: Array<{ id: string; name: string }>;
  openCluesCount?: number;
  onClearSelection?: () => void;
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
    sourceSnapshot: string,
    overrideDraftText?: string
  ) => void;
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
  const [pinnedCharacterNames, setPinnedCharacterNames] = useState<string[]>([]);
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
  const [archivedSubagentTabByTurn, setArchivedSubagentTabByTurn] = useState<Record<string, string>>({});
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
      !run &&
      requestedTaskKind &&
      ALL_WORKBENCH_TASK_KINDS.includes(requestedTaskKind as (typeof ALL_WORKBENCH_TASK_KINDS)[number])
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
    if (!props.open || !props.initialInstruction) return;
    if (draftTouched && instruction.trim() !== '') return;
    if (run && !terminalRun(run.status)) return;
    setInstruction(props.initialInstruction);
    if (!props.autoStart) {
      props.onConsumeLaunch?.();
    }
  }, [props.open, props.initialInstruction, props.autoStart, props.onConsumeLaunch, run, draftTouched, instruction]);

  useEffect(() => {
    if (!props.open || !props.initialDefinitionKey || !catalogReady || isRunActive) return;
    const matched = catalog.definitions.find((d) => d.definition_key === props.initialDefinitionKey);
    if (matched) {
      setDefinitionId(matched.id);
      setWorkflowId('');
      setOrchestrationMode('manual');
      setSelectorTouched(true);
    }
  }, [props.open, props.initialDefinitionKey, catalogReady, catalog.definitions]);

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
    const rawPrompt = (overrideInstruction ?? instruction).trim();
    const pinPrefix =
      !overrideInstruction && pinnedCharacterNames.length > 0
        ? `[聚焦角色：${pinnedCharacterNames.join('、')}] `
        : '';
    const promptText =
      pinPrefix && [...`${pinPrefix}${rawPrompt}`].length <= 8000
        ? `${pinPrefix}${rawPrompt}`
        : rawPrompt;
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
          answeredQuestions: run.answered_questions ?? [],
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
          sourceSnapshot,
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
        void state.refresh().catch((err) => reportSafeDiagnostic('creator.agent_workbench_refresh_failed', err));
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

  useEffect(() => {
    if (props.open && !recoveringCreate && !offline && !state.denied) {
      void restoreHistory();
    }
  }, [props.open, recoveringCreate, props.novelId, props.chapterId, run?.id, activeRunStatus, offline, state.denied, restoreHistory]);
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
    setPinnedCharacterNames([]);
    setMentionedDefinitionId(null);
    setMentionMenuOpen(false);
    setDraftTouched(false);
    setActiveAgentTabId('lead');
    setOpenSubagentIds([]);
    setClosedSubagentIds([]);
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
        parent_node_id: n.parent_node_id,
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
    () =>
      nodes.find((n) => n.node_key === 'root') ??
      nodes.find((n) => !n.parent_node_id && !n.node_key?.startsWith('sub_')) ??
      nodes[0] ??
      null,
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

  const [activeAgentTabId, setActiveAgentTabId] = useState<string>('lead');
  const [openSubagentIds, setOpenSubagentIds] = useState<string[]>([]);
  const [closedSubagentIds, setClosedSubagentIds] = useState<string[]>([]);

  useEffect(() => {
    setActiveAgentTabId('lead');
    setOpenSubagentIds([]);
    setClosedSubagentIds([]);
  }, [run?.id]);

  const timelineSubagents = useMemo<RunTimelineSubagentItem[]>(
    () =>
      (snapshot?.timeline ?? []).filter(
        (item): item is RunTimelineSubagentItem => item.kind === 'subagent'
      ),
    [snapshot?.timeline]
  );

  // Auto-surface newly spawned subagents into the reusable agent tab bar unless explicitly closed.
  useEffect(() => {
    if (timelineSubagents.length === 0) return;
    setOpenSubagentIds((prev) => {
      const next = [...prev];
      let changed = false;
      for (const sub of timelineSubagents) {
        if (!closedSubagentIds.includes(sub.nodeId) && !next.includes(sub.nodeId)) {
          next.push(sub.nodeId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [timelineSubagents, closedSubagentIds]);

  const openSubagentTab = useCallback((nodeId: string) => {
    if (nodeId === 'lead') {
      setActiveAgentTabId('lead');
      return;
    }
    setClosedSubagentIds((prev) => prev.filter((id) => id !== nodeId));
    setOpenSubagentIds((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]));
    setActiveAgentTabId(nodeId);
  }, []);

  const closeSubagentTab = useCallback(
    (nodeId: string) => {
      if (nodeId === 'lead') return;
      setClosedSubagentIds((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]));
      setOpenSubagentIds((prev) => prev.filter((id) => id !== nodeId));
      if (activeAgentTabId === nodeId) {
        setActiveAgentTabId('lead');
      }
    },
    [activeAgentTabId]
  );

  const followUpSubagent = useCallback(
    (agentKey: string) => {
      const matchedDef = catalog.definitions.find((d) => d.definition_key === agentKey);
      if (matchedDef) {
        setMentionedDefinitionId(matchedDef.id);
      }
      setActiveAgentTabId('lead');
      setSelectorTouched(true);
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [catalog.definitions]
  );

  const activeWorkflow = useMemo(() => {
    const targetId = run ? run.workflow_id || workflowId : effectiveWorkflowId;
    return targetId ? catalog.workflows.find((w) => w.id === targetId) ?? null : null;
  }, [run, workflowId, effectiveWorkflowId, catalog.workflows]);

  const agentSessionTabs = useMemo<AgentSessionTabItem[]>(() => {
    if (!run) return [];
    const leadTitle =
      orchestrationMode === 'workflow' && activeWorkflow
        ? activeWorkflow.title
        : leadNode
          ? resolveNodeTitle(leadNode, catalog.definitions, definition, 0)
          : definition?.title || t('agentWorkbench.leadSessionTab');
    const leadNodeId = leadNode?.id ?? 'lead';
    const rootTab: AgentSessionTabItem = {
      id: 'lead',
      nodeId: leadNodeId,
      parentId: null,
      depth: 0,
      title: leadTitle,
      definitionKey: leadNode?.definition_key ?? definition?.definition_key,
      role: leadNode?.role ?? 'supervisor',
      nodeKey: leadNode?.node_key,
      status: activeRunStatus ?? undefined,
      modelSpec: replyModelSpec,
      closable: false,
    };

    const rawSubTabs: AgentSessionTabItem[] = [];
    for (const nodeId of openSubagentIds) {
      const sub = timelineSubagents.find((s) => s.nodeId === nodeId);
      if (!sub) continue;
      const meta = nodes.find((n) => n.id === nodeId);
      const modelKey = sub.modelUsed || meta?.model_used || meta?.model_id;
      const subModel =
        (modelKey
          ? modelSpecs.find(
              (m) => m.id === modelKey || m.upstreamName === modelKey || m.label === modelKey
            )
          : undefined) ?? selectedModel;
      const parentId = meta?.parent_node_id || sub.parentNodeId || leadNodeId;
      rawSubTabs.push({
        id: nodeId,
        nodeId,
        parentId,
        title: meta
          ? resolveNodeTitle(meta, catalog.definitions, definition, rawSubTabs.length + 1)
          : sub.agentTitle || sub.agentKey || '子代理',
        definitionKey: meta?.definition_key ?? sub.agentKey,
        role: meta?.role ?? 'subagent',
        nodeKey: meta?.node_key,
        status: meta?.status ?? sub.status,
        modelSpec: subModel,
        closable: true,
      });
    }

    const titleByNodeId = new Map<string, string>([[leadNodeId, leadTitle], ['lead', leadTitle]]);
    for (const item of rawSubTabs) {
      if (item.nodeId) titleByNodeId.set(item.nodeId, item.title);
    }

    const ordered: AgentSessionTabItem[] = [rootTab];
    const visited = new Set<string>(['lead']);
    const appendChildren = (parentNodeId: string, depth: number) => {
      for (const item of rawSubTabs) {
        if (visited.has(item.id)) continue;
        if (item.parentId === parentNodeId) {
          visited.add(item.id);
          ordered.push({
            ...item,
            depth,
            parentTitle: titleByNodeId.get(parentNodeId) ?? leadTitle,
          });
          if (item.nodeId) appendChildren(item.nodeId, depth + 1);
        }
      }
    };
    appendChildren(leadNodeId, 1);
    for (const item of rawSubTabs) {
      if (!visited.has(item.id)) {
        visited.add(item.id);
        ordered.push({
          ...item,
          depth: 1,
          parentTitle: (item.parentId && titleByNodeId.get(item.parentId)) || leadTitle,
        });
      }
    }
    return ordered;
  }, [
    run,
    orchestrationMode,
    activeWorkflow,
    leadNode,
    catalog.definitions,
    definition,
    t,
    activeRunStatus,
    replyModelSpec,
    openSubagentIds,
    timelineSubagents,
    nodes,
    modelSpecs,
    selectedModel,
  ]);

  const resolveLocalizedToolLabel = useCallback(
    (toolKey?: string | null, toolTitle?: string | null): string => {
      if (toolKey) {
        const key = `agentTool.${toolKey}`;
        const translated = t(key);
        if (translated && translated !== key) return translated;
      }
      return resolveToolLabel(toolKey, toolTitle);
    },
    [t]
  );

  const activeSubagentTab = useMemo(
    () =>
      activeAgentTabId !== 'lead'
        ? timelineSubagents.find((s) => s.nodeId === activeAgentTabId) ?? null
        : null,
    [activeAgentTabId, timelineSubagents]
  );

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

        <AgentWorkbenchHeader
          definition={definition}
          isDesktop={isDesktop}
          isFullWidth={props.isFullWidth}
          onToggleFullWidth={props.onToggleFullWidth}
          isRunActive={isRunActive}
          canStartNewSession={!(isRunActive || (!run && conversationTurns.length === 0 && !instruction.trim()))}
          onStartNewSession={startNewSession}
          historyToggleRef={historyToggleRef}
          historyPopoverRef={historyPopoverRef}
          historyMenuOpen={historyMenuOpen}
          onToggleHistoryMenu={() => {
            const next = !historyMenuOpen;
            setHistoryMenuOpen(next);
            if (next) void restoreHistory();
          }}
          history={history}
          historyChecked={historyChecked}
          activeRunId={run?.id}
          concurrentRuns={history}
          onSelectHistoryRun={(runId) => {
            setHistoryMenuOpen(false);
            void state.refresh(runId).catch((err) => reportSafeDiagnostic('creator.agent_workbench_refresh_failed', err));
          }}
          onOpenSettings={openSettings}
          onAttemptClose={attemptClose}
          sessionTabs={
            run ? (
              <AgentSessionTabBar
                variant='inline'
                tabs={agentSessionTabs}
                activeTabId={activeSubagentTab ? activeAgentTabId : 'lead'}
                animPack={prefs.animPack}
                leadDefinition={definition}
                onSelectTab={setActiveAgentTabId}
                onCloseTab={closeSubagentTab}
              />
            ) : undefined
          }
          topologyTrigger={
            run && (activeWorkflow || nodes.length > 1 || timelineSubagents.length > 0) ? (
              <RunPipelineTrack
                compactHeader
                workflow={activeWorkflow}
                nodes={nodes}
                definitions={catalog.definitions}
                leadDefinition={definition}
                modelSpecs={modelSpecs}
                defaultModel={selectedModel}
                agentModelPrefs={prefs.agentModelPrefs}
                animPack={prefs.animPack}
                activeTabId={activeSubagentTab ? activeAgentTabId : 'lead'}
                onSelectNodeTab={openSubagentTab}
              />
            ) : undefined
          }
        />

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
                        void state.refresh().catch((err) => reportSafeDiagnostic('creator.agent_workbench_refresh_failed', err));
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
                    void state.refresh().catch((err) => reportSafeDiagnostic('creator.agent_workbench_refresh_failed', err));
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
                  <Button key={item.id} size='sm' variant='outline' onClick={() => void state.refresh(item.id).then((v) => { if (v) clearCreatePointer(); }).catch((err) => reportSafeDiagnostic('creator.agent_workbench_refresh_failed', err))}>
                    {t('agentQuestion.resume', item.id, t(`agentState.${item.status}`))}
                  </Button>
                ))}
                <Button size='sm' variant='outline' disabled={!historyChecked || offline} onClick={() => { createIntent.current = null; setUncertain(false); state.setError(null); clearCreatePointer(); }}>
                  {t('agentQuestion.abandonCreate')}
                </Button>
              </div>
            </section>
          ) : null}

          {!activeSubagentTab ? conversationTurns.map((turn, turnIdx) => {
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
                    chapterNotice={t('agentWorkbench.rollbackChapterNotice')}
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
                  {(() => {
                    const archivedSubs = (turn.timeline ?? []).filter(
                      (item): item is RunTimelineSubagentItem => item.kind === 'subagent'
                    );
                    const activeArchivedSubId = archivedSubagentTabByTurn[turn.id] || 'lead';
                    const activeArchivedSub =
                      activeArchivedSubId !== 'lead'
                        ? archivedSubs.find((s) => s.nodeId === activeArchivedSubId) ?? null
                        : null;
                    const turnHasDag = turn.nodes.length > 1 || archivedSubs.length > 0;
                    return (
                      <>
                        {turnHasDag ? (
                          <RunPipelineTrack
                            nodes={turn.nodes}
                            definitions={catalog.definitions}
                            leadDefinition={definition}
                            modelSpecs={modelSpecs}
                            defaultModel={turn.modelSpec ?? selectedModel}
                            agentModelPrefs={prefs.agentModelPrefs}
                            animPack={prefs.animPack}
                            activeTabId={activeArchivedSub ? activeArchivedSubId : 'lead'}
                            onSelectNodeTab={(targetNodeId) =>
                              setArchivedSubagentTabByTurn((prev) => ({
                                ...prev,
                                [turn.id]: targetNodeId,
                              }))
                            }
                          />
                        ) : null}
                        {activeArchivedSub ? (
                          <SubagentSessionView
                            subagent={activeArchivedSub}
                            nodeMeta={turn.nodes.find((n) => n.id === activeArchivedSub.nodeId)}
                            guardDecisions={(turn.guardDecisions ?? []).filter(
                              (g) => g.node_id === activeArchivedSub.nodeId
                            )}
                            definitions={catalog.definitions}
                            modelSpecs={modelSpecs}
                            selectedModel={turn.modelSpec ?? selectedModel}
                            artifacts={turn.artifacts}
                            seenTools={seenToolsRef.current}
                            animPack={prefs.animPack}
                            isRunActive={false}
                            resolveToolLabel={resolveLocalizedToolLabel}
                            resolveNodeTitle={resolveNodeTitle}
                            resolveNodePhaseText={resolveNodePhaseText}
                            onBackToLead={() =>
                              setArchivedSubagentTabByTurn((prev) => ({
                                ...prev,
                                [turn.id]: 'lead',
                              }))
                            }
                            onFollowUp={followUpSubagent}
                          />
                        ) : (
                          <RunChronologicalStream
                            timeline={turn.timeline ?? []}
                            guardDecisions={turn.guardDecisions ?? []}
                            answeredQuestions={turn.answeredQuestions ?? []}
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
                            resolveToolLabel={resolveLocalizedToolLabel}
                            resolveNodeTitle={resolveNodeTitle}
                            resolveNodePhaseText={resolveNodePhaseText}
                            formatGuardDecision={(verdict, confidencePct) =>
                              t('agentWorkbench.guardDecision', verdict, confidencePct)
                            }
                            onOpenSubagentTab={(nodeId) =>
                              setArchivedSubagentTabByTurn((prev) => ({
                                ...prev,
                                [turn.id]: nodeId,
                              }))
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
                        )}
                      </>
                    );
                  })()}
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
                  {turn.artifacts && turn.artifacts.length > 0 ? (
                    <ArtifactAdoptPanel
                      artifacts={turn.artifacts}
                      nodes={turn.nodes}
                      definitions={catalog.definitions}
                      chapterId={props.chapterId}
                      chapterRevision={props.chapterRevision}
                      chapterText={props.chapterText}
                      sourceSnapshot={turn.sourceSnapshot ?? sourceSnapshot}
                      sourceSelection={null}
                      onAdopt={props.onAdopt}
                    />
                  ) : null}
                  {turnFail ? (
                    <div className='rounded-lg bg-[var(--status-danger-bg)]/80 px-2.5 py-1.5 text-[11px] text-[var(--status-danger)]'>
                      {turnFail.title}：{turnFail.hint}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          }) : null}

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
              {orchestrationMode === 'workflow' && activeWorkflow?.nodes && activeWorkflow.nodes.length > 0 ? (
                <div className='w-full max-w-xl text-left'>
                  <RunPipelineTrack
                    isBlueprint
                    workflow={activeWorkflow}
                    nodes={[]}
                    definitions={catalog.definitions}
                    leadDefinition={definition}
                    modelSpecs={modelSpecs}
                    defaultModel={selectedModel}
                    agentModelPrefs={prefs.agentModelPrefs}
                    animPack={prefs.animPack}
                  />
                </div>
              ) : null}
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

              {!activeSubagentTab ? (() => {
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
                    chapterNotice={t('agentWorkbench.rollbackChapterNotice')}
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
              })() : null}

              {activeSubagentTab ? (
                <SubagentSessionView
                  subagent={activeSubagentTab}
                  nodeMeta={nodes.find((n) => n.id === activeSubagentTab.nodeId)}
                  guardDecisions={guardDecisions.filter((g) => g.node_id === activeSubagentTab.nodeId)}
                  definitions={catalog.definitions}
                  modelSpecs={modelSpecs}
                  selectedModel={selectedModel}
                  artifacts={artifacts}
                  seenTools={seenToolsRef.current}
                  animPack={prefs.animPack}
                  isRunActive={isRunActive}
                  resolveToolLabel={resolveLocalizedToolLabel}
                  resolveNodeTitle={resolveNodeTitle}
                  resolveNodePhaseText={resolveNodePhaseText}
                  onNavigateRelation={(relId) =>
                    props.onNavigateSyncedResource?.({
                      novel_id: props.novelId,
                      resource_type: 'relation',
                      resource_id: relId,
                      action: 'updated',
                    })
                  }
                  onBackToLead={() => setActiveAgentTabId('lead')}
                  onFollowUp={followUpSubagent}
                />
              ) : (
              <div className='space-y-2.5 pt-0.5'>
                {isRunActive ? (
                  <div className='ink-sweep-track'><div className='ink-sweep-bar' /></div>
                ) : null}

                <div className='space-y-2.5'>
                  {(leadNode?.rsi_rounds || (leadNode?.rsi_scores && leadNode.rsi_scores.length > 0)) ? (
                    <RsiScoreTimeline
                      rsiRounds={leadNode.rsi_rounds}
                      rsiScores={leadNode.rsi_scores}
                    />
                  ) : null}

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
                    answeredQuestions={run.answered_questions ?? []}
                    pendingQuestionIds={pendingQuestions.map((q) => q.id)}
                    resolveToolLabel={resolveLocalizedToolLabel}
                    resolveNodeTitle={resolveNodeTitle}
                    resolveNodePhaseText={resolveNodePhaseText}
                    formatGuardDecision={(verdict, confidencePct) =>
                      t('agentWorkbench.guardDecision', verdict, confidencePct)
                    }
                    onOpenSubagentTab={openSubagentTab}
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

                  {isRunActive && snapshot?.drafts && Array.from(snapshot.drafts, ([id, text]) => (
                    <div key={id} className="space-y-1.5 pt-1">
                      <div className="text-xs text-[var(--text-secondary)]">{t('studio.preview')}</div>
                      <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">{text}</div>
                    </div>
                  ))}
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
                                {snapshot?.failureMessage ||
                                  (run.terminal_reason && /[\u4e00-\u9fff]|\s/.test(run.terminal_reason)
                                    ? run.terminal_reason
                                    : null) ||
                                  failInfo.hint}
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
                          {failInfo.badge ? (
                            <span className='shrink-0 rounded-full border border-[var(--status-danger)]/25 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-danger)]'>
                              {failInfo.badge}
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
              )}

              {!activeSubagentTab && !isRunActive && artifacts.length > 0 ? (
                <ArtifactAdoptPanel
                  artifacts={artifacts}
                  nodes={nodes}
                  definitions={catalog.definitions}
                  chapterId={props.chapterId}
                  chapterRevision={props.chapterRevision}
                  chapterText={props.chapterText}
                  sourceSnapshot={sourceSnapshot}
                  sourceSelection={sourceSelection}
                  onAdopt={props.onAdopt}
                />
              ) : null}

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
                    guardDecisions={guardDecisions}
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

        <AgentWorkbenchComposer
          isDesktop={isDesktop}
          isWideContainer={isWideContainer}
          onSubmit={submit}
          ime={ime}
          mentionMenuOpen={mentionMenuOpen}
          setMentionMenuOpen={setMentionMenuOpen}
          isRunActive={isRunActive}
          mentionQuery={mentionQuery}
          setMentionQuery={setMentionQuery}
          filteredMentionCandidates={filteredMentionCandidates}
          mentionCandidates={mentionCandidates}
          mentionActiveIdx={mentionActiveIdx}
          setMentionActiveIdx={setMentionActiveIdx}
          selectMentionCandidate={selectMentionCandidate}
          imageInputRef={imageInputRef}
          appendImageFiles={appendImageFiles}
          initialSelection={props.initialSelection}
          attachedImages={attachedImages}
          setAttachedImages={setAttachedImages}
          visionMismatch={visionMismatch}
          imageGateNotice={imageGateNotice}
          setImageGateNotice={setImageGateNotice}
          mentionedDefinition={mentionedDefinition}
          mentionedDefinitionId={mentionedDefinitionId}
          setMentionedDefinitionId={setMentionedDefinitionId}
          textareaRef={textareaRef}
          creating={creating}
          uncertain={uncertain}
          instruction={instruction}
          setInstruction={setInstruction}
          setDraftTouched={setDraftTouched}
          definitions={catalog.definitions}
          workflows={catalog.workflows}
          orchestrationMode={orchestrationMode}
          setOrchestrationMode={setOrchestrationMode}
          definitionId={definitionId}
          setDefinitionId={setDefinitionId}
          setWorkflowId={setWorkflowId}
          autoOrchestrator={autoOrchestrator ?? undefined}
          effectiveWorkflowId={effectiveWorkflowId}
          modelSpecs={modelSpecs}
          decisionModels={decisionModels}
          prefs={prefs}
          updatePrefs={updatePrefs}
          selectedModel={selectedModel}
          hasChapterResource={hasChapterResource}
          setSelectorTouched={setSelectorTouched}
          activeApprovalMode={activeApprovalMode}
          setApprovalMode={setApprovalMode}
          effectiveWorkspacePrefs={effectiveWorkspacePrefs}
          onOpenSettings={openSettings}
          activeModelId={activeModelId}
          activeThinking={activeThinking}
          activeTier={activeTier}
          selectionInvalid={selectionInvalid}
          modelsLoaded={props.modelsLoaded}
          effectiveModelDefId={effectiveModelDefId}
          supportsVision={supportsVision}
          offline={offline}
          cancelling={cancelling}
          onCancelRun={cancel}
          noModelsAvailable={noModelsAvailable}
          modelMissing={modelMissing}
          taskKind={taskKind}
          policy={policy}
          novelId={props.novelId}
          novelRevision={props.novelRevision}
          chapterId={props.chapterId}
          chapterRevision={props.chapterRevision}
          activeChapterTitle={props.activeChapterTitle}
          chapterTextLength={Array.from(props.chapterText).length}
          characters={props.characters}
          openCluesCount={props.openCluesCount}
          pinnedCharacterNames={pinnedCharacterNames}
          onTogglePinCharacter={(charName) =>
            setPinnedCharacterNames((prev) =>
              prev.includes(charName) ? prev.filter((item) => item !== charName) : [...prev, charName]
            )
          }
          onClearSelection={props.onClearSelection}
          hasRun={Boolean(run)}
          telemetryStripProps={
            run
              ? {
                  usage,
                  usageRounds: snapshot?.usageRounds,
                  llmRounds: snapshot?.llmRounds,
                  latestInputTokens: snapshot?.latestInputTokens,
                  totalSteps,
                  contextWindow: activeContextWindow,
                  isRunning: isRunActive,
                  streamChars: snapshot?.textBuffer.length ?? 0,
                  firstEventOccurredAt: snapshot?.firstEventOccurredAt,
                  firstTextOccurredAt: snapshot?.firstTextOccurredAt,
                  lastEventOccurredAt: snapshot?.lastEventOccurredAt,
                  terminalDurationMs: snapshot?.terminalDurationMs,
                  runCreatedAt: run.created_at,
                  maxBudgetMicros: effectiveWorkspacePrefs.max_budget_micros,
                  resolveModelLabel: resolveTelemetryModelLabel,
                  resolveNodeLabel: resolveTelemetryNodeLabel,
                  fallbackNodes: nodes,
                }
              : null
          }
        />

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
