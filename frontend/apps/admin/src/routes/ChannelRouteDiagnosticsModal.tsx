import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, Play, RefreshCw, ShieldAlert, XCircle } from "lucide-react";
import { Badge, Button, ErrorPresenter, Input, Modal, ModelBrandIcon, SegmentedControl } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import {
  type ChannelBreakerSnapshot,
  type LlmChannel,
  type LlmModel,
  type RouteSimulateResult,
  fetchLlmRouteBreakers,
  simulateLlmRoute,
} from "../api/adminApi";

interface ChannelRouteDiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
  models: LlmModel[];
  channels: LlmChannel[];
  initialBreakers?: ChannelBreakerSnapshot[];
  onBreakersUpdated?: (snaps: ChannelBreakerSnapshot[]) => void;
}

type DiagTab = "simulator" | "breakers";

export function ChannelRouteDiagnosticsModal({
  open,
  onClose,
  models,
  channels,
  initialBreakers,
  onBreakersUpdated,
}: ChannelRouteDiagnosticsModalProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<DiagTab>("simulator");

  // Simulator state
  const [taskKey, setTaskKey] = useState("");
  const [modelId, setModelId] = useState("");
  const [capsInput, setCapsInput] = useState("");
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] = useState<RouteSimulateResult | null>(null);

  // Breakers state
  const [breakers, setBreakers] = useState<ChannelBreakerSnapshot[]>(initialBreakers ?? []);
  const [breakersLoading, setBreakersLoading] = useState(false);
  const [breakersError, setBreakersError] = useState<unknown>(null);

  useEffect(() => {
    if (initialBreakers) {
      setBreakers(initialBreakers);
    }
  }, [initialBreakers]);

  const loadBreakers = useCallback(async () => {
    setBreakersLoading(true);
    setBreakersError(null);
    try {
      const snaps = await fetchLlmRouteBreakers();
      setBreakers(snaps);
      onBreakersUpdated?.(snaps);
    } catch (err) {
      setBreakersError(err);
    } finally {
      setBreakersLoading(false);
    }
  }, [onBreakersUpdated]);

  useEffect(() => {
    if (open) {
      void loadBreakers();
    }
  }, [open, loadBreakers]);

  const handleSimulate = async () => {
    setSimulating(true);
    setSimError(null);
    try {
      const caps = capsInput
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await simulateLlmRoute({
        ...(taskKey.trim() ? { task_key: taskKey.trim() } : {}),
        ...(modelId ? { model_id: modelId } : {}),
        ...(caps.length > 0 ? { required_capabilities: caps } : {}),
      });
      setSimResult(res);
    } catch (err) {
      setSimError(err);
    } finally {
      setSimulating(false);
    }
  };

  const resolveChannelLabel = (snap: ChannelBreakerSnapshot) => {
    const matched = channels.find((c) => c.id === snap.Channel);
    if (matched) return `${matched.title} (${matched.id.slice(0, 8)})`;
    return snap.base_url ? `${snap.Channel} · ${snap.base_url}` : snap.Channel;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("admin.channels.route_diagnostics_title")}
      maxWidth="xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl<DiagTab>
            size="sm"
            value={tab}
            ariaLabel={t("admin.channels.route_diagnostics_title")}
            onChange={setTab}
            options={[
              {
                value: "simulator",
                icon: <Activity className="w-3.5 h-3.5" />,
                label: t("admin.channels.route_sim_run"),
              },
              {
                value: "breakers",
                icon: <ShieldAlert className="w-3.5 h-3.5" />,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{t("admin.channels.route_breakers_title")}</span>
                    <span className="px-1.5 rounded-full text-[11px] font-mono tabular-nums bg-[var(--bg-subtle)] border border-[var(--border-decorative)]">
                      {breakers.length}
                    </span>
                  </span>
                ),
              },
            ]}
          />
          {tab === "breakers" && (
            <Button
              size="sm"
              variant="outline"
              loading={breakersLoading}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={() => void loadBreakers()}
            >
              {t("common.refresh")}
            </Button>
          )}
        </div>

        {tab === "simulator" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                  {t("admin.channels.route_sim_task_key")}
                </label>
                <Input
                  value={taskKey}
                  onChange={(e) => setTaskKey(e.target.value)}
                  placeholder="novel_chapter_writing"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                  {t("admin.channels.route_sim_model")}
                </label>
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className="w-full h-9 rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                >
                  <option value="">--</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title || m.upstream_name || m.id} ({m.model_type || "llm"})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                  {t("admin.channels.route_sim_caps")}
                </label>
                <Input
                  value={capsInput}
                  onChange={(e) => setCapsInput(e.target.value)}
                  placeholder="text, tools, reasoning"
                />
              </div>
            </div>

            <div className="flex items-center justify-end">
              <Button
                size="sm"
                variant="primary"
                loading={simulating}
                icon={<Play className="w-3.5 h-3.5" />}
                onClick={() => void handleSimulate()}
              >
                {t("admin.channels.route_sim_run")}
              </Button>
            </div>

            {simError != null && <ErrorPresenter error={simError} variant="inline" />}

            {simResult && (
              <div className="space-y-3">
                <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {t("admin.channels.route_sim_selected")}
                  </div>
                  {simResult.selected_route ? (
                    <div className="inline-flex items-center gap-2 rounded-lg bg-[var(--status-success)]/12 border border-[var(--status-success)]/30 px-2.5 py-1 text-xs font-medium text-[var(--status-success)]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        {simResult.selected_route.channel_name} · {simResult.selected_route.model_name} (
                        {simResult.selected_route.protocol})
                      </span>
                    </div>
                  ) : (
                    <Badge variant="danger">{t("admin.channels.route_sim_none")}</Badge>
                  )}
                </div>

                {simResult.warnings && simResult.warnings.length > 0 && (
                  <div className="rounded-xl border border-[var(--status-warning)]/30 bg-[var(--status-warning)]/10 px-3 py-2 text-xs text-[var(--status-warning)] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      {simResult.warnings.map((w, idx) => (
                        <div key={idx}>{w}</div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-[var(--border-subtle)] overflow-hidden">
                  <div className="px-3.5 py-2 bg-[var(--table-head-bg)] border-b border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)]">
                    {t("admin.channels.route_sim_candidates")} ({simResult.candidates?.length ?? 0})
                  </div>
                  <div className="overflow-x-auto max-h-72 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] text-[11px] text-[var(--text-muted)]">
                          <th scope="col" className="px-3 py-2">{t("admin.channels.col_title")}</th>
                          <th scope="col" className="px-3 py-2">{t("admin.channels.route_sim_role")}</th>
                          <th scope="col" className="px-3 py-2">{t("admin.channels.col_protocol")}</th>
                          <th scope="col" className="px-3 py-2">P / W</th>
                          <th scope="col" className="px-3 py-2">{t("admin.channels.route_sim_status")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {(simResult.candidates || []).map((cand, i) => (
                          <tr key={`${cand.channel_id}-${cand.model_id}-${cand.key_id || i}`} className="hover:bg-[var(--bg-subtle)]/50">
                            <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                              <div>{cand.channel_name}</div>
                              <div className="text-[11px] text-[var(--text-muted)] font-mono">
                                {cand.model_name} → {cand.upstream_model}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <Badge variant="default">{cand.role}</Badge>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px]">
                              <span className="inline-flex items-center gap-1">
                                <ModelBrandIcon protocol={cand.protocol} size={12} />
                                {cand.protocol}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums text-[var(--text-secondary)]">
                              P{cand.priority} / W{cand.weight}
                            </td>
                            <td className="px-3 py-2">
                              {cand.eligible ? (
                                <span className="inline-flex items-center gap-1 text-[var(--status-success)] font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  {t("admin.channels.route_sim_eligible")}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[var(--status-danger)] font-medium">
                                  <XCircle className="w-3.5 h-3.5" />
                                  {cand.skip_reason || t("admin.channels.route_sim_skipped")}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {breakersError != null && <ErrorPresenter error={breakersError} variant="inline" onRetry={loadBreakers} />}
            {breakers.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                {t("admin.channels.route_breakers_empty")}
              </div>
            ) : (
              <div className="rounded-xl border border-[var(--border-subtle)] overflow-hidden">
                <div className="overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] text-[11px] text-[var(--text-muted)]">
                        <th scope="col" className="px-3 py-2">{t("admin.channels.col_title")}</th>
                        <th scope="col" className="px-3 py-2">{t("admin.channels.route_breakers_scope")}</th>
                        <th scope="col" className="px-3 py-2">{t("admin.channels.route_breakers_open_keys")}</th>
                        <th scope="col" className="px-3 py-2">{t("admin.channels.route_breakers_open_models")}</th>
                        <th scope="col" className="px-3 py-2">{t("admin.channels.route_breakers_trips")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {breakers.map((snap, idx) => {
                        const isTripped =
                          snap.OpenKeys > 0 || (snap.open_models ?? 0) > 0 || Boolean(snap.base_url_open);
                        return (
                          <tr key={`${snap.Channel}-${snap.base_url || idx}`} className="hover:bg-[var(--bg-subtle)]/50">
                            <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-primary)]">
                              {resolveChannelLabel(snap)}
                            </td>
                            <td className="px-3 py-2">
                              <Badge variant={isTripped ? "danger" : "success"}>
                                {snap.scope || "closed"}
                              </Badge>
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums">
                              {snap.OpenKeys} / {snap.Keys}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums">
                              {snap.open_models ?? 0}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums">
                              {snap.TripsTotal}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
