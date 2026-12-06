import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bot, RefreshCw, X } from "lucide-react";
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
} from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";
import {
  Badge,
  Button,
  ErrorPresenter,
  cn,
  useImeComposition,
  useUnsavedGuard,
} from "@inklore/ui";
import { getApiSDK } from "@inklore/transport";
import { QuestionCard, RunInspector, RunApprovals } from "@inklore/run-ui";
import { ArtifactReviewModal } from "./ArtifactReviewModal";
import { terminalRun, useAgentRun } from "./useAgentRun";

export interface AgentWorkbenchProps {
  open: boolean;
  novelId: string;
  chapterId: string;
  chapterRevision: number | null;
  chapterText: string;
  models: LlmModel[];
  selectedModelId: string;
  initialSelection?: { text: string; startOffset: number; endOffset: number } | null;
  onClose: () => void;
  onPendingChange?: (pending: boolean) => void;
  onAdopt: (
    artifact: ArtifactView,
    selection: AgentWorkbenchProps["initialSelection"],
    sourceSnapshot: string
  ) => void;
}

type CatalogState = {
  definitions: CatalogDefinition[];
  workflows: CatalogWorkflow[];
  policies: CatalogTaskPolicy[];
};

const emptyCatalog: CatalogState = { definitions: [], workflows: [], policies: [] };

const WORKBENCH_WIDTH_KEY = "inklore.creator.workbenchWidth";
const DEFAULT_WORKBENCH_WIDTH = 480;
const MIN_WORKBENCH_WIDTH = 380;
const MAX_WORKBENCH_WIDTH = 680;
const DISMISS_DISTANCE_PX = 110;
const DISMISS_VELOCITY_PX_PER_MS = 0.45;
const DRAG_START_THRESHOLD_PX = 4;

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function readStoredWidth(): number {
  if (typeof window === "undefined") return DEFAULT_WORKBENCH_WIDTH;
  try {
    const raw = window.localStorage.getItem(WORKBENCH_WIDTH_KEY);
    if (!raw) return DEFAULT_WORKBENCH_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_WORKBENCH_WIDTH;
    return clampWidth(Math.round(parsed), MIN_WORKBENCH_WIDTH, MAX_WORKBENCH_WIDTH);
  } catch {
    return DEFAULT_WORKBENCH_WIDTH;
  }
}

function writeStoredWidth(width: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WORKBENCH_WIDTH_KEY, String(width));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

