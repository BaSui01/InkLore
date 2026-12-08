import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronUp, Eye, EyeOff, ImagePlus, RefreshCw, Settings, Square, ArrowUp, Wallet, X } from 'lucide-react';
import {
  type ArtifactView,
  type CatalogDefinition,
  type CatalogWorkflow,
  type CatalogTaskPolicy,
  type CreateRunInput,
  type LlmModel,
  type AgentRunSummary,
  NetworkError,
  isApiError,
  isNetworkError,
} from '@inklore/contracts';
import { useTranslation } from '@inklore/i18n';
import {
  Badge,
  Button,
  ErrorPresenter,
  cn,
  useImeComposition,
  useUnsavedGuard,
} from '@inklore/ui';
import { getApiSDK } from '@inklore/transport';
import { QuestionCard, RunApprovals } from '@inklore/run-ui';
import { formatCnyFromMicros, formatUsdFromNano } from '../api/llm';
import {
  AgentMotionIcon,
  formatTokenCount,
  ModelCapabilityCascade,
  THINK_LABELS,
  TIER_LABELS,
  toModelCapabilitySpecs,
  WorkbenchSettingsModal,
  useWorkbenchPrefs,
  type ModelCapabilitySpec,
  type WorkbenchImageAttachment,
  type WorkbenchSettingsTab,
} from '../features/agent-workbench';
import { ArtifactReviewModal } from './ArtifactReviewModal';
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
  initialInstruction?: string;
  initialSelection?: { text: string; startOffset: number; endOffset: number } | null;
  onConsumeLaunch?: () => void;
  onClose: () => void;
  onPendingChange?: (pending: boolean) => void;
  onAdopt: (
    artifact: ArtifactView,
    selection: AgentWorkbenchProps['initialSelection'],
    sourceSnapshot: string
  ) => void;
}

