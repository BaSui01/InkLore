import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type AgentRun, type ArtifactView, type WorkspaceChangedPayload, isApiError } from "@inklore/contracts";
import { getApiSDK, reportSafeDiagnostic, StreamClient, RunEventBuffer, type AggregatedRunState, type ConnectionState, type StreamSubscription } from "@inklore/transport";
import { getCreatorWalletSummary, type CreatorWalletSummary } from "../api/llm";

export const terminalRun = (status: AgentRun["status"]) => ["succeeded", "completed", "failed", "cancelled"].includes(status);

/** Only a resource ID is retained in the URL; prompts, answers and tokens stay out. */
function runPointer(id: string | null, chapterId?: string) {
  const url = new URL(window.location.href);
  if (id) { url.searchParams.set("agentRun", id); if (chapterId) url.searchParams.set("agentChapter", chapterId); } else { url.searchParams.delete("agentRun"); url.searchParams.delete("agentCreate"); url.searchParams.delete("agentChapter"); }
  window.history.replaceState(window.history.state, "", url);
}

export function useAgentRun(
  open: boolean,
  novelId: string,
  chapterId: string,
  onNovelBound?: (novelId: string) => void,
  onWorkspaceChanged?: (change: WorkspaceChangedPayload) => void
) {
  const api = getApiSDK();
  const [run, setRun] = useState<AgentRun | null>(null);
  const [status, setStatus] = useState<AgentRun["status"] | null>(null);
  const [snapshot, setSnapshot] = useState<AggregatedRunState | null>(null);
  const [artifacts, setArtifacts] = useState<ArtifactView[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [denied, setDenied] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreId, setRestoreId] = useState<string | null>(() => new URL(window.location.href).searchParams.get("agentRun"));
  const [stale, setStale] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [restart, setRestart] = useState(0);
  const [wallet, setWallet] = useState<CreatorWalletSummary | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState<unknown>(null);
  const active = useRef<AgentRun | null>(null);
  const ended = run ? terminalRun(run.status) : false;
  const subscription = useRef<StreamSubscription | null>(null);
  const cursor = useRef(0);
  const eventBuffer = useRef<RunEventBuffer | null>(null);
  const generation = useRef(0);
  const walletGeneration = useRef(0);
  const walletAbort = useRef<AbortController | null>(null);
  const settledWalletRunId = useRef<string | null>(null);
  const replayedRunIdRef = useRef<string | null>(null);
  const onNovelBoundRef = useRef(onNovelBound);
  onNovelBoundRef.current = onNovelBound;
  const onWorkspaceChangedRef = useRef(onWorkspaceChanged);
  onWorkspaceChangedRef.current = onWorkspaceChanged;
  const boundNovelRef = useRef<string | null>(null);

  const refreshWallet = useCallback(async () => {
    const currentGen = ++walletGeneration.current;
    walletAbort.current?.abort();
    const controller = new AbortController();
    walletAbort.current = controller;
    setWalletLoading(true);
    setWalletError(null);
    try {
      const summary = await getCreatorWalletSummary(controller.signal);
      if (currentGen !== walletGeneration.current) return null;
      setWallet(summary);
      return summary;
    } catch (cause) {
      if (controller.signal.aborted || currentGen !== walletGeneration.current) return null;
      setWalletError(cause);
      return null;
    } finally {
      if (currentGen === walletGeneration.current) {
        setWalletLoading(false);
      }
    }
  }, []);

  const adopt = useCallback((value: AgentRun) => {
    const matchesSameNovelChapter =
      value.resource?.resource_type === "chapter" &&
      (!novelId || value.resource.novel_id === novelId);
    const matchesNovel =
      value.resource?.resource_type === "novel" &&
      (!novelId || value.resource.resource_id === novelId || value.resource.novel_id === novelId);
    const matchesWorkspace =
      value.resource?.resource_type === "workspace" &&
      (!novelId || !value.resource.novel_id || value.resource.novel_id === novelId);
    if (!value.resource || (!matchesSameNovelChapter && !matchesNovel && !matchesWorkspace)) {
      throw new ApiError({ httpStatus: 403, code: "auth.forbidden" });
    }
    if (!novelId && value.resource.novel_id && boundNovelRef.current !== value.resource.novel_id) {
      boundNovelRef.current = value.resource.novel_id;
      onNovelBoundRef.current?.(value.resource.novel_id);
    }
    if (active.current?.id === value.id && value.revision < active.current.revision) return;
    if (active.current?.id !== value.id) { cursor.current = 0; replayedRunIdRef.current = null; eventBuffer.current = new RunEventBuffer(value.id); setSnapshot(null); setArtifacts([]); }
    active.current = value; setRun(value); setStatus(value.status); setStale(false); setError(null); setDenied(false); setRestoreId(value.id); runPointer(value.id, value.resource.resource_type === "chapter" ? (value.resource.resource_id || chapterId || undefined) : undefined);
  }, [chapterId, novelId]);
  const clear = useCallback(() => {
    generation.current++; subscription.current?.getBuffer().clear(); subscription.current?.unsubscribe(); subscription.current = null;
    active.current = null; eventBuffer.current?.clear(); eventBuffer.current = null; cursor.current = 0; replayedRunIdRef.current = null; boundNovelRef.current = null; setRestoreId(null); setRun(null); setStatus(null); setSnapshot(null); setArtifacts([]); setStale(false); setRestoring(false); setConnection("closed"); settledWalletRunId.current = null; runPointer(null);
  }, []);
  const handleError = useCallback((cause: unknown) => {
    if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) { clear(); setDenied(true); }
    else setStale(true);
    setError(cause);
  }, [clear]);
  const refresh = useCallback(async (id?: string) => {
    const runId = id ?? active.current?.id ?? new URL(window.location.href).searchParams.get("agentRun");
    if (!runId) return null;
    const currentGeneration = generation.current;
    try {
      const fresh = await api.agent.getRun(runId);
      if (currentGeneration !== generation.current) return null;
      adopt(fresh);
      if (fresh.status === "succeeded" || fresh.status === "completed") {
        const items = await api.agent.listArtifacts(runId);
        if (currentGeneration === generation.current && active.current?.id === runId) setArtifacts(items);
      }
      if (terminalRun(fresh.status) && settledWalletRunId.current !== fresh.id) {
        settledWalletRunId.current = fresh.id;
        void refreshWallet();
      }
      return fresh;
    } catch (cause) {
      if (currentGeneration === generation.current) handleError(cause);
      throw cause;
    }
  }, [api, adopt, handleError, refreshWallet]);

  useEffect(() => {
    const session = api.getSession();
    const epoch = session?.getSessionEpoch();
    return session?.subscribe(value => {
      if (value.status !== "authenticated" || value.sessionEpoch !== epoch) {
        clear();
        setDenied(true);
        walletGeneration.current++;
        walletAbort.current?.abort();
        setWallet(null);
        setWalletError(null);
      }
    });
  }, [api, clear]);
  useEffect(() => () => {
    generation.current++;
    walletGeneration.current++;
    walletAbort.current?.abort();
    subscription.current?.unsubscribe();
  }, []);

  useEffect(() => {
    if (!open || denied) return;
    void refreshWallet();
  }, [open, denied, refreshWallet]);

  useEffect(() => {
    if (!open || active.current || denied) return;
    const id = new URL(window.location.href).searchParams.get("agentRun");
    if (!id) return;
    const currentGeneration = generation.current;
    setRestoring(true);
    void refresh(id).catch((err) => reportSafeDiagnostic("creator.agent_run_restore_failed", err)).finally(() => {
      // Hiding the still-mounted panel must not strand restoration state.
      // A true clear/unmount increments the generation and fences stale work.
      if (currentGeneration === generation.current) setRestoring(false);
    });
  }, [open, chapterId, novelId, denied, refresh]);

  useEffect(() => {
    if (!open || !run?.id) return;
    const isHistoricalReplay = terminalRun(run.status);
    if (isHistoricalReplay && (cursor.current > 0 || replayedRunIdRef.current === run.id)) return;
    const session = api.getSession();
    if (!session) return;
    let alive = true;
    const client = new StreamClient({ session });
    let stream: StreamSubscription | null = null;
    stream = client.subscribe({
      runId: run.id, lastSeq: cursor.current || undefined, buffer: eventBuffer.current ?? undefined,
      onEvent: event => {
        if (!alive || !stream) return;
        setSnapshot(stream.getBuffer().getAggregatedState()); cursor.current = stream.getCursor();
        if (isHistoricalReplay) return;
        if (event.event === "run.started") setStatus("running");
        if (event.event === "question.answered") setStatus("running");
        if (event.event === "approval.required") setStatus("waiting_approval");
        if (event.event === "question.required") setStatus("waiting_clarification");
        if (event.event === "workspace.changed" && event.payload) {
          onWorkspaceChangedRef.current?.(event.payload as WorkspaceChangedPayload);
        }
        const nodePayload = event.payload as { parent_node_id?: string; agent_key?: string; status?: string } | undefined;
        if (
          event.event === "node.updated" &&
          !nodePayload?.parent_node_id &&
          nodePayload?.status === "running"
        ) {
          setStatus((prev) =>
            prev === "waiting_clarification" || prev === "waiting_approval" || prev === "queued"
              ? "running"
              : prev
          );
        }
        if (
          ["question.required", "question.answered", "approval.required"].includes(event.event) ||
          (event.event === "node.updated" && Boolean(nodePayload?.parent_node_id || nodePayload?.agent_key)) ||
          (!novelId && event.event === "tool.completed")
        ) {
          void refresh(run.id).catch((err) => reportSafeDiagnostic("creator.agent_run_event_refresh_failed", err));
        }
      },
      onConnection: value => {
        if (!alive) return;
        if (isHistoricalReplay && value === "reconnecting") {
          replayedRunIdRef.current = run.id;
          stream?.unsubscribe();
          setConnection("closed");
          return;
        }
        setConnection(value);
      },
      onError: cause => {
        if (!alive) return;
        if (isHistoricalReplay) {
          replayedRunIdRef.current = run.id;
          stream?.unsubscribe();
          setConnection("closed");
          return;
        }
        handleError(cause);
      },
      onCursorExpired: () => {
        if (!alive || isHistoricalReplay) return;
        setStale(true);
        void refresh(run.id).then(fresh => {
          if (alive && fresh && !terminalRun(fresh.status)) { cursor.current = 0; eventBuffer.current = new RunEventBuffer(fresh.id); eventBuffer.current.markTruncated(); setRestart(value => value + 1); }
        }).catch((err) => reportSafeDiagnostic("creator.agent_run_cursor_expired_refresh_failed", err));
      },
      onTerminal: event => {
        if (!alive) return;
        setStatus(event === "run.succeeded" ? "succeeded" : event === "run.failed" ? "failed" : "cancelled");
        if (isHistoricalReplay) {
          replayedRunIdRef.current = run.id;
          return;
        }
        settledWalletRunId.current = run.id;
        void refresh(run.id).catch((err) => reportSafeDiagnostic("creator.agent_run_terminal_refresh_failed", err));
        void refreshWallet();
      },
    });
    subscription.current = stream;
    return () => { alive = false; if (stream && eventBuffer.current === stream.getBuffer()) cursor.current = stream.getCursor(); stream?.unsubscribe(); if (subscription.current === stream) subscription.current = null; };
  }, [open, run?.id, ended, api, refresh, handleError, refreshWallet, restart]);

  useEffect(() => {
    if (!open || !run?.id || terminalRun(run.status)) return;
    const reconcile = () => { if (navigator.onLine && document.visibilityState === "visible") void refresh(run.id).catch((err) => reportSafeDiagnostic("creator.agent_run_reconcile_failed", err)); };
    const timer = setInterval(reconcile, 15_000);
    window.addEventListener("online", reconcile); document.addEventListener("visibilitychange", reconcile);
    return () => { clearInterval(timer); window.removeEventListener("online", reconcile); document.removeEventListener("visibilitychange", reconcile); };
  }, [open, run?.id, run?.status, refresh]);
  const reconnectStream = useCallback(() => {
    setStale(false);
    setRestart((value) => value + 1);
  }, []);
  return {
    run,
    status,
    snapshot,
    artifacts,
    error,
    setError,
    denied,
    restoring,
    restoreId,
    stale,
    connection,
    wallet,
    walletLoading,
    walletError,
    refreshWallet,
    adopt,
    refresh,
    reconnectStream,
    handleError,
    clear,
  };
}
