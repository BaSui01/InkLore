import { useCallback, useEffect, useRef, useState } from "react";
import { type AgentAuditRun, isApiError } from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  ErrorPresenter,
  Modal,
  SkeletonCard,
  SkeletonTableRows,
} from "@inklore/ui";
import { Activity, Eye, RefreshCw } from "lucide-react";
import { EmptyState } from "../components/EmptyState";
import { RunInspector } from "@inklore/run-ui";
import { adminSession } from "../api/adminApi";
import { getAgentAuditRun, listAgentAuditRuns } from "../api/agentAudit";

export function AgentRunAudit() {
  const { t } = useTranslation();
  const [items, setItems] = useState<AgentAuditRun[]>([]);
  const [selected, setSelected] = useState<AgentAuditRun | null>(null);
  const [mobileInspectOpen, setMobileInspectOpen] = useState(false);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [denied, setDenied] = useState(false);
  const version = useRef(0);
  const detailVersion = useRef(0);

  const clear = useCallback(() => {
    version.current++;
    detailVersion.current++;
    setItems([]);
    setSelected(null);
    setMobileInspectOpen(false);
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
      // StrictMode replays effects: the newer request supersedes the old one.
      const current = ++version.current;
      setLoading(true);
      setError(null);
      try {
        const page = await listAgentAuditRuns(after);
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
    [failure]
  );

  useEffect(() => {
    const epoch = adminSession.getSessionEpoch();
    const unsubscribe = adminSession.subscribe((value) => {
      if (value.status !== "authenticated" || value.sessionEpoch !== epoch) clear();
    });
    void load();
    return () => {
      unsubscribe();
      version.current++;
      detailVersion.current++;
    };
  }, [load, clear]);

  const inspect = async (id: string, openMobileDrawer = false) => {
    const current = version.current;
    const detail = ++detailVersion.current;
    setInspectingId(id);
    try {
      const value = await getAgentAuditRun(id);
      if (current === version.current && detail === detailVersion.current) {
        setSelected(value);
        if (openMobileDrawer) {
          setMobileInspectOpen(true);
        }
        setError(null);
      }
    } catch (cause) {
      if (current === version.current && detail === detailVersion.current) failure(cause);
    } finally {
      if (current === version.current && detail === detailVersion.current) setInspectingId(null);
    }
  };

  const statusVariant = (status: string): "success" | "danger" | "secondary" => {
    if (status === "succeeded" || status === "completed") return "success";
    if (status === "failed") return "danger";
    return "secondary";
  };

  return (
    <section aria-label={t("agentAudit.title")} className="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <Card className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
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
        </Card>

        {error != null && <ErrorPresenter error={error} onRetry={denied ? undefined : () => void load()} />}
        {denied && (
          <Card className="p-4 border-[var(--status-danger)]/40 text-sm text-[var(--status-danger)]" role="alert">
            {t("agentQuestion.denied")}
          </Card>
        )}

        {!loadedOnce && loading ? (
          <>
            <div className="sm:hidden space-y-3" role="status" aria-busy="true">
              {Array.from({ length: 4 }).map((_, idx) => (
                <SkeletonCard key={idx} showFooter lines={2} />
              ))}
            </div>
            <div className="hidden sm:block rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden" role="status" aria-busy="true">
              <table className="w-full text-xs text-left">
                <tbody>
                  <SkeletonTableRows rows={5} columns={5} />
                </tbody>
              </table>
            </div>
          </>
        ) : !loading && error == null && items.length === 0 ? (
          <div className="py-6">
            <EmptyState
              icon={<Activity className="w-5 h-5 text-[var(--action-primary)]" />}
              title={t("agentAudit.empty")}
              description={t("agentAudit.notice")}
            />
          </div>
        ) : (
          <div className={`grid grid-cols-1 gap-4 items-start ${selected ? "lg:grid-cols-[1.2fr_1fr]" : ""}`}>
            <div className="space-y-3 min-w-0">
              {/* 移动端结构化汇总卡片 (<640px) */}
              <div className="sm:hidden space-y-3">
                {items.map((item) => {
                  const active = selected?.id === item.id;
                  return (
                    <Card
                      key={item.id}
                      className={`p-4 space-y-3 text-xs break-words transition-all ${
                        active ? "border-[var(--action-primary)] shadow-xs" : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-sm text-[var(--text-primary)] block truncate">
                            {item.task_kind}
                          </span>
                          <div className="flex items-center gap-1 mt-0.5">
                            <span className="font-mono text-[11px] text-[var(--text-muted)] truncate tabular-nums">
                              {item.id}
                            </span>
                            <CopyButton text={item.id} size="icon" variant="ghost" className="h-6 w-6 shrink-0" />
                          </div>
                        </div>
                        <Badge size="sm" variant={statusVariant(item.status)} className="shrink-0">
                          {t(`agentState.${item.status}`)}
                        </Badge>
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-subtle)] tabular-nums">
                        <div>
                          <span className="block text-[10px] text-[var(--text-muted)]">{t("agentAudit.nodes")}</span>
                          <span className="font-mono font-semibold text-[var(--text-primary)]">{item.node_count}</span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-[var(--text-muted)]">{t("agentAudit.duration")}</span>
                          <span className="font-mono font-semibold text-[var(--text-primary)]">{item.duration_ms}ms</span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-[var(--text-muted)]">{t("agentAudit.cost")}</span>
                          <span className="font-mono font-semibold text-[var(--text-primary)] truncate block">
                            {item.cost_micros == null ? t("agentAudit.costUnknown") : item.cost_micros}
                          </span>
                        </div>
                      </div>

                      <Button
                        size="sm"
                        variant={active ? "primary" : "outline"}
                        className="w-full min-h-[44px]"
                        icon={<Eye className="w-3.5 h-3.5" />}
                        loading={inspectingId === item.id}
                        onClick={() => void inspect(item.id, true)}
                      >
                        {t("common.details")}
                      </Button>
                    </Card>
                  );
                })}
              </div>

              {/* 桌面端高密度数据表 (>=640px) */}
              <div className="hidden sm:block rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-xs text-left">
                    <thead className="bg-[var(--bg-subtle)]/90 backdrop-blur-xs text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider sticky top-0 z-10">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentAudit.taskKind")}</th>
                        <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentAudit.status")}</th>
                        <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("agentAudit.nodes")}</th>
                        <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("agentAudit.duration")}</th>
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
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <Button
                                size="sm"
                                variant={active ? "primary" : "outline"}
                                icon={<Eye className="w-3.5 h-3.5" />}
                                loading={inspectingId === item.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void inspect(item.id);
                                }}
                              >
                                {t("common.details")}
                              </Button>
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
                  <Button
                    size="sm"
                    variant="outline"
                    loading={loading}
                    onClick={() => void load(cursor)}
                    className="min-h-[44px] sm:min-h-0 w-full sm:w-auto"
                  >
                    {t("agentAudit.more")}
                  </Button>
                </div>
              )}
            </div>

            {selected && (
              <div className="hidden sm:block sticky top-0">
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
              </div>
            )}
          </div>
        )}
      </div>

      {/* 移动端运行详情模态框 (<640px) */}
      <Modal
        open={mobileInspectOpen && !!selected}
        onClose={() => setMobileInspectOpen(false)}
        title={t("agentAudit.title")}
        subtitle={selected ? `${selected.task_kind} · ${selected.id}` : undefined}
        maxWidth="xl"
        className="sm:hidden"
        footer={
          <Button variant="primary" size="sm" onClick={() => setMobileInspectOpen(false)} className="min-h-[44px]">
            {t("common.close")}
          </Button>
        }
      >
        {selected && (
          <RunInspector
            mode="redacted-summary"
            runId={selected.id}
            taskKind={selected.task_kind}
            status={selected.status}
            nodeCount={selected.node_count}
            durationMs={selected.duration_ms}
            costMicros={selected.cost_micros}
            errorCode={selected.error_code ?? undefined}
            onRefresh={() => void inspect(selected.id, true)}
          />
        )}
      </Modal>
    </section>
  );
}