const hashText = async (value: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value.replace(/\r\n?/g, "\n"))
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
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
  const [catalog, setCatalog] = useState<CatalogState>(emptyCatalog);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [catalogReady, setCatalogReady] = useState(false);
  const [definitionId, setDefinitionId] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [policyVersionId, setPolicyVersionId] = useState("");
  const [taskKind, setTaskKind] = useState("");
  const [instruction, setInstruction] = useState("");
  const [draftTouched, setDraftTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [history, setHistory] = useState<AgentRunSummary[]>([]);
  const [historyChecked, setHistoryChecked] = useState(false);
  const [recoveringCreate, setRecoveringCreate] = useState(() =>
    new URL(window.location.href).searchParams.has("agentCreate")
  );
  const [review, setReview] = useState<ArtifactView | null>(null);
  const [sourceSnapshot, setSourceSnapshot] = useState("");
  const [sourceHash, setSourceHash] = useState("");
  const [verifiedRunId, setVerifiedRunId] = useState<string | null>(null);
  const [scopeUnknown, setScopeUnknown] = useState(false);
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [sourceRefresh, setSourceRefresh] = useState(0);
  const [sourceSelection, setSourceSelection] =
    useState<AgentWorkbenchProps["initialSelection"]>(null);
  const [offline, setOffline] = useState(!navigator.onLine);
  const createIntent = useRef<{ key: string; body: CreateRunInput } | null>(null);
  const cancelIntent = useRef<{ key: string; revision: number } | null>(null);
  const createLock = useRef(false);
  const cancelLock = useRef(false);

  // Desktop resizable drawer + mobile bottom sheet state
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 640px)").matches
      : true
  );
  const [drawerWidth, setDrawerWidth] = useState<number>(readStoredWidth);
  const [isResizing, setIsResizing] = useState(false);
  const [sheetDragOffset, setSheetDragOffset] = useState(0);
  const [isSheetDragging, setIsSheetDragging] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 640px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const isDirty = draftTouched || uncertain || creating || !!createIntent.current;
  const { shake, confirmingDiscard, attemptClose, confirmDiscard, cancelDiscard } =
    useUnsavedGuard({
      dirty: isDirty,
      onClose: props.onClose,
    });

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
      setDefinitionId((current) =>
        definitions.some((item) => item.id === current) ? current : definitions[0]?.id ?? ""
      );
    } catch (cause) {
      if (generation !== catalogGeneration.current) return;
      setCatalogError(cause);
      if (isApiError(cause) && [401, 403].includes(cause.httpStatus)) state.handleError(cause);
    } finally {
      if (generation === catalogGeneration.current) setCatalogLoading(false);
    }
  }, [api, state.handleError]);

  useEffect(() => {
    if (props.open && !state.denied) void loadCatalog();
    return () => {
      catalogGeneration.current++;
    };
  }, [props.open, state.denied, loadCatalog]);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (state.denied) {
      setCatalog(emptyCatalog);
      setCatalogReady(false);
      setInstruction("");
      setDraftTouched(false);
      setSourceSnapshot("");
      setSourceHash("");
      setSourceSelection(null);
      setVerifiedRunId(null);
      setScopeUnknown(false);
      setReview(null);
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
    if (!props.open || review) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.isComposing &&
        !ime.isComposingRef.current &&
        !ime.justEndedRef.current
      ) {
        event.preventDefault();
        attemptClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.open, review, attemptClose, ime]);

  // Desktop left-edge splitter drag
  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDesktop || e.button !== 0) return;
      e.preventDefault();
      const panelEl = panel.current;
      if (!panelEl) return;

      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = "none";
      setIsResizing(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = panelEl.getBoundingClientRect();
        const rawWidth = rect.right - moveEvent.clientX;
        const nextWidth = clampWidth(
          Math.round(rawWidth),
          MIN_WORKBENCH_WIDTH,
          MAX_WORKBENCH_WIDTH
        );
        setDrawerWidth(nextWidth);
        writeStoredWidth(nextWidth);
      };

      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
        setIsResizing(false);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [isDesktop]
  );

  const handleSplitterDoubleClick = useCallback(() => {
    setDrawerWidth(DEFAULT_WORKBENCH_WIDTH);
    writeStoredWidth(DEFAULT_WORKBENCH_WIDTH);
  }, []);

  const handleSplitterKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setDrawerWidth((prev) => {
        const next = clampWidth(prev + 16, MIN_WORKBENCH_WIDTH, MAX_WORKBENCH_WIDTH);
        writeStoredWidth(next);
        return next;
      });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setDrawerWidth((prev) => {
        const next = clampWidth(prev - 16, MIN_WORKBENCH_WIDTH, MAX_WORKBENCH_WIDTH);
        writeStoredWidth(next);
        return next;
      });
    } else if (e.key === "Home") {
      e.preventDefault();
      setDrawerWidth(MIN_WORKBENCH_WIDTH);
      writeStoredWidth(MIN_WORKBENCH_WIDTH);
    } else if (e.key === "End") {
      e.preventDefault();
      setDrawerWidth(MAX_WORKBENCH_WIDTH);
      writeStoredWidth(MAX_WORKBENCH_WIDTH);
    } else if (e.key === "Enter") {
      e.preventDefault();
      setDrawerWidth(DEFAULT_WORKBENCH_WIDTH);
      writeStoredWidth(DEFAULT_WORKBENCH_WIDTH);
    }
  }, []);

  // Mobile 1:1 Pointer Events drag-to-dismiss bottom sheet
  const endSheetDrag = useCallback(
    (shouldDismiss: boolean) => {
      sheetDragRef.current = null;
      setIsSheetDragging(false);
      setSheetDragOffset(0);
      if (shouldDismiss) {
        attemptClose();
      }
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
          if (Math.abs(dy) >= 1) {
            session.active = true;
            setIsSheetDragging(true);
          }
        } else {
          const scrollEl = contentRef.current;
          const atTop = !scrollEl || scrollEl.scrollTop <= 0;
          if (atTop && dy > DRAG_START_THRESHOLD_PX) {
            session.active = true;
            session.startY = e.clientY;
            session.lastY = e.clientY;
            session.lastTime = performance.now();
            setIsSheetDragging(true);
            return;
          }
          if (dy < -DRAG_START_THRESHOLD_PX) {
            sheetDragRef.current = null;
            return;
          }
        }
      }

      if (!session.active) return;
      const now = performance.now();
      const dt = Math.max(1, now - session.lastTime);
      const instantVelocity = (e.clientY - session.lastY) / dt;
      session.velocity = session.velocity * 0.4 + instantVelocity * 0.6;
      session.lastY = e.clientY;
      session.lastTime = now;
      setSheetDragOffset(Math.max(0, e.clientY - session.startY));
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const session = sheetDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      if (!session.active) {
        sheetDragRef.current = null;
        return;
      }
      const finalDy = Math.max(0, e.clientY - session.startY);
      const shouldDismiss =
        e.type === "pointerup" &&
        (finalDy > DISMISS_DISTANCE_PX || session.velocity > DISMISS_VELOCITY_PX_PER_MS);
      endSheetDrag(shouldDismiss);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUpOrCancel);
    window.addEventListener("pointercancel", handlePointerUpOrCancel);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUpOrCancel);
      window.removeEventListener("pointercancel", handlePointerUpOrCancel);
    };
  }, [props.open, isDesktop, endSheetDrag]);

  const startSheetDrag = useCallback(
    (e: React.PointerEvent, fromHandle: boolean) => {
      if (isDesktop || !props.open) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (!fromHandle) {
        const scrollEl = contentRef.current;
        if (scrollEl && scrollEl.scrollTop > 0) return;
      }
      sheetDragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        lastY: e.clientY,
        lastTime: performance.now(),
        velocity: 0,
        fromHandle,
        active: fromHandle,
      };
      if (fromHandle) {
        setIsSheetDragging(true);
      }
    },
    [isDesktop, props.open]
  );

  const definition = catalog.definitions.find((item) => item.id === definitionId);
  const policies = catalog.policies.filter((item) =>
    item.task_kinds.some(
      (kind) =>
        ["chapter_draft", "chapter_rewrite"].includes(kind) &&
        definition?.task_kinds.includes(kind)
    )
  );
  const policy = policies.find((item) => item.policy_version_id === policyVersionId);
  const legalKinds =
    policy?.task_kinds.filter(
      (kind) =>
        ["chapter_draft", "chapter_rewrite"].includes(kind) &&
        definition?.task_kinds.includes(kind)
    ) ?? [];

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
              item.resource?.resource_id === props.chapterId &&
              item.resource?.novel_id === props.novelId
          )
        );
        cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
        if (cursor && seen.has(cursor)) throw new NetworkError("Run history cursor repeated");
        if (cursor) seen.add(cursor);
      } while (cursor && items.length < 20);
      setHistory(items);
      setHistoryChecked(true);
    } catch (cause) {
      state.handleError(cause);
    }
  }, [api, props.chapterId, props.novelId, state.handleError]);

  useEffect(() => {
    if (props.open && recoveringCreate && !run && !state.denied && props.chapterId)
      void restoreHistory();
  }, [props.open, recoveringCreate, run, state.denied, props.chapterId, restoreHistory]);

  const clearCreatePointer = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("agentCreate");
    window.history.replaceState(window.history.state, "", url);
    setRecoveringCreate(false);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      createLock.current ||
      offline ||
      state.denied ||
      ime.isComposingRef.current ||
      ime.justEndedRef.current
    )
      return;
    if (
      !createIntent.current &&
      (!definition ||
        !policy ||
        !catalogReady ||
        !props.chapterRevision ||
        !legalKinds.includes(taskKind) ||
        !instruction.trim() ||
        [...instruction.trim()].length > 8000)
    )
      return;
    createLock.current = true;
    setCreating(true);
    state.setError(null);
    try {
      if (!createIntent.current) {
        const source = props.chapterText.replace(/\r\n?/g, "\n");
        const hash = await hashText(source);
        setSourceSnapshot(source);
        setSourceHash(hash);
        setSourceSelection(props.initialSelection);
        createIntent.current = {
          key: crypto.randomUUID(),
          body: {
            task_kind: taskKind,
            task_policy_version_id: policy!.policy_version_id,
            resource: {
              resource_id: props.chapterId,
              resource_type: "chapter",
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
          },
        };
      }
      const url = new URL(window.location.href);
      url.searchParams.set("agentCreate", createIntent.current.key);
      url.searchParams.set("agentChapter", props.chapterId);
      window.history.replaceState(window.history.state, "", url);
      const created = await api.agent.createRun(
        createIntent.current.body,
        createIntent.current.key
      );
      setVerifiedRunId(created.id);
      setScopeUnknown(false);
      state.adopt(created);
      createIntent.current = null;
      setUncertain(false);
      setDraftTouched(false);
      clearCreatePointer();
    } catch (cause) {
      const unknown =
        isNetworkError(cause) ||
        (isApiError(cause) &&
          (cause.httpStatus >= 500 || cause.code === "platform.operation_in_progress"));
      setUncertain(unknown);
      if (!unknown) {
        createIntent.current = null;
        clearCreatePointer();
      }
      state.handleError(cause);
      if (isApiError(cause) && cause.code === "agent.task_policy_version_changed")
        void loadCatalog();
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
      if (!cancelIntent.current)
        cancelIntent.current = { key: crypto.randomUUID(), revision: current.revision };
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
      if (
        isApiError(cause) &&
        cause.httpStatus === 409 &&
        cause.code !== "platform.operation_in_progress"
      ) {
        cancelIntent.current = null;
        void state.refresh().catch(() => {});
      }
    } finally {
      cancelLock.current = false;
      setCancelling(false);
    }
  };

  useEffect(() => {
    if (!run?.resource || (verifiedRunId === run.id && sourceHash) || props.chapterRevision === null)
      return;
    if (run.resource.source_revision !== props.chapterRevision) {
      setSourceHash("");
      setVerifiedRunId(null);
      setSourceUnavailable(true);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const value = await api.content.getChapterBody(props.chapterId);
        const body = value.body.replace(/\r\n?/g, "\n");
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
          setSourceHash("");
          setVerifiedRunId(null);
          setSourceUnavailable(true);
          return;
        }
        // Historical runs without a persisted selection may have been partial
        // rewrites. Never treat missing scope as whole-chapter consent.
        setScopeUnknown(!selected && !run.resource!.selection_scope_verified);
        setSourceUnavailable(false);
        setSourceSnapshot(body);
        setSourceHash(digest);
        setVerifiedRunId(run.id);
        setSourceSelection(
          selected
            ? {
                startOffset: selected.start_offset,
                endOffset: selected.end_offset,
                text: codepoints.slice(selected.start_offset, selected.end_offset).join(""),
              }
            : null
        );
      } catch (cause) {
        if (alive) {
          setSourceHash("");
          setVerifiedRunId(null);
          setSourceUnavailable(true);
          state.handleError(cause);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [
    run?.id,
    props.chapterId,
    props.chapterRevision,
    api,
    sourceHash,
    sourceRefresh,
    verifiedRunId,
    state.handleError,
  ]);

  const fieldControlClass =
    "w-full min-w-0 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-control)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)] disabled:opacity-50 transition-colors";

  const panelStyle: React.CSSProperties | undefined = isDesktop
    ? { width: `${drawerWidth}px` }
    : !isDesktop && (isSheetDragging || sheetDragOffset > 0)
      ? {
          transform: `translateY(${sheetDragOffset}px)`,
          transition: isSheetDragging ? "none" : "transform 220ms var(--ease-fluid)",
        }
      : undefined;

  const activeRunStatus = status ?? run?.status ?? null;
  const runStatusBadgeVariant =
    activeRunStatus === "succeeded" || activeRunStatus === "completed"
      ? "success"
      : activeRunStatus === "failed" || activeRunStatus === "cancelled"
        ? "danger"
        : activeRunStatus === "waiting_approval" || activeRunStatus === "waiting_clarification"
          ? "warning"
          : "info";

  // Keep the owner question subtree mounted while consulting the chapter so
  // drafts and unknown-response idempotency intents remain in memory only.
  return (
    <div
      hidden={!props.open}
      aria-hidden={!props.open || undefined}
      className={
        props.open
          ? "fixed inset-0 z-40 flex items-end sm:items-stretch sm:justify-end"
          : "hidden"
      }
      role="presentation"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs inklore-backdrop-enter"
        onClick={attemptClose}
        aria-hidden="true"
      />

      {/* Resizable Desktop Right Drawer / Mobile Bottom Sheet */}
      <section
        ref={panel}
        tabIndex={-1}
        style={panelStyle}
        className={cn(
          "relative z-10 flex w-full min-w-0 flex-col bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.28)] overflow-hidden focus:outline-none",
          // Mobile Bottom Sheet
          "max-h-[88dvh] rounded-t-2xl border-t border-x",
          // Desktop Right Panel
          "sm:h-full sm:max-h-none sm:rounded-none sm:rounded-l-2xl sm:border-t-0 sm:border-r-0 sm:border-l",
          shake && "inklore-shake"
        )}
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-workbench-title"
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            const items = Array.from(
              panel.current?.querySelectorAll<HTMLElement>(
                'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]'
              ) ?? []
            ).filter((item) => item.offsetParent !== null);
            if (
              items.length &&
              event.shiftKey &&
              (document.activeElement === items[0] || document.activeElement === panel.current)
            ) {
              event.preventDefault();
              items[items.length - 1].focus();
            } else if (
              items.length &&
              !event.shiftKey &&
              document.activeElement === items[items.length - 1]
            ) {
              event.preventDefault();
              items[0].focus();
            }
          }
        }}
      >
        {/* Desktop Left-Edge 6px Resizable Splitter */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("workbench.resizeLabel")}
          aria-valuenow={drawerWidth}
          aria-valuemin={MIN_WORKBENCH_WIDTH}
          aria-valuemax={MAX_WORKBENCH_WIDTH}
          tabIndex={0}
          title={t("workbench.resizeTitle", drawerWidth, DEFAULT_WORKBENCH_WIDTH)}
          onPointerDown={handleSplitterPointerDown}
          onDoubleClick={handleSplitterDoubleClick}
          onKeyDown={handleSplitterKeyDown}
          className="hidden sm:flex group absolute left-0 top-0 bottom-0 z-20 w-[6px] cursor-col-resize items-center justify-center select-none focus-visible:outline-none"
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-full w-[2px] transition-colors",
              isResizing
                ? "bg-[var(--action-primary)]"
                : "bg-transparent group-hover:bg-[var(--action-primary)] group-focus-visible:bg-[var(--action-primary)]"
            )}
          />
        </div>

        {/* Mobile Drag Handle */}
        <div
          onPointerDown={(e) => startSheetDrag(e, true)}
          className="sm:hidden flex items-center justify-center pt-2.5 pb-1 shrink-0 cursor-grab active:cursor-grabbing touch-none select-none"
          data-drawer-drag-handle="true"
        >
          <span
            aria-hidden="true"
            className="block w-[36px] h-[4px] rounded-full bg-[var(--border-decorative)]"
          />
        </div>

        {/* Header */}
        <header className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 sm:px-6 pt-3 sm:pt-4 pb-3.5 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--action-primary)]/12 text-[var(--action-primary)]">
                <Bot size={15} aria-hidden="true" />
              </span>
              <h2
                id="agent-workbench-title"
                className="text-base font-semibold tracking-tight text-[var(--text-primary)] truncate"
              >
                {t("agentWorkbench.title")}
              </h2>
              {isDesktop && (
                <span className="hidden md:inline-block font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  rev.{props.chapterRevision ?? "—"}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t("agentWorkbench.description")}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={attemptClose}
            aria-label={t("common.close")}
            title={t("common.close")}
            className="-mr-1.5 -mt-0.5 shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </header>

        {/* Inline Unsaved Confirm Bar */}
        {confirmingDiscard && (
          <div
            role="alert"
            className="px-5 sm:px-6 py-3 bg-[var(--bg-subtle)] border-b border-[var(--status-warning)]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle
                className="w-4 h-4 text-[var(--status-warning)] shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  {t("ui.unsavedTitle")}
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {t("ui.unsavedDesc")}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 shrink-0">
              <Button type="button" variant="outline" size="sm" onClick={cancelDiscard}>
                {t("ui.unsavedKeepEditing")}
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={confirmDiscard}
              >
                {t("ui.unsavedDiscard")}
              </Button>
            </div>
          </div>
        )}

        {/* Scrollable Body */}
        <div
          ref={contentRef}
          onPointerDown={(e) => startSheetDrag(e, false)}
          className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4"
        >
          {offline && (
            <p
              className="rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 p-3 text-xs text-[var(--status-warning)]"
              role="status"
            >
              {t("agentWorkbench.offline")}
            </p>
          )}
          {state.denied && (
            <p
              className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 p-3 text-xs text-[var(--status-danger)]"
              role="alert"
            >
              {t("agentQuestion.denied")}
            </p>
          )}
          {state.restoring && (
            <p
              className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/60 p-3 text-xs text-[var(--text-secondary)]"
              role="status"
            >
              {t("agentQuestion.restoring")}
            </p>
          )}
          {state.error != null && (
            <ErrorPresenter
              error={state.error}
              variant="inline"
              onRetry={
                run || state.restoreId ? () => void state.refresh().catch(() => {}) : undefined
              }
            />
          )}

          {!run && !state.denied && !state.restoring && recoveringCreate && (
            <section className="space-y-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-4 text-sm">
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {t("agentQuestion.restoreCreate")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={offline} onClick={() => void restoreHistory()}>
                  {t("common.refresh")}
                </Button>
                {history.map((item) => (
                  <Button
                    key={item.id}
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void state
                        .refresh(item.id)
                        .then((value) => {
                          if (value) clearCreatePointer();
                        })
                        .catch(() => {})
                    }
                  >
                    {t("agentQuestion.resume", item.id, t(`agentState.${item.status}`))}
                  </Button>
                ))}
              </div>
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                {t("agentQuestion.abandonCreateNotice")}
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={!historyChecked || offline}
                onClick={() => {
                  createIntent.current = null;
                  setUncertain(false);
                  state.setError(null);
                  clearCreatePointer();
                }}
              >
                {t("agentQuestion.abandonCreate")}
              </Button>
            </section>
          )}

          {!run && !state.denied && !state.restoring && !state.restoreId && !recoveringCreate && (
            <>
              {catalogError != null && (
                <ErrorPresenter
                  error={catalogError}
                  variant="inline"
                  onRetry={() => void loadCatalog()}
                />
              )}
              {catalogLoading && (
                <p role="status" className="text-xs text-[var(--text-muted)]">
                  {t("agentWorkbench.loadingCatalog")}
                </p>
              )}
              {catalogReady &&
                !catalogLoading &&
                (catalog.definitions.length === 0 || catalog.policies.length === 0) && (
                  <p className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-4 text-xs text-[var(--text-secondary)]">
                    {t("agentQuestion.emptyPolicies")}
                  </p>
                )}
              {catalogReady &&
                !catalogLoading &&
                catalog.definitions.length > 0 &&
                catalog.policies.length > 0 && (
                  <form
                    onSubmit={submit}
                    className="space-y-4"
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && ime.shouldBlockKeyAction(event)) {
                        event.preventDefault();
                        event.stopPropagation();
                      }
                    }}
                  >
                    {props.initialSelection && (
                      <div className="rounded-xl border border-[var(--action-primary)]/30 bg-[var(--action-primary)]/8 p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--action-primary)]">
                            {t(
                              "agentWorkbench.selectionCount",
                              Array.from(props.initialSelection.text).length
                            )}
                          </span>
                          <Badge size="sm" variant="info" className="font-mono tabular-nums">
                            {props.initialSelection.startOffset}–{props.initialSelection.endOffset}
                          </Badge>
                        </div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {t("agentWorkbench.selectionBound")}
                        </p>
                      </div>
                    )}

                    <fieldset disabled={creating || uncertain} className="space-y-3.5 min-w-0">
                      <div className="space-y-1.5 text-sm">
                        <label
                          htmlFor="agent-wb-definition"
                          className="block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          {t("agentWorkbench.definition")}
                        </label>
                        <select
                          id="agent-wb-definition"
                          className={fieldControlClass}
                          value={definitionId}
                          onChange={(event) => {
                            setDefinitionId(event.target.value);
                            setPolicyVersionId("");
                            setTaskKind("");
                            setDraftTouched(true);
                          }}
                          required
                        >
                          {catalog.definitions.map((item) => (
                            <option value={item.id} key={item.id}>
                              {item.title} · {item.version_id}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5 text-sm">
                        <label
                          htmlFor="agent-wb-policy"
                          className="block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          {t("agentQuestion.policy")}
                        </label>
                        <select
                          id="agent-wb-policy"
                          className={fieldControlClass}
                          value={policyVersionId}
                          onChange={(event) => {
                            setPolicyVersionId(event.target.value);
                            setTaskKind("");
                            setDraftTouched(true);
                          }}
                          required
                        >
                          <option value="">{t("common.select")}</option>
                          {policies.map((item) => (
                            <option value={item.policy_version_id} key={item.policy_version_id}>
                              {item.title} · v{item.version}
                            </option>
                          ))}
                        </select>
                      </div>

                      {policy && (
                        <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs break-words tabular-nums text-[var(--text-secondary)]">
                          {t(
                            "agentQuestion.policyBudget",
                            policy.version,
                            policy.budget.max_output_tokens,
                            policy.budget.timeout_seconds
                          )}
                        </p>
                      )}

                      <div className="space-y-1.5 text-sm">
                        <label
                          htmlFor="agent-wb-task-kind"
                          className="block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          {t("agentWorkbench.taskKind")}
                        </label>
                        <select
                          id="agent-wb-task-kind"
                          className={fieldControlClass}
                          value={taskKind}
                          onChange={(event) => {
                            setTaskKind(event.target.value);
                            setDraftTouched(true);
                          }}
                          required
                        >
                          <option value="">{t("common.select")}</option>
                          {legalKinds.map((kind) => (
                            <option key={kind} value={kind}>
                              {kind}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5 text-sm">
                        <label
                          htmlFor="agent-wb-workflow"
                          className="block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          {t("agentWorkbench.workflow")}
                        </label>
                        <select
                          id="agent-wb-workflow"
                          className={fieldControlClass}
                          value={workflowId}
                          onChange={(event) => {
                            setWorkflowId(event.target.value);
                            setDraftTouched(true);
                          }}
                        >
                          <option value="">{t("agentWorkbench.noWorkflow")}</option>
                          {catalog.workflows.map((item) => (
                            <option value={item.id} key={item.id}>
                              {item.title} · {item.version_id}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="agent-wb-instruction"
                            className="block text-xs font-medium text-[var(--text-secondary)]"
                          >
                            {t("agentWorkbench.instruction")}
                          </label>
                          <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                            {[...instruction.trim()].length} / 8,000
                          </span>
                        </div>
                        <textarea
                          id="agent-wb-instruction"
                          className={cn(fieldControlClass, "min-h-28 resize-y leading-relaxed")}
                          maxLength={16000}
                          value={instruction}
                          onChange={(event) => {
                            setInstruction(event.target.value);
                            setDraftTouched(true);
                          }}
                          onCompositionStart={ime.handleCompositionStart}
                          onCompositionEnd={ime.handleCompositionEnd}
                          required
                        />
                      </div>
                    </fieldset>

                    {[...instruction.trim()].length > 8000 && (
                      <p
                        role="alert"
                        className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 px-3 py-2 text-xs text-[var(--status-danger)]"
                      >
                        {t("agentQuestion.instructionLimit")}
                      </p>
                    )}
                    {uncertain && (
                      <p
                        role="status"
                        className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 px-3 py-2 text-xs text-[var(--status-warning)]"
                      >
                        {t("agentQuestion.createUnknown")}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="submit"
                        variant="primary"
                        loading={creating}
                        disabled={offline || (!uncertain && (!taskKind || !policy))}
                      >
                        {t(uncertain ? "agentQuestion.retryCreate" : "agentWorkbench.createRun")}
                      </Button>
                      {draftTouched && (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={creating || uncertain}
                          onClick={() => {
                            createIntent.current = null;
                            setInstruction("");
                            setDefinitionId(catalog.definitions[0]?.id ?? "");
                            setWorkflowId("");
                            setPolicyVersionId("");
                            setTaskKind("");
                            setDraftTouched(false);
                          }}
                        >
                          {t("common.cancel")}
                        </Button>
                      )}
                    </div>
                  </form>
                )}
            </>
          )}

          {run && (
            <div className="space-y-4">
              {scopeUnknown && (
                <p
                  role="alert"
                  className="rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 p-3 text-xs text-[var(--status-warning)]"
                >
                  {t("agentQuestion.sourceUnavailable")}
                </p>
              )}
              {sourceUnavailable && !sourceHash && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 p-3 text-xs space-y-2"
                >
                  <p className="text-[var(--text-primary)]">
                    {t("agentQuestion.sourceUnavailable")}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={offline}
                    onClick={() => setSourceRefresh((value) => value + 1)}
                  >
                    {t("common.refresh")}
                  </Button>
                </div>
              )}
              {state.stale && (
                <p
                  role="status"
                  className="rounded-lg border border-[var(--status-warning)]/30 bg-[var(--status-warning)]/10 px-3 py-2 text-xs text-[var(--status-warning)]"
                >
                  {t("agentWorkbench.stale")}
                </p>
              )}
              {state.connection === "reconnecting" && (
                <p
                  role="status"
                  className="rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/60 px-3 py-2 text-xs text-[var(--text-secondary)]"
                >
                  {t("agentWorkbench.reconnecting")}
                </p>
              )}

              <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/50 p-3.5 text-sm break-words space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <Bot size={16} className="text-[var(--action-primary)] shrink-0" />
                    <span>
                      {t("agentWorkbench.runStatus", t(`agentState.${status ?? run.status}`))}
                    </span>
                  </div>
                  <Badge size="sm" variant={runStatusBadgeVariant}>
                    {t(`agentState.${status ?? run.status}`)}
                  </Badge>
                </div>
                <p className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                  {t("agentQuestion.frozenPolicy", run.policy_version_id)}
                </p>
              </div>

              {run.pending_questions.map((question) => (
                <QuestionCard
                  key={question.id}
                  question={question}
                  disabled={offline || run.status !== "waiting_clarification"}
                  sourceChanged={question.source_revision !== props.chapterRevision}
                  onRefresh={() => state.refresh()}
                  onDenied={state.handleError}
                />
              ))}

              {snapshot && (
                <RunInspector
                  mode="owner"
                  runId={run.id}
                  status={status ?? run.status}
                  textBuffer={snapshot.textBuffer}
                  reasoningSummary={snapshot.reasoningSummary}
                  nodes={Array.from(snapshot.nodeStates.values())}
                  usage={snapshot.usage}
                />
              )}

              {run.status === "waiting_approval" && (
                <RunApprovals
                  runId={run.id}
                  runRevision={run.revision}
                  sourceRevision={props.chapterRevision}
                  disabled={offline}
                  onRefresh={() => state.refresh()}
                  onDenied={state.handleError}
                />
              )}

              {snapshot &&
                Array.from(snapshot.activeTools).map(([id, tool]) => (
                  <div
                    key={id}
                    className="flex items-center gap-2.5 rounded-xl border border-[var(--accent-gold)]/45 bg-[var(--accent-gold-subtle)] px-3 py-2 text-xs break-words text-[var(--accent-gold-text)] inklore-stagger-item"
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full bg-[var(--accent-gold)] inklore-pulse-gold shrink-0"
                    />
                    <span className="font-medium">
                      {t("agentWorkbench.toolRunning", tool.toolName)}
                    </span>
                  </div>
                ))}

              {snapshot?.completedTools.map((tool, idx) => (
                <div
                  key={tool.invocation_id}
                  style={{ "--stagger-index": idx } as React.CSSProperties}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs break-words inklore-stagger-item ${
                    tool.success
                      ? "border-[var(--status-success)]/30 bg-[var(--status-success)]/6 text-[var(--text-secondary)]"
                      : "border-[var(--status-warning)]/40 bg-[var(--status-warning)]/8 text-[var(--text-primary)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      tool.success ? "bg-[var(--status-success)]" : "bg-[var(--status-warning)]"
                    }`}
                  />
                  <span>
                    {t(
                      "agentWorkbench.toolCompleted",
                      tool.invocation_id,
                      t(
                        tool.success
                          ? "agentWorkbench.outcome.success"
                          : "agentWorkbench.outcome.error"
                      )
                    )}
                    {tool.error_code && ` (${tool.error_code})`}
                  </span>
                </div>
              ))}

              {snapshot?.isTruncated && (
                <p className="text-xs text-[var(--status-warning)]">
                  {t("agentWorkbench.partialStream")}
                </p>
              )}

              {!terminalRun(status ?? run.status) && (
                <Button
                  variant="outline"
                  size="sm"
                  loading={cancelling}
                  disabled={offline}
                  onClick={() => void cancel()}
                >
                  {t("agentWorkbench.cancelRun")}
                </Button>
              )}

              {status === "succeeded" && artifacts.length === 0 && (
                <p className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-subtle)]/30 p-4 text-xs text-[var(--text-muted)]">
                  {t("agentWorkbench.emptyArtifacts")}
                </p>
              )}

              {artifacts.map((artifact) => (
                <article
                  key={artifact.id}
                  className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 space-y-2.5 break-words"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-xs font-semibold text-[var(--text-primary)]">
                      {artifact.kind}
                    </strong>
                    <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                      {t("agentWorkbench.sourceRevision", artifact.source_revision)}
                    </Badge>
                  </div>
                  <pre className="max-h-40 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-primary)]">
                    {artifact.text_content ?? ""}
                  </pre>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={
                      artifact.is_partial ||
                      !artifact.text_content ||
                      artifact.target_resource_id !== props.chapterId ||
                      artifact.source_revision !== props.chapterRevision ||
                      !sourceHash ||
                      verifiedRunId !== run.id ||
                      scopeUnknown
                    }
                    onClick={() => setReview(artifact)}
                  >
                    {t("agentWorkbench.reviewAdopt")}
                  </Button>
                </article>
              ))}

              {terminalRun(status ?? run.status) && (
                <Button
                  variant="outline"
                  size="sm"
                  icon={<RefreshCw size={14} />}
                  onClick={() => {
                    state.clear();
                    state.setError(null);
                    setSourceHash("");
                    setSourceSnapshot("");
                    setSourceSelection(null);
                    setVerifiedRunId(null);
                    setScopeUnknown(false);
                    cancelIntent.current = null;
                  }}
                >
                  {t("agentWorkbench.newRun")}
                </Button>
              )}
            </div>
          )}
        </div>

        {review && !scopeUnknown && verifiedRunId === run?.id && (
          <ArtifactReviewModal
            open={props.open}
            originalText={sourceSelection?.text ?? sourceSnapshot}
            suggestedText={review.text_content ?? ""}
            actionTitle={t("agentWorkbench.artifactReview")}
            sourceRevision={review.source_revision}
            sourceHash={sourceHash}
            artifactHash={review.content_hash}
            partial={review.is_partial}
            onClose={() => setReview(null)}
            onAdopt={() => {
              props.onAdopt(review, sourceSelection, sourceSnapshot);
              setReview(null);
            }}
          />
        )}
      </section>
    </div>
  );
}
