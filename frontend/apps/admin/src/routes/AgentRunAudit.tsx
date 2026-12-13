import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AgentAuditRun, type AgentAuditRunDetail, isApiError } from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  CopyButton,
  Drawer,
  ErrorPresenter,
  isImeComposing,
  SegmentedControl,
  SkeletonCard,
  SkeletonTableRows,
} from "@inklore/ui";
import { Activity, Eye, Filter, RefreshCw, Search, ShieldAlert, X } from "lucide-react";
import { EmptyState } from "../components/EmptyState";
import { RunInspector } from "@inklore/run-ui";
import { adminSession } from "../api/adminApi";
import {
  forceCancelAgentAuditRun,
  getAgentAuditRunDetail,
  listAgentAuditRuns,
} from "../api/agentAudit";

type AuditStatusFilter = "all" | "running" | "succeeded" | "failed" | "cancelled";

function readInitialQuery() {
  const params = new URLSearchParams(window.location.search);
  return {
    status: (params.get("status") as AuditStatusFilter) || "all",
    keyword: params.get("q") || "",
    taskKind: params.get("task_kind") || "all",
    startTime: params.get("start_time") || "",
    endTime: params.get("end_time") || "",
  };
}

export function AgentRunAudit() {
  const { t } = useTranslation();
  const initial = useMemo(() => readInitialQuery(), []);

  const [statusFilter, setStatusFilter] = useState<AuditStatusFilter>(initial.status);
  const [keywordInput, setKeywordInput] = useState(initial.keyword);
  const [debouncedKeyword, setDebouncedKeyword] = useState(initial.keyword);
  const [taskKindFilter, setTaskKindFilter] = useState(initial.taskKind);
  const [startTimeFilter, setStartTimeFilter] = useState(initial.startTime);
  const [endTimeFilter, setEndTimeFilter] = useState(initial.endTime);
  const [moreOpen, setMoreOpen] = useState(
    Boolean(initial.taskKind !== "all" || initial.startTime || initial.endTime)
  );
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [items, setItems] = useState<AgentAuditRun[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<AgentAuditRunDetail | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [forceCancelTarget, setForceCancelTarget] = useState<AgentAuditRun | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [denied, setDenied] = useState(false);
  const version = useRef(0);
  const detailVersion = useRef(0);

  const moreCount =
    (taskKindFilter !== "all" ? 1 : 0) +
    (startTimeFilter ? 1 : 0) +
    (endTimeFilter ? 1 : 0);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedKeyword(keywordInput);
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [keywordInput]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const setParam = (k: string, v: string, def = "") => {
      if (v && v !== def) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    };
    setParam("status", statusFilter, "all");
    setParam("q", debouncedKeyword.trim());
    setParam("task_kind", taskKindFilter, "all");
    setParam("start_time", startTimeFilter);
    setParam("end_time", endTimeFilter);
    window.history.replaceState(window.history.state, "", url);
  }, [statusFilter, debouncedKeyword, taskKindFilter, startTimeFilter, endTimeFilter]);

  const clear = useCallback(() => {
    version.current++;
    detailVersion.current++;
    setItems([]);
    setSelectedDetail(null);
    setDrawerOpen(false);
    setCursor(null);
    setDenied(true);
    setLoading(false);
  }, []);

  const failure = useCallback(
    (cause: unknown) => {
      if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) clear();
      setError(cause);
    },
    [clear]
  );

  const load = useCallback(
    async (after?: string) => {
      const current = ++version.current;
      setLoading(true);
      setError(null);
      try {
        const page = await listAgentAuditRuns(after, {
          status: statusFilter,
          task_kind: taskKindFilter,
          keyword: debouncedKeyword,
          start_time: startTimeFilter,
          end_time: endTimeFilter,
        });
        if (current !== version.current) return;
        setItems((previous) =>
          after
            ? [...previous, ...page.items.filter((item) => !previous.some((old) => old.id === item.id))]
            : page.items
        );
        setCursor(page.has_more ? page.next_cursor ?? null : null);
        setLoadedOnce(true);
        setDenied(false);
      } catch (cause) {
        if (current === version.current) failure(cause);
      } finally {
        if (current === version.current) setLoading(false);
      }
    },
    [failure, statusFilter, taskKindFilter, debouncedKeyword, startTimeFilter, endTimeFilter]
  );

  useEffect(() => {
    const epoch = adminSession.getSessionEpoch();
    const unsubscribe = adminSession.subscribe((value) => {
      if (value.status !== "authenticated" || value.sessionEpoch !== epoch) clear();
    });
    setCursor(null);
    void load();
    return () => {
      unsubscribe();
      version.current++;
      detailVersion.current++;
    };
  }, [load, clear]);

  const inspect = async (id: string, after?: string) => {
    const current = version.current;
    const detail = ++detailVersion.current;
    setInspectingId(id);
    try {
      const value = await getAgentAuditRunDetail(id, after);
      if (current === version.current && detail === detailVersion.current) {
        setSelectedDetail((previous) =>
          after && previous?.run.id === id && previous.next_cursor === after
            ? { ...value, events: [...previous.events, ...value.events] }
            : value
        );
        setDrawerOpen(true);
        setError(null);
      }
    } catch (cause) {
      if (current === version.current && detail === detailVersion.current) failure(cause);
    } finally {
      if (current === version.current && detail === detailVersion.current) setInspectingId(null);
    }
  };

  const handleForceCancel = async () => {
    if (!forceCancelTarget || cancelling) return;
    setCancelling(true);
    try {
      const updated = await forceCancelAgentAuditRun(forceCancelTarget.id);
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      if (selectedDetail?.run.id === updated.id) {
        await inspect(updated.id);
      }
      setForceCancelTarget(null);
    } catch (cause) {
      failure(cause);
    } finally {
      setCancelling(false);
    }
  };

  const statusVariant = (status: string): "success" | "danger" | "secondary" => {
    if (status === "succeeded" || status === "completed") return "success";
    if (status === "failed") return "danger";
    return "secondary";
  };

  const selected = selectedDetail?.run ?? null;
  const isNonTerminal = (status: string) =>
    ["queued", "pending", "running", "waiting_approval", "waiting_clarification"].includes(status);

  return (
    <section aria-label={t("agentAudit.title")} className="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <Card className="p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <h2 className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
                <Activity className="w-4 h-4 text-[var(--action-primary)]" />
                <span>{t("agentAudit.title")}</span>
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">{t("agentAudit.notice")}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />}
              disabled={loading || denied}
              onClick={() => void load()}
              className="min-h-[44px] sm:min-h-0"
            >
              {t("common.refresh")}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
            <div className="relative flex-1 min-w-[220px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={keywordInput}
                onChange={(e) => setKeywordInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || isImeComposing(e)) return;
                  if (e.key === "Enter") {
                    if (debounceRef.current) clearTimeout(debounceRef.current);
                    setDebouncedKeyword(keywordInput);
                  }
                }}
                placeholder="搜索 Run ID / 任务类型 / 错误码..."
                className="w-full h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] pl-8 pr-7 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25"
              />
              {keywordInput && (
                <button
                  type="button"
                  onClick={() => {
                    setKeywordInput("");
                    setDebouncedKeyword("");
                  }}
                  aria-label="清空搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <SegmentedControl
              size="sm"
              ariaLabel="运行状态筛选"
              value={statusFilter}
              onChange={(val) => setStatusFilter(val as AuditStatusFilter)}
              options={[
                { value: "all", label: "全部" },
                { value: "running", label: "运行中" },
                { value: "succeeded", label: "已成功" },
                { value: "failed", label: "已失败" },
                { value: "cancelled", label: "已取消" },
              ]}
            />

            <Button
              size="sm"
              variant={moreOpen || moreCount > 0 ? "primary" : "outline"}
              icon={<Filter className="w-3.5 h-3.5" />}
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              更多筛选{moreCount > 0 ? ` (${moreCount})` : ""}
            </Button>
          </div>

          {moreOpen && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--border-subtle)] text-xs">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">任务类型</label>
                <select
                  value={taskKindFilter}
                  onChange={(e) => setTaskKindFilter(e.target.value)}
                  className="w-full h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="all">全部任务类型</option>
                  <option value="chapter_draft">章节起草 (chapter_draft)</option>
                  <option value="chapter_rewrite">章节改写 (chapter_rewrite)</option>
                  <option value="outline_suggest">大纲策划 (outline_suggest)</option>
                  <option value="novel_setup">引导建书 (novel_setup)</option>
                  <option value="worldview_expand">世界观扩展 (worldview_expand)</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">开始日期</label>
                <input
                  type="date"
                  value={startTimeFilter}
                  onChange={(e) => setStartTimeFilter(e.target.value)}
                  className="w-full h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">结束日期</label>
                <input
                  type="date"
                  value={endTimeFilter}
                  onChange={(e) => setEndTimeFilter(e.target.value)}
                  className="w-full h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>
          )}
        </Card>

        {error != null && <ErrorPresenter error={error} onRetry={denied ? undefined : () => void load()} />}
        {denied && (
          <Card className="p-4 border-[var(--status-danger)]/40 text-sm text-[var(--status-danger)]" role="alert">
            {t("agentQuestion.denied")}
          </Card>
        )}

        {!loadedOnce && loading ? (
          <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden" role="status" aria-busy="true">
            <table className="w-full text-xs text-left">
              <tbody>
                <SkeletonTableRows rows={5} columns={5} />
              </tbody>
            </table>
          </div>
        ) : !loading && error == null && items.length === 0 ? (
          <div className="py-6">
            <EmptyState
              icon={<Activity className="w-5 h-5 text-[var(--action-primary)]" />}
              title={t("agentAudit.empty")}
              description={t("agentAudit.notice")}
            />
          </div>
        ) : (
          <div className="space-y-3 min-w-0">
            <div className="sm:hidden space-y-3">
              {items.map((item) => (
                <Card key={item.id} className="p-4 space-y-3 text-xs break-words">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold text-sm text-[var(--text-primary)] block truncate">
                        {item.task_kind}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--text-muted)] truncate block tabular-nums">
                        {item.id}
                      </span>
                    </div>
                    <Badge size="sm" variant={statusVariant(item.status)} className="shrink-0">
                      {t(`agentState.${item.status}`)}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1"
                      icon={<Eye className="w-3.5 h-3.5" />}
                      loading={inspectingId === item.id}
                      onClick={() => void inspect(item.id)}
                    >
                      下钻审计
                    </Button>
                  </div>
                </Card>
              ))}
            </div>

            <div className="hidden sm:block rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs text-left">
                  <thead className="bg-[var(--bg-subtle)]/90 text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentAudit.taskKind")}</th>
                      <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentAudit.status")}</th>
                      <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("agentAudit.nodes")}</th>
                      <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("agentAudit.duration")}</th>
                      <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("agentAudit.cost")}</th>
                      <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("common.action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                    {items.map((item) => {
                      const active = selected?.id === item.id;
                      return (
                        <tr
                          key={item.id}
                          onClick={() => void inspect(item.id)}
                          className={`cursor-pointer transition-colors ${
                            active ? "bg-[var(--action-primary)]/8" : "hover:bg-[var(--bg-subtle)]/50"
                          }`}
                        >
                          <td className="px-4 py-3">
                            <div className="font-semibold text-[var(--text-primary)]">{item.task_kind}</div>
                            <div className="flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                              <span className="truncate max-w-[200px]">{item.id}</span>
                              <span onClick={(e) => e.stopPropagation()}>
                                <CopyButton text={item.id} size="icon" variant="ghost" className="h-5 w-5" />
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Badge size="sm" variant={statusVariant(item.status)}>
                              {t(`agentState.${item.status}`)}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-[var(--text-secondary)]">
                            {item.node_count}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-[var(--text-secondary)]">
                            {item.duration_ms}ms
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-[var(--text-secondary)]">
                            {item.cost_micros == null ? t("agentAudit.costUnknown") : `¥${(item.cost_micros / 1_000_000).toFixed(4)}`}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                              <Button
                                size="sm"
                                variant={active ? "primary" : "outline"}
                                icon={<Eye className="w-3.5 h-3.5" />}
                                loading={inspectingId === item.id}
                                onClick={() => void inspect(item.id)}
                              >
                                下钻审计
                              </Button>
                              {isNonTerminal(item.status) && (
                                <Button
                                  size="sm"
                                  variant="danger"
                                  icon={<ShieldAlert className="w-3.5 h-3.5" />}
                                  onClick={() => setForceCancelTarget(item)}
                                >
                                  强停
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {cursor && (
              <div className="pt-1">
                <Button size="sm" variant="outline" loading={loading} onClick={() => void load(cursor)}>
                  {t("agentAudit.more")}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <Drawer
        open={drawerOpen && !!selectedDetail}
        onClose={() => setDrawerOpen(false)}
        title={selected ? `运行链路下钻审计 · ${selected.task_kind}` : t("agentAudit.title")}
        subtitle={selected ? `${selected.id} · 严格脱敏模式（零正文/零密钥）` : undefined}
        size="xl"
      >
        {selectedDetail && selected && (
          <div className="space-y-5 text-xs">
            <RunInspector
              mode="redacted-summary"
              runId={selected.id}
              taskKind={selected.task_kind}
              status={selected.status}
              nodeCount={selected.node_count}
              durationMs={selected.duration_ms}
              costMicros={selected.cost_micros}
              errorCode={selected.error_code ?? undefined}
              onRefresh={() => void inspect(selected.id)}
            />

            {selectedDetail.context_assembly?.layers && selectedDetail.context_assembly.layers.length > 0 && (
              <Card className="p-3.5 space-y-2">
                <div className="flex items-center justify-between font-semibold text-[var(--text-primary)]">
                  <span>分层上下文编译装配（预算命中）</span>
                  <span className="font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                    {selectedDetail.context_assembly.total_chars ?? 0} / {selectedDetail.context_assembly.budget_chars ?? 0} chars · 账单回执 {selectedDetail.receipt_count} 笔
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedDetail.context_assembly.layers.map((layer) => (
                    <span
                      key={layer.name}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[11px]"
                    >
                      <span className="font-semibold text-[var(--text-primary)]">{layer.name}</span>
                      <span className="text-[var(--text-muted)]">
                        {layer.items}项 · {layer.chars}字{layer.truncated ? " (裁剪)" : ""}
                      </span>
                    </span>
                  ))}
                </div>
              </Card>
            )}

            <Card className="p-3.5 space-y-2.5">
              <div className="font-semibold text-[var(--text-primary)]">
                节点与子代理执行归因 ({selectedDetail.nodes.length})
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {selectedDetail.nodes.map((node) => (
                  <div key={node.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-[var(--text-primary)]">{node.node_key}</span>
                        <Badge size="sm" variant="secondary">{node.role}</Badge>
                        {node.parent_node_id && <Badge size="sm" variant="info">子代理</Badge>}
                        <Badge size="sm" variant={statusVariant(node.status)}>{t(`agentState.${node.status}`)}</Badge>
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                        模型: {node.model_used || node.model_id || "platform-default"} · 轮次: {node.iteration} · RSI: {node.rsi_rounds}轮
                        {node.error_code ? ` · 错误: ${node.error_code}` : ""}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                      <div>{node.input_tokens} in / {node.output_tokens} out</div>
                      <div>¥{(node.cost_micros / 1_000_000).toFixed(4)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            {selectedDetail.artifacts.length > 0 && (
              <Card className="p-3.5 space-y-2.5">
                <h3 className="font-semibold text-[var(--text-primary)]">{t("agentAudit.artifacts")}</h3>
                {selectedDetail.artifacts.map((artifact) => (
                  <div key={artifact.id} className="space-y-1 text-xs text-[var(--text-secondary)]">
                    <span>{t("agentAudit.sourceCount", artifact.source_count)}</span>
                    {artifact.quality_status && <span className="ml-2">{t(`agentAudit.${artifact.quality_status}`)}</span>}
                    <div className="break-all font-mono text-[11px]">{artifact.content_hash}</div>
                  </div>
                ))}
              </Card>
            )}

            {selectedDetail.executions.length > 0 && (
              <Card className="p-3.5 space-y-2.5">
                <h3 className="font-semibold text-[var(--text-primary)]">{t("agentAudit.executionHistory")}</h3>
                <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                  {selectedDetail.executions.map((execution) => (
                    <details key={execution.id} className="py-1.5 text-xs text-[var(--text-secondary)]">
                      <summary className="cursor-pointer">
                        {execution.tool_key} · {execution.status}
                        {execution.decision && ` · ${t(`agentAudit.${execution.decision}`)}`}
                      </summary>
                      <div className="mt-1 break-all font-mono text-[11px]">
                        {execution.decided_by && <div>{t("agentAudit.reviewer")} · {execution.decided_by}</div>}
                        {execution.decided_at && <div>{new Date(execution.decided_at).toLocaleString()}</div>}
                        <div>{t("agentAudit.input")} · {execution.arguments_hash}</div>
                        {execution.result_hash && <div>{t("agentAudit.result")} · {execution.result_hash}</div>}
                      </div>
                    </details>
                  ))}
                </div>
              </Card>
            )}

            <Card className="p-3.5 space-y-2.5">
              <div className="font-semibold text-[var(--text-primary)]">
                {t("agentAudit.eventCount", selectedDetail.events.length)}
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                {selectedDetail.events.map((ev) => (
                  <div key={ev.seq} className="py-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-[var(--text-primary)] truncate">
                      #{ev.seq} [{ev.event_name}]
                      {ev.tool_key ? ` · ${ev.tool_key}` : ""}
                      {ev.decision ? ` · ${ev.decision}` : ""}
                      {ev.confidence !== undefined ? ` · ${Math.round(ev.confidence * 100)}%` : ""}
                      {ev.resource_type ? ` · ${ev.resource_type}:${ev.action}` : ""}
                      {ev.rsi_score !== undefined ? ` · RSI=${ev.rsi_score}` : ""}
                      {ev.error_code ? ` · ${ev.error_code}` : ""}
                    </span>
                    <span className="shrink-0 text-[var(--text-muted)]">
                      {ev.duration_ms !== undefined ? `${ev.duration_ms}ms` : new Date(ev.occurred_at).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
              {selectedDetail.has_more && selectedDetail.next_cursor && (
                <Button size="sm" variant="outline" disabled={inspectingId !== null}
                  onClick={() => void inspect(selectedDetail.run.id, selectedDetail.next_cursor ?? undefined)}>
                  {t("agentAudit.moreEvents")}
                </Button>
              )}
            </Card>

            {isNonTerminal(selected.status) && (
              <div className="flex justify-end pt-2">
                <Button
                  size="sm"
                  variant="danger"
                  icon={<ShieldAlert className="w-3.5 h-3.5" />}
                  onClick={() => setForceCancelTarget(selected)}
                >
                  强制中止运行
                </Button>
              </div>
            )}
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(forceCancelTarget)}
        onClose={() => !cancelling && setForceCancelTarget(null)}
        onConfirm={() => void handleForceCancel()}
        variant="warning"
        loading={cancelling}
        title="确认强制中止运行？"
        description={`将通过 CAS 状态机立即中止运行 ${forceCancelTarget?.id ?? ""}，级联取消子代理并释放平台任务租约。`}
        confirmText="确认强停"
        cancelText={t("common.cancel")}
      />
    </section>
  );
}