const NOVEL_TASK_KINDS = ['outline_suggest', 'worldview_suggest'] as const;
const CHAPTER_TASK_KINDS = ['chapter_draft', 'chapter_rewrite'] as const;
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
const MAX_WORKBENCH_WIDTH = 780;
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
  const api = getApiSDK();
  const state = useAgentRun(props.open, props.novelId, props.chapterId);
  const { run, status, snapshot, artifacts } = state;
  const { prefs, updatePrefs, resetColumnWidths } = useWorkbenchPrefs();

  const [catalog, setCatalog] = useState<CatalogState>(emptyCatalog);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [catalogReady, setCatalogReady] = useState(false);
  const [definitionId, setDefinitionId] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [policyVersionId, setPolicyVersionId] = useState('');
  const [taskKind, setTaskKind] = useState('');
  const [instruction, setInstruction] = useState('');
  const [draftTouched, setDraftTouched] = useState(false);
  const [selectorTouched, setSelectorTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [history, setHistory] = useState<AgentRunSummary[]>([]);
  const [historyChecked, setHistoryChecked] = useState(false);
  const [recoveringCreate, setRecoveringCreate] = useState(() =>
    new URL(window.location.href).searchParams.has('agentCreate')
  );
  const [review, setReview] = useState<ArtifactView | null>(null);
  const [sourceSnapshot, setSourceSnapshot] = useState('');
  const [sourceHash, setSourceHash] = useState('');
  const [sourceVerified, setSourceVerified] = useState(false);
  const [verifiedRunId, setVerifiedRunId] = useState<string | null>(null);
  const [scopeUnknown, setScopeUnknown] = useState(false);
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [sourceRefresh, setSourceRefresh] = useState(0);
  const [copiedArtifactId, setCopiedArtifactId] = useState<string | null>(null);
  const [sourceSelection, setSourceSelection] =
    useState<AgentWorkbenchProps['initialSelection']>(null);
  const [offline, setOffline] = useState(!navigator.onLine);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<WorkbenchSettingsTab>('layout');
  const [thinkOpen, setThinkOpen] = useState(true);
  const [viewingNodeId, setViewingNodeId] = useState<string | null>(null);
  const [activeQuestionTab, setActiveQuestionTab] = useState(0);
  const [attachedImages, setAttachedImages] = useState<WorkbenchImageAttachment[]>([]);
  const [imageGateNotice, setImageGateNotice] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const openSettings = (tab: WorkbenchSettingsTab = 'layout') => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  };

  const createIntent = useRef<{ key: string; body: CreateRunInput } | null>(null);
  const cancelIntent = useRef<{ key: string; revision: number } | null>(null);
  const createLock = useRef(false);
  const cancelLock = useRef(false);

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 640px)').matches
      : true
  );
  const [isResizing, setIsResizing] = useState(false);
  const [sheetDragOffset, setSheetDragOffset] = useState(0);
  const [isSheetDragging, setIsSheetDragging] = useState(false);

  const drawerWidth = clampWidth(prefs.sideWidth, MIN_WORKBENCH_WIDTH, MAX_WORKBENCH_WIDTH);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 640px)');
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
      if (generation !== catalogGeneration.current) return;
      setCatalog({ definitions, workflows, policies });
      setCatalogReady(true);
      const preferredKinds =
        props.initialAgentRole === 'architect'
          ? [...NOVEL_TASK_KINDS]
          : props.initialAgentRole === 'writer'
            ? [...CHAPTER_TASK_KINDS]
            : [...ALL_WORKBENCH_TASK_KINDS];
      setDefinitionId((current) => {
        if (props.initialDefinitionId && definitions.some((item) => item.id === props.initialDefinitionId)) {
          return props.initialDefinitionId;
        }
        if (!props.initialAgentRole && definitions.some((item) => item.id === current)) {
          return current;
        }
        const roleMatch = definitions.find((item) =>
          preferredKinds.some((kind) => item.task_kinds.includes(kind))
        );
        return roleMatch?.id ?? definitions[0]?.id ?? '';
      });
    } catch (cause) {
      if (generation !== catalogGeneration.current) return;
      setCatalogError(cause);
      if (isApiError(cause) && [401, 403].includes(cause.httpStatus)) state.handleError(cause);
    } finally {
      if (generation === catalogGeneration.current) setCatalogLoading(false);
    }
  }, [api, props.initialAgentRole, props.initialDefinitionId, state.handleError]);

  useEffect(() => {
    if (props.open && !state.denied) void loadCatalog();
    return () => { catalogGeneration.current++; };
  }, [props.open, state.denied, loadCatalog]);

  const hasChapterResource = Boolean(props.chapterId && props.chapterRevision !== null);
  const enabledTaskKinds = useMemo(
    () =>
      hasChapterResource
        ? [...ALL_WORKBENCH_TASK_KINDS]
        : [...NOVEL_TASK_KINDS],
    [hasChapterResource]
  );

  const definition = catalog.definitions.find((item) => item.id === definitionId);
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
    if (policies.length > 0 && !policies.some((p) => p.policy_version_id === policyVersionId)) {
      const preferredKinds =
        props.initialAgentRole === 'architect'
          ? [...NOVEL_TASK_KINDS]
          : [...CHAPTER_TASK_KINDS];
      const preferred = policies.find((p) =>
        preferredKinds.some((k) => p.task_kinds.includes(k))
      );
      setPolicyVersionId((preferred ?? policies[0]).policy_version_id);
    }
  }, [policies, policyVersionId, props.initialAgentRole]);

  useEffect(() => {
    if (legalKinds.length > 0 && !legalKinds.includes(taskKind)) {
      const preferredOrder =
        props.initialAgentRole === 'architect'
          ? [...NOVEL_TASK_KINDS, ...CHAPTER_TASK_KINDS]
          : [...CHAPTER_TASK_KINDS, ...NOVEL_TASK_KINDS];
      const preferred = preferredOrder.find((k) => legalKinds.includes(k));
      setTaskKind(preferred ?? legalKinds[0]);
    }
  }, [legalKinds, taskKind, props.initialAgentRole]);

  useEffect(() => {
    if (!catalogReady || selectorTouched || run || !props.initialAgentRole) return;
    const preferredKinds =
      props.initialAgentRole === 'architect' ? [...NOVEL_TASK_KINDS] : [...CHAPTER_TASK_KINDS];
    const matchingDef = catalog.definitions.find((item) =>
      preferredKinds.some((kind) => item.task_kinds.includes(kind))
    );
    const nextDef = matchingDef ?? catalog.definitions[0];
    if (nextDef && nextDef.id !== definitionId) {
      setDefinitionId(nextDef.id);
    }
    const matchingPolicies = catalog.policies.filter((item) =>
      item.task_kinds.some(
        (kind) =>
          enabledTaskKinds.includes(kind as (typeof ALL_WORKBENCH_TASK_KINDS)[number]) &&
          nextDef?.task_kinds.includes(kind)
      )
    );
    const preferredPolicy =
      matchingPolicies.find((p) => preferredKinds.some((k) => p.task_kinds.includes(k))) ??
      matchingPolicies[0];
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
    catalog.policies,
    enabledTaskKinds,
    props.initialAgentRole,
    selectorTouched,
    run,
    definitionId,
    policyVersionId,
    taskKind,
  ]);

  useEffect(() => {
    if (!props.open || !props.initialInstruction || run || draftTouched) return;
    setInstruction(props.initialInstruction);
    props.onConsumeLaunch?.();
  }, [props.open, props.initialInstruction, props.onConsumeLaunch, run, draftTouched]);

  const modelSpecs = useMemo<ModelCapabilitySpec[]>(
    () => toModelCapabilitySpecs(props.models),
    [props.models]
  );

  const selectedModel = useMemo<ModelCapabilitySpec | null>(
    () => modelSpecs.find((m) => m.id === prefs.modelId) ?? null,
    [modelSpecs, prefs.modelId]
  );

  const activeModelId = selectedModel?.id ?? '';
  const noModelsAvailable = props.modelsLoaded !== false && modelSpecs.length === 0;
  const selectionInvalid = modelSpecs.length > 0 && Boolean(prefs.modelId) && !selectedModel;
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
      setReview(null);
      setViewingNodeId(null);
      createIntent.current = null;
      cancelIntent.current = null;
      setHistory([]);
      setUncertain(false);
    }
  }, [state.denied]);

  useEffect(() => {
    if (!props.open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => previous?.focus();
  }, [props.open]);

  useEffect(() => {
    if (!props.open || review || settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.isComposing &&
        !ime.isComposingRef.current &&
        !ime.justEndedRef.current
      ) {
        event.preventDefault();
        attemptClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.open, review, settingsOpen, attemptClose, ime]);

  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDesktop || e.button !== 0) return;
      e.preventDefault();
      const panelEl = panel.current;
      if (!panelEl) return;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      setIsResizing(true);
      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = panelEl.getBoundingClientRect();
        const nextWidth = clampWidth(
          Math.round(rect.right - moveEvent.clientX),
          MIN_WORKBENCH_WIDTH,
          MAX_WORKBENCH_WIDTH
        );
        updatePrefs({ sideWidth: nextWidth });
      };
      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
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
          ...page.items.filter(
            (item) =>
              item.resource?.novel_id === props.novelId &&
              (item.resource?.resource_id === props.chapterId ||
                item.resource?.resource_id === props.novelId)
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
    if (props.open && recoveringCreate && !run && !state.denied && (props.chapterId || props.novelId))
      void restoreHistory();
  }, [props.open, recoveringCreate, run, state.denied, props.chapterId, props.novelId, restoreHistory]);

  const clearCreatePointer = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('agentCreate');
    window.history.replaceState(window.history.state, '', url);
    setRecoveringCreate(false);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (createLock.current || offline || state.denied || ime.isComposingRef.current || ime.justEndedRef.current) return;
    if (!createIntent.current && (!selectedModel || selectionInvalid || noModelsAvailable || visionMismatch)) return;
    const isNovelTask = NOVEL_TASK_KINDS.includes(taskKind as (typeof NOVEL_TASK_KINDS)[number]);
    const targetReady = isNovelTask
      ? Boolean(props.novelId && props.novelRevision !== null)
      : Boolean(props.chapterId && props.chapterRevision !== null);
    if (
      !createIntent.current &&
      (!definition || !policy || !catalogReady || !targetReady || !legalKinds.includes(taskKind) || !instruction.trim() || [...instruction.trim()].length > 8000)
    ) return;
    createLock.current = true;
    setCreating(true);
    state.setError(null);
    try {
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
              resource: {
                resource_id: props.novelId,
                resource_type: 'novel',
                source_revision: props.novelRevision!,
                novel_id: props.novelId,
              },
              instruction: instruction.trim(),
              definition_id: definition!.id,
              ...(workflowId ? { workflow_id: workflowId } : {}),
              model_id: selectedModel!.id,
              thinking_enabled: prefs.thinkingEffort !== 'off',
              reasoning_effort: prefs.thinkingEffort as CreateRunInput['reasoning_effort'],
              service_tier: prefs.serviceTier,
              fast_mode: prefs.serviceTier === 'fast' || prefs.serviceTier === 'ultrafast',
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
              instruction: instruction.trim(),
              definition_id: definition!.id,
              ...(workflowId ? { workflow_id: workflowId } : {}),
              model_id: selectedModel!.id,
              thinking_enabled: prefs.thinkingEffort !== 'off',
              reasoning_effort: prefs.thinkingEffort as CreateRunInput['reasoning_effort'],
              service_tier: prefs.serviceTier,
              fast_mode: prefs.serviceTier === 'fast' || prefs.serviceTier === 'ultrafast',
            },
          };
        }
      }
      const url = new URL(window.location.href);
      url.searchParams.set('agentCreate', createIntent.current.key);
      if (!isNovelTask && props.chapterId) url.searchParams.set('agentChapter', props.chapterId);
      window.history.replaceState(window.history.state, '', url);
      const created = await api.agent.createRun(createIntent.current.body, createIntent.current.key);
      setVerifiedRunId(created.id);
      setScopeUnknown(false);
      setViewingNodeId(null);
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

  const panelStyle: React.CSSProperties | undefined = isDesktop
    ? { width: `${drawerWidth}px` }
    : !isDesktop && (isSheetDragging || sheetDragOffset > 0)
      ? { transform: `translateY(${sheetDragOffset}px)`, transition: isSheetDragging ? 'none' : 'transform 220ms var(--ease-fluid)' }
      : undefined;

  const activeRunStatus = status ?? run?.status ?? null;
  const isRunActive = Boolean(activeRunStatus && !terminalRun(activeRunStatus));
  const runStatusBadgeVariant =
    activeRunStatus === 'succeeded' || activeRunStatus === 'completed'
      ? 'success'
      : activeRunStatus === 'failed' || activeRunStatus === 'cancelled'
        ? 'danger'
        : activeRunStatus === 'waiting_approval' || activeRunStatus === 'waiting_clarification'
          ? 'warning'
          : 'info';

  const nodes = useMemo(() => {
    if (snapshot && snapshot.nodeStates.size > 0) return Array.from(snapshot.nodeStates.values());
    return run?.nodes ?? [];
  }, [snapshot, run?.nodes]);

  const viewingNode = viewingNodeId
    ? nodes.find((n) => ('node_id' in n ? n.node_id : n.id) === viewingNodeId) ?? null
    : null;

  const pendingQuestions = run?.pending_questions ?? [];
  const safeQuestionIdx = Math.min(activeQuestionTab, Math.max(0, pendingQuestions.length - 1));
  const currentQuestion = pendingQuestions[safeQuestionIdx] ?? null;
  const activeTools = snapshot ? Array.from(snapshot.activeTools.entries()) : [];
  const completedTools = snapshot?.completedTools ?? [];
  const usage = snapshot?.usage;
  const totalSteps = completedTools.length + activeTools.length;
  const streamElapsedSec =
    snapshot?.streamStartedAt && snapshot?.lastEventAt && snapshot.lastEventAt > snapshot.streamStartedAt
      ? (snapshot.lastEventAt - snapshot.streamStartedAt) / 1000
      : 0;
  const tokensPerSec =
    usage && usage.output_tokens > 0 && streamElapsedSec > 0.05
      ? (usage.output_tokens / streamElapsedSec).toFixed(1)
      : null;

  const workbenchOverlay = (
    <div
      hidden={!props.open}
      aria-hidden={!props.open || undefined}
      className={props.open ? 'fixed inset-0 z-40 flex items-end sm:items-stretch sm:justify-end' : 'hidden'}
      role='presentation'
    >
      <div className='fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs inklore-backdrop-enter' onClick={attemptClose} aria-hidden='true' />

      <section
        ref={panel}
        tabIndex={-1}
        style={panelStyle}
        className={cn(
          'relative z-10 flex w-full min-w-0 flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.28)] overflow-hidden focus:outline-none',
          'max-h-[88dvh] rounded-t-2xl border-t border-x',
          'sm:h-full sm:max-h-none sm:rounded-none sm:rounded-l-2xl sm:border-t-0 sm:border-r-0 sm:border-l',
          shake && 'inklore-shake'
        )}
        role='dialog'
        aria-modal='true'
        aria-labelledby='agent-workbench-title'
      >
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
          className='hidden sm:flex group absolute left-0 top-0 bottom-0 z-20 w-[6px] cursor-col-resize items-center justify-center select-none focus-visible:outline-none'
        >
          <span aria-hidden='true' className={cn('h-full w-[2px] transition-colors', isResizing ? 'bg-[var(--action-primary)]' : 'bg-transparent group-hover:bg-[var(--action-primary)]')} />
        </div>

        <div onPointerDown={(e) => startSheetDrag(e, true)} className='sm:hidden flex items-center justify-center pt-2.5 pb-1 shrink-0 cursor-grab active:cursor-grabbing touch-none select-none'>
          <span aria-hidden='true' className='block w-[36px] h-[4px] rounded-full bg-[var(--border-decorative)]' />
        </div>

        <header className='flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4'>
          <div className='flex min-w-0 items-center gap-2'>
            <h2 id='agent-workbench-title' className='truncate text-xs font-bold text-[var(--text-primary)]'>
              {t('agentWorkbench.title')}
            </h2>
            {activeRunStatus ? <Badge size='sm' variant={runStatusBadgeVariant}>{t(`agentState.${activeRunStatus}`)}</Badge> : null}
            {isDesktop && props.chapterRevision !== null ? <span className='font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]'>rev.{props.chapterRevision}</span> : null}
          </div>
          <div className='flex items-center gap-1'>
            <button
              type='button'
              onClick={() => openSettings('billing')}
              title={
                state.wallet
                  ? `${t('agentWorkbench.walletBalance')}: ${formatUsdFromNano(state.wallet.wallet.balance_nano_usd)} · ${state.wallet.wallet.group_code} (${state.wallet.group_ratio}x)`
                  : state.walletError != null
                    ? t('agentWorkbench.walletLoadFailed')
                    : t('agentWorkbench.walletLoading')
              }
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] font-semibold tabular-nums transition-colors',
                state.walletError != null && !state.wallet
                  ? 'border-[var(--status-danger)]/40 bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                  : state.wallet?.wallet.status === 'frozen'
                    ? 'border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]'
              )}
            >
              <Wallet size={11} aria-hidden='true' />
              {state.walletLoading && !state.wallet ? (
                <span>{t('agentWorkbench.walletHeaderLoading')}</span>
              ) : state.wallet ? (
                <>
                  <span className='font-mono text-[var(--text-primary)]'>
                    {formatUsdFromNano(state.wallet.wallet.balance_nano_usd)}
                  </span>
                  <span className='hidden md:inline text-[var(--text-muted)]'>
                    · {state.wallet.wallet.group_code} ({state.wallet.group_ratio}x)
                  </span>
                </>
              ) : state.walletError != null ? (
                <span>{t('agentWorkbench.walletHeaderError')}</span>
              ) : (
                <span>{t('agentWorkbench.walletBalance')}</span>
              )}
            </button>
            {run && terminalRun(activeRunStatus ?? run.status) ? (
              <Button
                type='button'
                variant='ghost'
                size='sm'
                icon={<RefreshCw size={13} />}
                onClick={() => {
                  state.clear(); state.setError(null); setSourceHash(''); setSourceVerified(false); setSourceSnapshot('');
                  setSourceSelection(null); setVerifiedRunId(null); setScopeUnknown(false);
                  setViewingNodeId(null); cancelIntent.current = null;
                }}
              >
                {t('agentWorkbench.newRun')}
              </Button>
            ) : null}
            <Button type='button' variant='ghost' size='icon' onClick={() => openSettings('layout')} aria-label='工作台设置' title='工作台设置与动效方案'>
              <Settings size={15} />
            </Button>
            <Button type='button' variant='ghost' size='icon' onClick={attemptClose} aria-label={t('common.close')}>
              <X size={15} />
            </Button>
          </div>
        </header>

        {viewingNode ? (
          <div className='flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-gold-subtle)]/55 px-4 py-1.5'>
            <button type='button' className='inline-flex items-center gap-1.5 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]' onClick={() => setViewingNodeId(null)}>
              <ArrowLeft size={12} />
              <span>返回主控会话</span>
            </button>
            <span className='text-[11px] font-semibold text-[var(--action-primary)]'>
              {'node_id' in viewingNode ? viewingNode.node_id : viewingNode.role || viewingNode.id} · {viewingNode.status}
            </span>
          </div>
        ) : null}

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

        <div ref={contentRef} onPointerDown={(e) => startSheetDrag(e, false)} className='flex-1 overflow-y-auto px-4 py-4 space-y-4'>
          {offline ? <p className='rounded-lg bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]' role='status'>{t('agentWorkbench.offline')}</p> : null}
          {state.denied ? <p className='rounded-lg bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]' role='alert'>{t('agentQuestion.denied')}</p> : null}
          {state.restoring ? <p className='text-xs text-[var(--text-secondary)]' role='status'>{t('agentQuestion.restoring')}</p> : null}
          {state.error != null ? <ErrorPresenter error={state.error} variant='inline' onRetry={run || state.restoreId ? () => void state.refresh().catch(() => {}) : undefined} /> : null}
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
            <section className='space-y-2.5 rounded-xl bg-[var(--bg-surface)]/80 p-3.5 text-xs'>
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

          {!run && !state.denied && !state.restoring && !recoveringCreate ? (
            <div className='flex flex-col gap-3 py-6 text-xs text-[var(--text-secondary)]'>
              <div className='text-sm font-semibold text-[var(--text-primary)]'>{t('agentWorkbench.description')}</div>
              {catalogLoading ? <p>{t('agentWorkbench.loadingCatalog')}</p> : null}
              {catalogReady && !catalogLoading && (catalog.definitions.length === 0 || catalog.policies.length === 0) ? <p className='text-[var(--text-muted)]'>{t('agentQuestion.emptyPolicies')}</p> : null}
              {catalogReady && !catalogLoading && catalog.definitions.length > 0 && catalog.policies.length > 0 && legalKinds.length === 0 ? <p className='text-[var(--text-muted)]'>{!hasChapterResource ? t('agentWorkbench.needChapterForTask') : t('agentWorkbench.unsupportedTask')}</p> : null}
              {policy ? <p className='font-mono text-[11px] tabular-nums text-[var(--text-muted)]'>{t('agentQuestion.policyBudget', policy.version, policy.budget.max_output_tokens, policy.budget.timeout_seconds)}</p> : null}
            </div>
          ) : null}

          {run ? (
            <div className='space-y-4'>
              {scopeUnknown || (sourceUnavailable && !sourceHash) ? (
                <div role='alert' className='flex items-center justify-between gap-2 rounded-lg bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]'>
                  <span>{t('agentQuestion.sourceUnavailable')}</span>
                  <Button size='sm' variant='outline' disabled={offline} onClick={() => setSourceRefresh((v) => v + 1)}>{t('common.refresh')}</Button>
                </div>
              ) : null}

              <div className='flex justify-end'>
                <div className='max-w-[88%] rounded-2xl rounded-br-sm bg-[var(--action-primary)] px-3.5 py-2 text-xs leading-relaxed text-[var(--action-on-primary)]'>
                  {instruction.trim() || `${taskKind || 'agent_run'} · ${run.id.slice(0, 8)}`}
                </div>
              </div>

              {snapshot?.reasoningSummary || isRunActive ? (
                <div className='flex flex-col'>
                  <button type='button' className='flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-subtle)]/60' onClick={() => setThinkOpen((v) => !v)}>
                    <span className='flex items-center gap-2 font-semibold text-[var(--text-primary)]'>
                      <AgentMotionIcon kind='think' pack={prefs.animPack} />
                      <span className={isRunActive ? 'ink-shimmer-text' : ''}>{isRunActive ? '主控代理思考与编排中…' : '主控代理思考过程'}</span>
                    </span>
                    <span className='inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]'>{thinkOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}</span>
                  </button>
                  {thinkOpen && snapshot?.reasoningSummary ? (
                    <div className='pl-6 pt-1 text-xs leading-relaxed text-[var(--text-secondary)]'>
                      <div className='rounded-lg bg-[var(--bg-surface)]/75 px-3 py-2 whitespace-pre-wrap'>{snapshot.reasoningSummary}</div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {nodes.length > 0 ? (
                <div className='flex flex-wrap items-center gap-1.5'>
                  {nodes.map((node) => {
                    const nid = 'node_id' in node ? String(node.node_id) : String(node.id);
                    const label = 'role' in node && node.role ? String(node.role) : nid;
                    const st = node.status;
                    const isSel = viewingNodeId === nid;
                    return (
                      <button
                        key={nid}
                        type='button'
                        onClick={() => setViewingNodeId(isSel ? null : nid)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors',
                          isSel ? 'bg-[var(--action-primary)]/14 text-[var(--action-primary)]' : st === 'running' ? 'bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)]' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        {st === 'running' ? <AgentMotionIcon kind='run' pack={prefs.animPack} /> : null}
                        {st === 'pending' || st === 'ready' ? <AgentMotionIcon kind='spawn' pack={prefs.animPack} /> : null}
                        {st === 'succeeded' ? <Check size={11} className='text-[var(--status-success)]' /> : null}
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {activeTools.length > 0 || completedTools.length > 0 ? (
                <div className='flex flex-col gap-1.5'>
                  {activeTools.map(([id, tool]) => (
                    <div key={id} className='flex flex-col gap-1 py-1'>
                      <div className='flex items-center justify-between gap-2 text-xs'>
                        <span className='flex items-center gap-2 font-semibold text-[var(--text-primary)]'>
                          <AgentMotionIcon kind='radar' pack={prefs.animPack} />
                          <span className='ink-shimmer-text'>{t('agentWorkbench.toolRunning', tool.toolName)}</span>
                        </span>
                      </div>
                      <div className='pl-5'><div className='ink-sweep-track'><div className='ink-sweep-bar' /></div></div>
                    </div>
                  ))}
                  {completedTools.map((tool) => (
                    <div key={tool.invocation_id} className='flex items-center justify-between gap-2 py-1 text-xs'>
                      <span className='flex items-center gap-2 text-[var(--text-secondary)]'>
                        <span aria-hidden='true' className={cn('h-1.5 w-1.5 rounded-full shrink-0', tool.success ? 'bg-[var(--status-success)]' : 'bg-[var(--status-danger)]')} />
                        <span>
                          {t('agentWorkbench.toolCompleted', tool.invocation_id, t(tool.success ? 'agentWorkbench.outcome.success' : 'agentWorkbench.outcome.error'))}
                          {tool.error_code ? ` (${tool.error_code})` : ''}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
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
                    disabled={offline || run.status !== 'waiting_clarification'}
                    sourceChanged={currentQuestion.source_revision !== props.chapterRevision}
                    onRefresh={() => state.refresh()}
                    onDenied={state.handleError}
                  />
                </div>
              ) : null}

              {run.status === 'waiting_approval' ? (
                <div className='ink-inline-hitl'>
                  <RunApprovals
                    runId={run.id}
                    runRevision={run.revision}
                    sourceRevision={props.chapterRevision}
                    disabled={offline}
                    onRefresh={() => state.refresh()}
                    onDenied={state.handleError}
                  />
                </div>
              ) : null}

              {snapshot?.textBuffer ? (
                <div className='inklore-brand-serif whitespace-pre-wrap text-sm leading-8 text-[var(--text-primary)]'>
                  {snapshot.textBuffer}
                  {isRunActive ? <span className='ml-1 inline-block h-4 w-0.5 animate-pulse bg-[var(--accent-gold)] align-middle' /> : null}
                </div>
              ) : null}

              {artifacts.map((artifact) => {
                const isNovelArtifact =
                  artifact.kind === 'outline_suggestion' ||
                  artifact.kind === 'worldview_suggestion' ||
                  artifact.target_resource_id === props.novelId;
                return (
                  <div key={artifact.id} className='space-y-2 rounded-xl bg-[var(--bg-surface)]/80 p-3'>
                    <div className='flex items-center justify-between gap-2 text-xs'>
                      <span className='font-semibold text-[var(--text-primary)]'>
                        {isNovelArtifact ? '作品策划产物' : '章节草稿产物'} · {artifact.kind}
                      </span>
                      <span className='font-mono text-[11px] tabular-nums text-[var(--text-muted)]'>{t('agentWorkbench.sourceRevision', artifact.source_revision)}</span>
                    </div>
                    <div className='inklore-brand-serif max-h-48 overflow-auto whitespace-pre-wrap text-sm leading-7 text-[var(--text-primary)]'>
                      {artifact.text_content ?? ''}
                    </div>
                    {isNovelArtifact ? (
                      <div className='flex items-center gap-2'>
                        <Button
                          variant='primary'
                          size='sm'
                          disabled={artifact.is_partial || !artifact.text_content}
                          onClick={() => {
                            if (!artifact.text_content || typeof navigator === 'undefined' || !navigator.clipboard) return;
                            void navigator.clipboard.writeText(artifact.text_content).then(() => {
                              setCopiedArtifactId(artifact.id);
                              window.setTimeout(() => setCopiedArtifactId((prev) => (prev === artifact.id ? null : prev)), 2000);
                            });
                          }}
                        >
                          {copiedArtifactId === artifact.id ? t('ui.copied') : t('agentWorkbench.copyArtifact')}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant='primary'
                        size='sm'
                        disabled={artifact.is_partial || !artifact.text_content || artifact.target_resource_id !== props.chapterId || artifact.source_revision !== props.chapterRevision || !sourceHash || !sourceVerified || verifiedRunId !== run.id || scopeUnknown}
                        onClick={() => setReview(artifact)}
                      >
                        {t('agentWorkbench.reviewAdopt')}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className='shrink-0 bg-[var(--bg-canvas)] px-3.5 pb-2 pt-1.5'>
          <form
            onSubmit={submit}
            className='flex flex-col rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] transition-colors focus-within:border-[var(--action-primary)]'
            onKeyDown={(event) => {
              if (event.key === 'Enter' && ime.shouldBlockKeyAction(event)) { event.preventDefault(); event.stopPropagation(); }
            }}
          >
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
                      <img src={img.dataUrl} alt={img.name} className='h-6 w-6 rounded object-cover' />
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
              <textarea
                id='agent-wb-instruction'
                rows={2}
                maxLength={16000}
                disabled={creating || uncertain || isRunActive}
                placeholder='输入创作指令，按 Enter 发送，Shift+Enter 换行…'
                value={instruction}
                onChange={(e) => { setInstruction(e.target.value); setDraftTouched(true); }}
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
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !ime.isComposingRef.current) {
                    e.preventDefault(); e.currentTarget.form?.requestSubmit();
                  }
                }}
                onCompositionStart={ime.handleCompositionStart}
                onCompositionEnd={ime.handleCompositionEnd}
                className='w-full resize-none border-none bg-transparent text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none'
              />
            </div>

            <div className='flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] px-2 py-1.5'>
              <div className='flex flex-wrap items-center gap-1.5'>
                <select
                  aria-label={t('agentWorkbench.definition')}
                  value={definitionId}
                  disabled={creating || uncertain || isRunActive || catalog.definitions.length === 0}
                  onChange={(e) => { setDefinitionId(e.target.value); setSelectorTouched(true); setDraftTouched(true); }}
                  className='h-6 max-w-[128px] truncate rounded-md border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-2 text-[11px] font-semibold text-[var(--text-primary)] outline-none'
                >
                  {catalog.definitions.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                </select>

                <select
                  aria-label={t('agentQuestion.policy')}
                  value={policyVersionId}
                  disabled={creating || uncertain || isRunActive || policies.length === 0}
                  onChange={(e) => { setPolicyVersionId(e.target.value); setSelectorTouched(true); setDraftTouched(true); }}
                  className='h-6 max-w-[120px] truncate rounded-md bg-[var(--action-primary)]/10 px-2 text-[11px] font-semibold text-[var(--action-primary)] outline-none'
                >
                  {policies.map((p) => <option key={p.policy_version_id} value={p.policy_version_id}>{p.title}</option>)}
                </select>

                <select
                  aria-label={t('agentWorkbench.taskKind')}
                  value={taskKind}
                  disabled={creating || uncertain || isRunActive || legalKinds.length === 0}
                  onChange={(e) => { setTaskKind(e.target.value); setSelectorTouched(true); setDraftTouched(true); }}
                  className='h-6 max-w-[110px] truncate rounded-md bg-[var(--bg-subtle)] px-2 text-[11px] font-semibold text-[var(--text-secondary)] outline-none'
                >
                  {legalKinds.map((k) => <option key={k} value={k}>{taskKindLabel(k)}</option>)}
                </select>
              </div>

              <div className='flex items-center gap-1.5'>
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
                    'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] font-semibold transition-colors',
                    supportsVision
                      ? 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-control)]'
                      : 'cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-muted)] opacity-50'
                  )}
                >
                  <ImagePlus size={12} aria-hidden='true' />
                </button>
                <ModelCapabilityCascade
                  models={modelSpecs}
                  selectedModelId={activeModelId}
                  selectedThinking={prefs.thinkingEffort}
                  selectedTier={prefs.serviceTier}
                  thinkTitle='思考强度'
                  tierTitle='响应速度'
                  thinkLabels={THINK_LABELS}
                  tierLabels={TIER_LABELS}
                  selectionInvalid={selectionInvalid}
                  loading={props.modelsLoaded === false}
                  disabled={creating || uncertain || isRunActive}
                  onSelect={(next) => updatePrefs(next)}
                />
                {isRunActive ? (
                  <button type='button' disabled={cancelling || offline} onClick={() => void cancel()} aria-label={t('agentWorkbench.cancelRun')} className='grid h-6 w-6 place-items-center rounded-md bg-[var(--status-danger)] text-white hover:opacity-90 disabled:opacity-50'>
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
                            ? props.novelRevision === null
                            : !props.chapterId || props.chapterRevision === null)))
                    }
                    aria-label={t('agentWorkbench.createRun')}
                    className='grid h-6 w-6 place-items-center rounded-md bg-[var(--action-primary)] text-[var(--action-on-primary)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40'
                  >
                    <ArrowUp size={13} />
                  </button>
                )}
              </div>
            </div>
            {selectedModel ? (
              <div className='flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 px-2.5 py-1 text-[10px] tabular-nums text-[var(--text-muted)]'>
                <span>
                  {t(
                    'agentWorkbench.tokenSpecsSummary',
                    formatTokenCount(selectedModel.maxInputTokens),
                    formatTokenCount(selectedModel.maxOutputTokens),
                    formatTokenCount(selectedModel.contextWindow)
                  )}
                </span>
                <span className='inline-flex items-center gap-1'>
                  {selectedModel.supportsVision ? (
                    <>
                      <Eye size={10} className='text-[var(--action-primary)]' aria-hidden='true' />
                      <span>{t('agentWorkbench.visionSupported')}</span>
                    </>
                  ) : (
                    <>
                      <EyeOff size={10} aria-hidden='true' />
                      <span>{t('agentWorkbench.attachImageNoVision', selectedModel.label)}</span>
                    </>
                  )}
                </span>
              </div>
            ) : null}
          </form>
        </div>

        <footer className='flex h-7 shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 text-[10.5px] tabular-nums text-[var(--text-muted)]'>
          <div className='flex min-w-0 items-center gap-2'>
            <span className='inline-flex shrink-0 items-center gap-1.5 font-semibold text-[var(--text-primary)]'>
              {isRunActive ? <AgentMotionIcon kind={activeTools.length > 0 ? 'radar' : 'orbit'} pack={prefs.animPack} /> : activeRunStatus === 'waiting_approval' || activeRunStatus === 'waiting_clarification' ? <AgentMotionIcon kind='warn' pack={prefs.animPack} /> : <Check size={12} className='text-[var(--status-success)]' />}
              <span className={isRunActive ? 'ink-shimmer-text' : ''}>{activeRunStatus ? t(`agentState.${activeRunStatus}`) : '就绪'}</span>
            </span>
            {usage || totalSteps > 0 ? (
              <span className='truncate'>
                {[
                  usage ? `输入 ${usage.input_tokens.toLocaleString()}` : null,
                  usage ? `输出 ${usage.output_tokens.toLocaleString()}` : null,
                  usage?.cached_tokens ? `缓存 ${usage.cached_tokens.toLocaleString()}` : null,
                  tokensPerSec ? `${tokensPerSec} tok/s` : null,
                  totalSteps > 0 ? `${totalSteps} 步` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            ) : state.wallet?.recent_receipts?.[0] ? (
              <button
                type='button'
                onClick={() => openSettings('billing')}
                className='truncate text-left hover:text-[var(--text-primary)]'
              >
                {[
                  state.wallet.recent_receipts[0].matched_tier
                    ? `${t('agentWorkbench.receiptTier')} ${state.wallet.recent_receipts[0].matched_tier}`
                    : null,
                  formatUsdFromNano(state.wallet.recent_receipts[0].cost_nano_usd),
                  formatCnyFromMicros(state.wallet.recent_receipts[0].cost_micros),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </button>
            ) : null}
          </div>
          <span className='font-mono text-[10px]'>{drawerWidth}px</span>
        </footer>

        <WorkbenchSettingsModal
          open={settingsOpen}
          prefs={prefs}
          initialTab={settingsInitialTab}
          models={modelSpecs}
          selectedModel={selectedModel}
          selectionInvalid={selectionInvalid}
          wallet={state.wallet}
          walletLoading={state.walletLoading}
          walletError={state.walletError}
          onRefreshWallet={() => void state.refreshWallet()}
          onUpdate={updatePrefs}
          onResetWidths={resetColumnWidths}
          onClose={() => setSettingsOpen(false)}
        />

        {review && !scopeUnknown && verifiedRunId === run?.id ? (
          <ArtifactReviewModal
            open={props.open}
            originalText={sourceSelection?.text ?? sourceSnapshot}
            suggestedText={review.text_content ?? ''}
            actionTitle={t('agentWorkbench.artifactReview')}
            sourceRevision={review.source_revision}
            sourceHash={sourceHash}
            artifactHash={review.content_hash}
            partial={review.is_partial}
            onClose={() => setReview(null)}
            onAdopt={() => { props.onAdopt(review, sourceSelection, sourceSnapshot); setReview(null); }}
          />
        ) : null}
      </section>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(workbenchOverlay, document.body)
    : workbenchOverlay;
}
