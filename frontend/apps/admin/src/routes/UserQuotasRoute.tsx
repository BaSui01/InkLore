/**
 * @inklore/admin-console - 用户额度与钱包管理独立页面 (UserQuotasRoute)
 * 提供全租户成员额度 Bento KPI 概览、成员钱包配额列表、批量充值/改分组、快捷冻结及计费分组管理
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Coins,
  CreditCard,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Badge, Button, SkeletonCard, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { useAdminSession } from "../context/AdminSessionContext";
import { AdminHeader } from "../components/AdminHeader";
import { AdminNotice } from "../components/AdminNotice";
import { AnimatedNumber, SpotlightCard } from "../components/DashboardCharts";
import { navigateAdmin } from "../navigation";
import {
  BillingGroup,
  LlmBudget,
  PlatformMember,
  UserWallet,
  fetchAllPlatformMembers,
  fetchLlmBudget,
  listAllBillingGroups,
  listAllWallets,
} from "../api/adminApi";
import { WalletsAndGroupsPanel } from "./WalletsAndGroupsPanel";
import { NANO_USD_PER_USD, formatNanoUsdCnyApprox } from "../utils/walletFormat";

function readInitialIntent(): {
  userId?: string;
  action?: "adjust" | "ledger";
} {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const userId = params.get("user_id") || undefined;
  const rawAction = params.get("action");
  const action =
    rawAction === "adjust" || rawAction === "ledger" ? rawAction : undefined;
  return { userId, action };
}

export function UserQuotasRoute() {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated } = useAdminSession();

  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [members, setMembers] = useState<PlatformMember[]>([]);
  const [wallets, setWallets] = useState<UserWallet[]>([]);
  const [groups, setGroups] = useState<BillingGroup[]>([]);
  const [budget, setBudget] = useState<LlmBudget | null>(null);

  const [intent, setIntent] = useState<{
    userId?: string;
    action?: "adjust" | "ledger";
  }>(() => readInitialIntent());

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [memberList, walletList, groupList, budgetInfo] = await Promise.all([
        fetchAllPlatformMembers(),
        listAllWallets(),
        listAllBillingGroups(),
        fetchLlmBudget(),
      ]);
      setMembers(memberList || []);
      setWallets(walletList || []);
      setGroups(groupList || []);
      setBudget(budgetInfo);
      setLoadedOnce(true);
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      void loadData();
    }
  }, [isAuthenticated, loadData]);

  const consumeIntent = useCallback(() => {
    setIntent({});
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.has("user_id") || params.has("action")) {
      params.delete("user_id");
      params.delete("action");
      const qs = params.toString();
      window.history.replaceState(
        null,
        "",
        window.location.pathname + (qs ? `?${qs}` : "")
      );
    }
  }, []);

  const kpi = useMemo(() => {
    let totalBalanceNano = 0;
    let totalRechargedNano = 0;
    let totalConsumedNano = 0;
    let activeCount = 0;
    let frozenCount = 0;

    const walletUserSet = new Set<string>();
    for (const w of wallets) {
      walletUserSet.add(w.user_id);
      totalBalanceNano += w.balance_nano_usd || 0;
      totalRechargedNano += w.total_recharged_nano_usd || 0;
      totalConsumedNano += w.total_consumed_nano_usd || 0;
      if (w.status === "frozen") {
        frozenCount += 1;
      } else {
        activeCount += 1;
      }
    }

    let uninitializedCount = 0;
    for (const m of members) {
      if (!walletUserSet.has(m.user_id)) {
        uninitializedCount += 1;
      }
    }

    const totalMembers = Math.max(members.length, wallets.length);
    const coveragePct =
      totalMembers > 0
        ? Math.min(100, Math.round((wallets.length / totalMembers) * 100))
        : 0;
    const utilizationPct =
      totalRechargedNano > 0
        ? Math.min(100, Math.round((totalConsumedNano / totalRechargedNano) * 100))
        : 0;

    return {
      totalBalanceUsd: totalBalanceNano / NANO_USD_PER_USD,
      totalBalanceCny: formatNanoUsdCnyApprox(
        totalBalanceNano,
        budget?.usd_to_cny_rate
      ),
      totalRechargedUsd: totalRechargedNano / NANO_USD_PER_USD,
      totalConsumedUsd: totalConsumedNano / NANO_USD_PER_USD,
      activeCount,
      frozenCount,
      uninitializedCount,
      totalMembers,
      coveragePct,
      utilizationPct,
    };
  }, [wallets, members, budget?.usd_to_cny_rate]);

  const dailySpentCny = budget ? budget.spent_micros / 1_000_000 : 0;
  const dailyLimitCny = budget ? budget.daily_limit_micros / 1_000_000 : 0;
  const dailyBudgetPct =
    dailyLimitCny > 0
      ? Math.min(100, Math.round((dailySpentCny / dailyLimitCny) * 100))
      : 0;

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col min-h-0 w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={loadError}
        success={actionSuccess}
        onRetry={loadError != null ? () => void loadData() : undefined}
        onDismiss={() => {
          setLoadError(null);
          setActionSuccess(null);
        }}
      />

      <AdminHeader
        title={t("admin.billing.quotas_page_title")}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              icon={<ArrowUpRight className="w-3.5 h-3.5" />}
              onClick={() => navigateAdmin("/users?tab=billing")}
            >
              {t("admin.billing.kpi_configure_rules")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={loading}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={() => void loadData()}
            >
              {t("common.refresh")}
            </Button>
          </div>
        }
      />

      {!loadedOnce && loading ? (
        <div className="flex-1 p-5 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
            {Array.from({ length: 4 }).map((_, idx) => (
              <SkeletonCard key={idx} lines={2} />
            ))}
          </div>
          <SkeletonCard lines={6} showFooter={false} />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* 顶部 4 大 Bento KPI 聚光灯卡片 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
            {/* 1. Hero Card: 总可用余额 */}
            <SpotlightCard
              hero
              className="p-5 flex flex-col justify-between gap-4 rounded-2xl"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">
                    {t("admin.billing.kpi_total_balance")}
                  </span>
                  <div className="flex items-baseline gap-1 mt-1.5 font-mono tabular-nums">
                    <span className="text-sm font-semibold text-[var(--text-muted)]">
                      $
                    </span>
                    <span className="text-[28px] leading-tight font-bold tracking-tight text-[var(--text-primary)]">
                      <AnimatedNumber
                        value={kpi.totalBalanceUsd}
                        decimals={2}
                        formatLocale={false}
                      />
                    </span>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-[var(--action-primary)]/14 border border-[var(--action-primary)]/25 text-[var(--action-primary)] flex items-center justify-center shrink-0">
                  <Wallet className="w-4 h-4" />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                <span>{kpi.totalBalanceCny || "USD"}</span>
                <span>
                  {t("admin.billing.kpi_active_count")}:{" "}
                  <strong className="text-[var(--status-success)]">
                    {kpi.activeCount}
                  </strong>
                </span>
              </div>
            </SpotlightCard>

            {/* 2. 累计充值 & 钱包开通覆盖率 */}
            <SpotlightCard className="p-5 flex flex-col justify-between gap-4 rounded-2xl">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">
                    {t("admin.billing.kpi_total_recharged")}
                  </span>
                  <div className="flex items-baseline gap-1 mt-1.5 font-mono tabular-nums">
                    <span className="text-sm font-semibold text-[var(--text-muted)]">
                      $
                    </span>
                    <span className="text-[28px] leading-tight font-bold tracking-tight text-[var(--text-primary)]">
                      <AnimatedNumber
                        value={kpi.totalRechargedUsd}
                        decimals={2}
                        formatLocale={false}
                      />
                    </span>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-[var(--status-success)]/12 border border-[var(--status-success)]/25 text-[var(--status-success)] flex items-center justify-center shrink-0">
                  <CreditCard className="w-4 h-4" />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--status-success)] rounded-full transition-all duration-500"
                    style={{ width: `${kpi.coveragePct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  <span>{t("admin.billing.kpi_wallet_coverage")}</span>
                  <span>
                    {wallets.length}/{kpi.totalMembers} ({kpi.coveragePct}%)
                  </span>
                </div>
              </div>
            </SpotlightCard>

            {/* 3. 累计消耗 & 消耗占比 */}
            <SpotlightCard className="p-5 flex flex-col justify-between gap-4 rounded-2xl">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">
                    {t("admin.billing.kpi_total_consumed")}
                  </span>
                  <div className="flex items-baseline gap-1 mt-1.5 font-mono tabular-nums">
                    <span className="text-sm font-semibold text-[var(--text-muted)]">
                      $
                    </span>
                    <span className="text-[28px] leading-tight font-bold tracking-tight text-[var(--text-primary)]">
                      <AnimatedNumber
                        value={kpi.totalConsumedUsd}
                        decimals={4}
                        formatLocale={false}
                      />
                    </span>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-[var(--status-warning)]/12 border border-[var(--status-warning)]/25 text-[var(--status-warning)] flex items-center justify-center shrink-0">
                  <TrendingUp className="w-4 h-4" />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--status-warning)] rounded-full transition-all duration-500"
                    style={{ width: `${kpi.utilizationPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  <span>{t("admin.billing.kpi_utilization")}</span>
                  <span>{kpi.utilizationPct}%</span>
                </div>
              </div>
            </SpotlightCard>

            {/* 4. 账户状态分布 & 租户日预算护栏 */}
            <SpotlightCard className="p-5 flex flex-col justify-between gap-4 rounded-2xl">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">
                    {t("admin.billing.kpi_tenant_daily_budget")}
                  </span>
                  <div className="flex items-baseline gap-1.5 mt-1.5 font-mono tabular-nums">
                    <span className="text-xs font-semibold text-[var(--text-muted)]">
                      CNY
                    </span>
                    <span className="text-[26px] leading-tight font-bold tracking-tight text-[var(--text-primary)]">
                      <AnimatedNumber
                        value={dailySpentCny}
                        decimals={2}
                        formatLocale={false}
                      />
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">
                      / {dailyLimitCny > 0 ? dailyLimitCny.toFixed(0) : "∞"}
                    </span>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-[var(--status-info)]/12 border border-[var(--status-info)]/25 text-[var(--status-info)] flex items-center justify-center shrink-0">
                  {budget?.over_budget ? (
                    <Coins className="w-4 h-4 text-[var(--status-danger)]" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-1.5 flex-wrap text-[11px] font-mono tabular-nums">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Badge variant="success" size="sm">
                    {t("admin.billing.kpi_active_count")} {kpi.activeCount}
                  </Badge>
                  <Badge variant="danger" size="sm">
                    {t("admin.billing.kpi_frozen_count")} {kpi.frozenCount}
                  </Badge>
                  <Badge variant="secondary" size="sm">
                    {t("admin.billing.kpi_uninitialized_count")}{" "}
                    {kpi.uninitializedCount}
                  </Badge>
                </div>
                {budget?.usd_to_cny_rate && (
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {t("admin.billing.kpi_exchange_rate")}:{" "}
                    {budget.usd_to_cny_rate.toFixed(2)}
                    {dailyLimitCny > 0 ? ` · ${dailyBudgetPct}%` : ""}
                  </span>
                )}
              </div>
            </SpotlightCard>
          </div>

          {/* 成员钱包配额与计费分组主面板 */}
          <WalletsAndGroupsPanel
            mode="standalone"
            sectionOrder="wallets-first"
            members={members}
            externalWallets={wallets}
            externalGroups={groups}
            externalLoading={loading}
            usdToCnyRate={budget?.usd_to_cny_rate}
            initialFocusUserId={intent.userId}
            initialAction={intent.action}
            onConsumeInitialIntent={consumeIntent}
            onDataMutated={loadData}
            onSuccess={(msg) => {
              setActionSuccess(msg);
              toast.success(msg);
            }}
          />
        </div>
      )}
    </div>
  );
}
