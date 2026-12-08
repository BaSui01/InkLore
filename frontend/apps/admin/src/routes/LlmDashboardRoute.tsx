/**
 * @inklore/admin-console - 大模型调度网关监控大盘
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩主题
 * 数据全部来自真实后端 REST API，全面国际化
 */

import { useEffect, useState, useCallback, useMemo } from "react";
import { Activity, Cpu, Database, Layers, Clock, Box, RefreshCw, ArrowUpRight } from "lucide-react";
import { Card, Badge, Button, ModelBrandIcon, Skeleton, SkeletonCard } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { useAdminSession } from "../context/AdminSessionContext";
import { AdminHeader } from "../components/AdminHeader";
import { AdminNotice } from "../components/AdminNotice";
import { navigateAdmin } from "../navigation";
import {
  LlmBudget,
  LlmChannel,
  LlmModel,
  LlmProvider,
  LlmUsage,
  fetchLlmBudget,
  fetchLlmChannels,
  fetchLlmModels,
  fetchLlmProviders,
  fetchLlmUsage,
} from "../api/adminApi";

export function LlmDashboardRoute() {
  const { t } = useTranslation();
  const { isAuthenticated } = useAdminSession();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [budget, setBudget] = useState<LlmBudget | null>(null);
  const [channels, setChannels] = useState<LlmChannel[]>([]);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [usages, setUsages] = useState<LlmUsage[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [b, c, m, p, u] = await Promise.all([
        fetchLlmBudget(),
        fetchLlmChannels(),
        fetchLlmModels(),
        fetchLlmProviders(),
        fetchLlmUsage(20),
      ]);
      setBudget(b);
      setChannels(c);
      setModels(m);
      setProviders(p);
      setUsages(u);
      setLoadedOnce(true);
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData, isAuthenticated]);

  const activeChannelsCount = channels.filter((c) => c.enabled && c.breaker_state !== "open").length;
  const totalChannelsCount = channels.length;

  const totalInputTokens = usages.reduce((acc, cur) => acc + (cur.input_tokens || 0), 0);
  const totalOutputTokens = usages.reduce((acc, cur) => acc + (cur.output_tokens || 0), 0);
  const totalTokensConsumed = totalInputTokens + totalOutputTokens;

  const totalCalls = usages.length;
  const avgDuration =
    totalCalls > 0
      ? Math.round(usages.reduce((acc, cur) => acc + (cur.duration_ms || 0), 0) / totalCalls)
      : 0;
  const healthRate =
    totalChannelsCount > 0 ? Math.round((activeChannelsCount / totalChannelsCount) * 100) : 100;

  const enabledChannelsCount = channels.filter((c) => c.enabled).length;
  const channelCapacityPct =
    totalChannelsCount > 0 ? Math.round((enabledChannelsCount / totalChannelsCount) * 100) : 0;

  const currency = budget?.currency || "CNY";
  const totalCost = budget ? budget.spent_micros / 1000000 : 0;
  const dailyLimit = budget ? budget.daily_limit_micros / 1000000 : 0;
  const remainingBudget = budget
    ? Math.max(0, (budget.daily_limit_micros - budget.spent_micros) / 1000000)
    : 0;
  const budgetPct = dailyLimit > 0 ? Math.min(100, Math.round((totalCost / dailyLimit) * 100)) : 0;
  const budgetBarColor =
    budgetPct >= 90
      ? "bg-[var(--status-danger)]"
      : budgetPct >= 70
      ? "bg-[var(--status-warning)]"
      : "bg-[var(--action-primary)]";

  const tokenInputPct =
    totalTokensConsumed > 0 ? Math.round((totalInputTokens / totalTokensConsumed) * 100) : 0;

  const providerMap = useMemo(() => {
    const map = new Map<string, LlmProvider>();
    providers.forEach((p) => map.set(p.id, p));
    return map;
  }, [providers]);

  const modelMap = useMemo(() => {
    const map = new Map<string, LlmModel>();
    models.forEach((m) => map.set(m.id, m));
    return map;
  }, [models]);

  const uniqueCapabilities = useMemo(() => {
    const set = new Set<string>();
    models.forEach((m) => {
      if (Array.isArray(m.capabilities)) {
        m.capabilities.forEach((c) => set.add(c));
      }
    });
    return Array.from(set);
  }, [models]);

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col min-h-0 w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={loadError}
        onRetry={() => void loadData()}
        onDismiss={() => setLoadError(null)}
      />

      <AdminHeader
        title={t("admin.dashboard.title")}
        actions={
          <Button
            size="sm"
            variant="outline"
            loading={loading}
            icon={<RefreshCw className="w-3.5 h-3.5" />}
            onClick={() => void loadData()}
          >
            {t("common.refresh")}
          </Button>
        }
      />

      {!loadedOnce && loading ? (
        <div className="flex-1 p-4 sm:p-6 space-y-5">
          <Skeleton className="h-11 w-full rounded-xl" />
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            {Array.from({ length: 4 }).map((_, idx) => (
              <SkeletonCard key={idx} lines={2} />
            ))}
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <SkeletonCard lines={6} showFooter={false} />
            <SkeletonCard lines={6} showFooter={false} />
          </div>
        </div>
      ) : (
        <div className="flex-1 p-4 sm:p-6 space-y-5">
          {/* 实时网关状态指示条 */}
          <div className="px-4 py-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-3 sm:gap-4 shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
            <div className="flex items-center gap-2.5">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--status-success)] opacity-60" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--status-success)]" />
              </span>
              <span className="font-semibold text-xs text-[var(--text-primary)]">
                {t("admin.dashboard.realtime_overview")}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 sm:gap-6 text-xs font-mono tabular-nums">
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-muted)]">{t("admin.dashboard.health_rate")}:</span>
                <span className="font-bold text-[var(--status-success)]">{healthRate}%</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-muted)]">{t("admin.dashboard.avg_latency")}:</span>
                <span className="font-bold text-[var(--text-primary)]">{avgDuration}ms</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-muted)]">{t("admin.dashboard.total_calls")}:</span>
                <span className="font-bold text-[var(--action-primary)]">{totalCalls}</span>
              </div>
            </div>
          </div>

          {/* 4 大核心 KPI 仪表卡 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            {/* Token Consumption */}
            <Card className="p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {t("admin.dashboard.stat_tokens_today")}
                </span>
                <div className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/12 text-[var(--action-primary)] flex items-center justify-center shrink-0">
                  <Activity className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums tracking-tight text-[var(--text-primary)]">
                {totalTokensConsumed.toLocaleString()}
              </div>
              <div className="space-y-1.5 pt-1">
                <div className="w-full bg-[var(--bg-subtle)] h-1.5 rounded-full overflow-hidden flex">
                  <div
                    className="bg-[var(--action-primary)] h-full transition-all duration-500"
                    style={{ width: `${tokenInputPct}%` }}
                  />
                  <div
                    className="bg-[var(--status-info)] h-full transition-all duration-500"
                    style={{ width: `${totalTokensConsumed > 0 ? 100 - tokenInputPct : 0}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  <span className="truncate">
                    {t("admin.dashboard.col_input_tokens")}: {totalInputTokens.toLocaleString()}
                  </span>
                  <span className="truncate">
                    {t("admin.dashboard.col_output_tokens")}: {totalOutputTokens.toLocaleString()}
                  </span>
                </div>
              </div>
            </Card>

            {/* Active Channels */}
            <Card className="p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {t("admin.dashboard.stat_active_channels")}
                </span>
                <div className="w-8 h-8 rounded-xl bg-[var(--status-success)]/12 text-[var(--status-success)] flex items-center justify-center shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2 tabular-nums">
                <div className="text-2xl font-bold font-mono tracking-tight text-[var(--text-primary)] flex items-baseline gap-1.5">
                  <span>{enabledChannelsCount}</span>
                  <span className="text-xs text-[var(--text-muted)] font-normal">/ {channels.length}</span>
                </div>
                <span className="text-xs font-mono font-semibold text-[var(--status-success)]">
                  {channelCapacityPct}%
                </span>
              </div>
              <div className="space-y-1.5 pt-1">
                <div className="w-full bg-[var(--bg-subtle)] h-1.5 rounded-full overflow-hidden">
                  <div
                    className="bg-[var(--status-success)] h-full transition-all duration-500 rounded-full"
                    style={{ width: `${channelCapacityPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  <span>{t("admin.dashboard.health_rate")}: {healthRate}%</span>
                  <span>
                    {activeChannelsCount}/{totalChannelsCount}
                  </span>
                </div>
              </div>
            </Card>

            {/* Budget Spend */}
            <Card className="p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {t("admin.dashboard.stat_budget_spent")}
                </span>
                <div className="w-8 h-8 rounded-xl bg-[var(--status-warning)]/12 text-[var(--status-warning)] flex items-center justify-center shrink-0">
                  <Database className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2 tabular-nums">
                <div className="text-2xl font-bold font-mono tracking-tight text-[var(--text-primary)]">
                  {currency} {totalCost.toFixed(4)}
                </div>
                <span className="text-xs font-mono font-semibold text-[var(--text-secondary)]">
                  {budgetPct}%
                </span>
              </div>
              <div className="space-y-1.5 pt-1">
                <div className="w-full bg-[var(--bg-subtle)] h-1.5 rounded-full overflow-hidden">
                  <div
                    className={`${budgetBarColor} h-full transition-all duration-500 rounded-full`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  <span className="truncate">
                    {t("admin.dashboard.stat_budget_limit")}: {currency} {dailyLimit.toFixed(2)}
                  </span>
                  <span className="truncate">
                    {t("admin.dashboard.stat_budget_remaining")}: {currency} {remainingBudget.toFixed(2)}
                  </span>
                </div>
              </div>
            </Card>

            {/* Registered Models */}
            <Card className="p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {t("admin.dashboard.stat_total_models")}
                </span>
                <div className="w-8 h-8 rounded-xl bg-[var(--status-info)]/12 text-[var(--status-info)] flex items-center justify-center shrink-0">
                  <Box className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums tracking-tight text-[var(--text-primary)]">
                {models.length}
              </div>
              <div className="flex items-center flex-wrap gap-1.5 text-[11px] pt-2 border-t border-[var(--border-subtle)] min-h-[26px]">
                {uniqueCapabilities.length > 0 ? (
                  uniqueCapabilities.slice(0, 4).map((cap) => (
                    <Badge key={cap} variant="secondary" size="sm">
                      {cap}
                    </Badge>
                  ))
                ) : (
                  <button
                    type="button"
                    onClick={() => navigateAdmin("models")}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--action-primary)] hover:underline cursor-pointer"
                  >
                    <span>{t("admin.sidebar.nav_models")}</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            </Card>
          </div>

          {/* 下方双栏：拓扑健康度与最新调用记录 */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Provider & Channel Topology */}
            <Card className="flex flex-col overflow-hidden min-h-[340px]">
              <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex items-center justify-between gap-2">
                <div className="font-semibold text-xs text-[var(--text-primary)] flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
                  <span className="truncate">{t("admin.dashboard.topology_title")}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
                    {channels.length}
                  </Badge>
                  <button
                    type="button"
                    onClick={() => navigateAdmin("channels")}
                    className="inline-flex items-center gap-0.5 text-xs text-[var(--action-primary)] hover:underline cursor-pointer"
                  >
                    <span>{t("admin.sidebar.nav_channels")}</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                </div>
              </div>

              {channels.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 py-16 text-center text-xs text-[var(--text-muted)]">
                  <Layers className="w-7 h-7 text-[var(--text-muted)]/60" />
                  <span>{loading ? t("common.loading") : t("admin.dashboard.empty_channels")}</span>
                  {!loading && (
                    <Button size="sm" variant="outline" onClick={() => navigateAdmin("channels")}>
                      {t("admin.channels.add_btn")}
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {/* Mobile Summary Cards (<640px) */}
                  <div className="sm:hidden divide-y divide-[var(--border-subtle)]">
                    {channels.map((ch) => {
                      const prov = providerMap.get(ch.provider_id);
                      const mdl = ch.model_id ? modelMap.get(ch.model_id) : undefined;
                      const isCooling = ch.breaker_state === "open" || ch.breaker_state === "cooling";
                      const isLive = ch.enabled && !isCooling;
                      const statusVariant = !ch.enabled ? "secondary" : isCooling ? "warning" : "success";
                      const statusLabel = !ch.enabled
                        ? t("admin.dashboard.status_disabled")
                        : isCooling
                        ? t("admin.dashboard.status_cooling")
                        : t("admin.dashboard.status_healthy");
                      const breakerKey = `admin.dashboard.breaker_${ch.breaker_state || "closed"}`;
                      const breakerVariant =
                        ch.breaker_state === "open"
                          ? "danger"
                          : ch.breaker_state === "cooling"
                          ? "warning"
                          : "success";
                      const modelDisplay =
                        ch.models && ch.models.length > 0
                          ? ch.models
                              .map((bm) => modelMap.get(bm.model_id)?.title || bm.upstream_model)
                              .filter(Boolean)
                              .join(", ")
                          : mdl?.title || ch.upstream_model || mdl?.upstream_name || ch.model_id || "-";

                      return (
                        <div key={ch.id} className="p-4 space-y-2.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                {isLive && (
                                  <span className="relative flex h-2 w-2 shrink-0">
                                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--status-success)] opacity-60" />
                                    <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--status-success)]" />
                                  </span>
                                )}
                                <ModelBrandIcon
                                  provider={prov?.code}
                                  protocol={prov?.protocol}
                                  size={15}
                                />
                                <span className="font-semibold text-[var(--text-primary)] truncate">
                                  {prov?.title || prov?.code || ch.provider_id}
                                </span>
                                <Badge variant="secondary" size="sm" className="font-mono">
                                  {prov?.protocol || t("admin.dashboard.protocol_unknown")}
                                </Badge>
                              </div>
                              <p className="font-mono text-[11px] text-[var(--text-muted)] truncate mt-1">
                                {modelDisplay}
                              </p>
                            </div>
                            <Badge variant={statusVariant} size="sm">
                              {statusLabel}
                            </Badge>
                          </div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                            {ch.base_url}
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-1 text-[11px] font-mono tabular-nums">
                            <div className="flex items-center gap-3 text-[var(--text-secondary)]">
                              <span>
                                {t("admin.dashboard.col_weight")}: {ch.weight}
                              </span>
                              <span>
                                {t("admin.dashboard.col_rpm")}: {ch.rpm}
                              </span>
                            </div>
                            <Badge variant={breakerVariant} size="sm">
                              {t(breakerKey)}
                            </Badge>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Table (>=640px) */}
                  <div className="hidden sm:block flex-1 overflow-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[var(--bg-subtle)]/75 text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider sticky top-0 z-10">
                        <tr>
                          <th className="px-5 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_provider")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_model")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_protocol")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_endpoint")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_weight")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_rpm")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_breaker")}</th>
                          <th className="px-5 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_status")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                        {channels.map((ch) => {
                          const prov = providerMap.get(ch.provider_id);
                          const mdl = ch.model_id ? modelMap.get(ch.model_id) : undefined;
                          const isCooling = ch.breaker_state === "open" || ch.breaker_state === "cooling";
                          const isLive = ch.enabled && !isCooling;
                          const statusVariant = !ch.enabled ? "secondary" : isCooling ? "warning" : "success";
                          const statusLabel = !ch.enabled
                            ? t("admin.dashboard.status_disabled")
                            : isCooling
                            ? t("admin.dashboard.status_cooling")
                            : t("admin.dashboard.status_healthy");

                          const breakerKey = `admin.dashboard.breaker_${ch.breaker_state || "closed"}`;
                          const breakerVariant =
                            ch.breaker_state === "open"
                              ? "danger"
                              : ch.breaker_state === "cooling"
                              ? "warning"
                              : "success";

                          const modelDisplay =
                            ch.models && ch.models.length > 0
                              ? ch.models
                                  .map((bm) => modelMap.get(bm.model_id)?.title || bm.upstream_model)
                                  .filter(Boolean)
                                  .join(", ")
                              : mdl?.title || ch.upstream_model || mdl?.upstream_name || ch.model_id || "-";

                          return (
                            <tr key={ch.id} className="hover:bg-[var(--bg-subtle)]/45 transition-colors">
                              <td className="px-5 py-3 font-semibold text-[var(--text-primary)] whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  {isLive && (
                                    <span className="relative flex h-2 w-2 shrink-0">
                                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--status-success)] opacity-60" />
                                      <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--status-success)]" />
                                    </span>
                                  )}
                                  <ModelBrandIcon
                                    provider={prov?.code}
                                    protocol={prov?.protocol}
                                    size={15}
                                  />
                                  <span>{prov?.title || prov?.code || ch.provider_id}</span>
                                </div>
                              </td>
                              <td
                                className="px-3 py-3 font-mono text-[var(--text-primary)] font-medium whitespace-nowrap"
                                title={modelDisplay}
                              >
                                <span className="max-w-[200px] truncate block">{modelDisplay}</span>
                              </td>
                              <td className="px-3 py-3 whitespace-nowrap">
                                <Badge variant="secondary" size="sm" className="font-mono">
                                  {prov?.protocol || t("admin.dashboard.protocol_unknown")}
                                </Badge>
                              </td>
                              <td className="px-3 py-3 font-mono text-[var(--text-muted)] max-w-xs truncate" title={ch.base_url}>
                                {ch.base_url}
                              </td>
                              <td className="px-3 py-3 font-mono tabular-nums font-semibold whitespace-nowrap">
                                {ch.weight}
                              </td>
                              <td className="px-3 py-3 font-mono tabular-nums whitespace-nowrap">
                                {ch.rpm} req/m
                              </td>
                              <td className="px-3 py-3 whitespace-nowrap">
                                <Badge variant={breakerVariant} size="sm">
                                  {t(breakerKey)}
                                </Badge>
                              </td>
                              <td className="px-5 py-3 whitespace-nowrap">
                                <Badge variant={statusVariant} size="sm">
                                  {statusLabel}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>

            {/* Recent Dispatches */}
            <Card className="flex flex-col overflow-hidden min-h-[340px]">
              <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex items-center justify-between gap-2">
                <div className="font-semibold text-xs text-[var(--text-primary)] flex items-center gap-2">
                  <Clock className="w-4 h-4 text-[var(--status-success)] shrink-0" />
                  <span className="truncate">{t("admin.dashboard.recent_usage_title")}</span>
                </div>
                <Badge variant="secondary" size="sm" className="font-mono tabular-nums shrink-0">
                  {usages.length}
                </Badge>
              </div>

              {usages.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-2.5 px-6 py-16 text-center text-xs text-[var(--text-muted)]">
                  <Clock className="w-7 h-7 text-[var(--text-muted)]/60" />
                  <span>{loading ? t("common.loading") : t("admin.dashboard.empty_usage")}</span>
                </div>
              ) : (
                <>
                  {/* Mobile Summary Cards (<640px) */}
                  <div className="sm:hidden divide-y divide-[var(--border-subtle)]">
                    {usages.map((u) => {
                      const mdl = modelMap.get(u.model_id);
                      const isSuccess = u.status === "succeeded" || u.status === "success";
                      const isDenied = u.status === "denied";
                      const statusVariant = isSuccess ? "success" : isDenied ? "warning" : "danger";
                      const outcomeKey = `admin.audit.outcome_${u.status.toLowerCase()}`;

                      return (
                        <div key={u.id} className="p-4 space-y-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[var(--action-primary)] font-medium truncate">
                              {(u.invocation_id || u.id).slice(0, 8)}...
                            </span>
                            <Badge variant={statusVariant} size="sm">
                              {t(outcomeKey, u.status)}
                            </Badge>
                          </div>
                          <div className="font-medium text-[var(--text-primary)] truncate">
                            {mdl?.title || u.model_id}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                            <span>
                              {u.input_tokens.toLocaleString()} / {u.output_tokens.toLocaleString()}
                            </span>
                            <span className="text-[var(--text-primary)] font-semibold">
                              {u.currency} {(u.cost_micros / 1000000).toFixed(6)} · {u.duration_ms}ms
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Table (>=640px) */}
                  <div className="hidden sm:block flex-1 overflow-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[var(--bg-subtle)]/75 text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider sticky top-0 z-10">
                        <tr>
                          <th className="px-5 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_invocation_id")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_model")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_input_tokens")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_output_tokens")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_cost")}</th>
                          <th className="px-3 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_duration")}</th>
                          <th className="px-5 py-2.5 whitespace-nowrap font-semibold">{t("admin.dashboard.col_status")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)] font-mono tabular-nums">
                        {usages.map((u) => {
                          const mdl = modelMap.get(u.model_id);
                          const isSuccess = u.status === "succeeded" || u.status === "success";
                          const isDenied = u.status === "denied";
                          const statusVariant = isSuccess ? "success" : isDenied ? "warning" : "danger";
                          const outcomeKey = `admin.audit.outcome_${u.status.toLowerCase()}`;

                          return (
                            <tr key={u.id} className="hover:bg-[var(--bg-subtle)]/45 transition-colors">
                              <td className="px-5 py-3 text-[var(--action-primary)] font-medium whitespace-nowrap">
                                {(u.invocation_id || u.id).slice(0, 8)}...
                              </td>
                              <td className="px-3 py-3 font-sans text-[var(--text-primary)] whitespace-nowrap">
                                {mdl?.title || u.model_id}
                              </td>
                              <td className="px-3 py-3 text-[var(--text-muted)] whitespace-nowrap">
                                {u.input_tokens.toLocaleString()}
                              </td>
                              <td className="px-3 py-3 text-[var(--text-muted)] whitespace-nowrap">
                                {u.output_tokens.toLocaleString()}
                              </td>
                              <td className="px-3 py-3 text-[var(--text-primary)] font-semibold whitespace-nowrap">
                                {u.currency} {(u.cost_micros / 1000000).toFixed(6)}
                              </td>
                              <td className="px-3 py-3 text-[var(--text-muted)] whitespace-nowrap">
                                {u.duration_ms}ms
                              </td>
                              <td className="px-5 py-3 whitespace-nowrap font-sans">
                                <Badge variant={statusVariant} size="sm">
                                  {t(outcomeKey, u.status)}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
