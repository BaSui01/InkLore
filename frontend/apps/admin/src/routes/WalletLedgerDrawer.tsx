/**
 * @inklore/admin-console - 用户钱包流水账本抽屉 (WalletLedgerDrawer)
 * 右侧滑出抽屉展示不可变双式流水、流水类型筛选、余额汇总与快捷调账入口
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { CreditCard, RefreshCw } from "lucide-react";
import { Badge, Button, CopyButton, Drawer, SegmentedControl } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  PlatformMember,
  UserWallet,
  WalletTransaction,
  listWalletTransactions,
} from "../api/adminApi";
import { StatusBadge } from "../components/StatusBadge";
import {
  formatNanoUsd,
  formatNanoUsdCnyApprox,
  formatWalletDateTime,
} from "../utils/walletFormat";

export type TxKindFilter =
  | "all"
  | "recharge"
  | "admin_adjust"
  | "pre_consume_hold"
  | "settle_refund"
  | "settle_extra_debit"
  | "release_hold";

const TX_KIND_LABEL_KEYS: Record<WalletTransaction["tx_kind"], string> = {
  recharge: "admin.billing.tx_kind_recharge",
  admin_adjust: "admin.billing.tx_kind_admin_adjust",
  pre_consume_hold: "admin.billing.tx_kind_pre_consume_hold",
  settle_refund: "admin.billing.tx_kind_settle_refund",
  settle_extra_debit: "admin.billing.tx_kind_settle_extra_debit",
  release_hold: "admin.billing.tx_kind_release_hold",
};

function txKindBadgeVariant(
  kind: WalletTransaction["tx_kind"]
): "success" | "warning" | "danger" | "info" | "secondary" {
  switch (kind) {
    case "recharge":
      return "success";
    case "admin_adjust":
      return "info";
    case "pre_consume_hold":
      return "warning";
    case "settle_extra_debit":
      return "danger";
    default:
      return "secondary";
  }
}

export interface WalletLedgerDrawerProps {
  open: boolean;
  userId: string;
  member?: PlatformMember;
  wallet?: UserWallet;
  usdToCnyRate?: number;
  onClose: () => void;
  onRequestAdjust?: (userId: string) => void;
}

export function WalletLedgerDrawer({
  open,
  userId,
  member,
  wallet,
  usdToCnyRate,
  onClose,
  onRequestAdjust,
}: WalletLedgerDrawerProps) {
  const { t } = useTranslation();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<WalletTransaction[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [txFilter, setTxFilter] = useState<TxKindFilter>("all");

  const loadInitial = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(null);
    setItems([]);
    setCursor(null);
    setHasMore(false);
    try {
      const res = await listWalletTransactions(userId, 50);
      setItems(res.items || []);
      setCursor(res.next_cursor || null);
      setHasMore(Boolean(res.has_more));
    } catch (err: unknown) {
      setError(safeErrorText(err, t));
    } finally {
      setLoading(false);
    }
  }, [userId, t]);

  useEffect(() => {
    if (open && userId) {
      setTxFilter("all");
      void loadInitial();
    }
  }, [open, userId, loadInitial]);

  const handleLoadMore = async () => {
    if (!userId || !cursor || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listWalletTransactions(userId, 50, cursor);
      setItems((prev) => [...prev, ...(res.items || [])]);
      setCursor(res.next_cursor || null);
      setHasMore(Boolean(res.has_more));
    } catch (err: unknown) {
      setError(safeErrorText(err, t));
    } finally {
      setLoading(false);
    }
  };

  const filteredItems = useMemo(() => {
    if (txFilter === "all") return items;
    return items.filter((item) => item.tx_kind === txFilter);
  }, [items, txFilter]);

  const displayName = member?.display_name || userId;
  const cnyApprox = wallet
    ? formatNanoUsdCnyApprox(wallet.balance_nano_usd, usdToCnyRate)
    : null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="lg"
      title={t("admin.billing.wallet_ledger_title", displayName)}
      subtitle={member ? `${member.email} · ${userId}` : userId}
      footer={
        <div className="w-full flex items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />}
            onClick={() => void loadInitial()}
            disabled={loading}
          >
            {t("common.refresh")}
          </Button>
          <div className="flex items-center gap-2">
            {onRequestAdjust && userId && (
              <Button
                type="button"
                size="sm"
                variant="primary"
                icon={<CreditCard className="w-3.5 h-3.5" />}
                onClick={() => {
                  onClose();
                  onRequestAdjust(userId);
                }}
              >
                {t("admin.billing.wallet_adjust_action")}
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              {t("ui.close")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        {/* 钱包当前概览栏 */}
        <div className="p-3.5 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
          <div>
            <span className="text-[11px] text-[var(--text-muted)] block">
              {t("admin.billing.ledger_summary_balance")}
            </span>
            <span className="text-sm font-bold font-mono text-[var(--status-success)]">
              {formatNanoUsd(wallet?.balance_nano_usd ?? 0)}
            </span>
            {cnyApprox && (
              <span className="block text-[10px] font-mono text-[var(--text-muted)]">
                {cnyApprox}
              </span>
            )}
          </div>
          <div>
            <span className="text-[11px] text-[var(--text-muted)] block">
              {t("admin.billing.wallet_recharged_usd")}
            </span>
            <span className="text-sm font-semibold font-mono text-[var(--text-primary)]">
              {formatNanoUsd(wallet?.total_recharged_nano_usd ?? 0)}
            </span>
          </div>
          <div>
            <span className="text-[11px] text-[var(--text-muted)] block">
              {t("admin.billing.wallet_consumed_usd")}
            </span>
            <span className="text-sm font-semibold font-mono text-[var(--text-secondary)]">
              {formatNanoUsd(wallet?.total_consumed_nano_usd ?? 0)}
            </span>
          </div>
          <div className="flex flex-col items-start justify-center gap-1">
            {wallet ? (
              <>
                <StatusBadge
                  status={wallet.status === "active" ? "active" : "open"}
                  label={
                    wallet.status === "active"
                      ? t("admin.billing.status_active")
                      : t("admin.billing.status_frozen")
                  }
                />
                <Badge variant="secondary" size="sm" className="font-mono">
                  {wallet.group_code}
                </Badge>
              </>
            ) : (
              <Badge variant="secondary" size="sm">
                {t("admin.billing.status_uninitialized")}
              </Badge>
            )}
          </div>
        </div>

        {/* 流水类型快速筛选 */}
        <div className="overflow-x-auto pb-1">
          <SegmentedControl<TxKindFilter>
            size="sm"
            value={txFilter}
            onChange={setTxFilter}
            ariaLabel={t("admin.billing.wallet_tx_kind")}
            options={[
              { value: "all", label: t("admin.billing.tx_kind_all") },
              { value: "recharge", label: t("admin.billing.tx_kind_recharge") },
              { value: "admin_adjust", label: t("admin.billing.tx_kind_admin_adjust") },
              { value: "pre_consume_hold", label: t("admin.billing.tx_kind_pre_consume_hold") },
              { value: "settle_refund", label: t("admin.billing.tx_kind_settle_refund") },
              { value: "settle_extra_debit", label: t("admin.billing.tx_kind_settle_extra_debit") },
              { value: "release_hold", label: t("admin.billing.tx_kind_release_hold") },
            ]}
          />
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium"
          >
            {error}
          </div>
        )}

        {/* 流水表格 */}
        <div className="rounded-xl border border-[var(--border-decorative)] overflow-hidden bg-[var(--bg-surface)]">
          <div className="overflow-x-auto">
            <table className="admin-table w-full text-left border-collapse">
              <thead>
                <tr>
                  <th scope="col" className="p-2.5">{t("admin.billing.ledger_col_time")}</th>
                  <th scope="col" className="p-2.5">{t("admin.billing.wallet_tx_kind")}</th>
                  <th scope="col" className="p-2.5">{t("admin.billing.ledger_col_amount")}</th>
                  <th scope="col" className="p-2.5">{t("admin.billing.ledger_col_balance_after")}</th>
                  <th scope="col" className="p-2.5">{t("admin.billing.wallet_note")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-[var(--text-muted)]">
                      {loading ? t("common.loading") : t("admin.billing.ledger_empty")}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((tx) => (
                    <tr key={tx.id}>
                      <td className="p-2.5 font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                        {formatWalletDateTime(tx.created_at)}
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        <Badge
                          variant={txKindBadgeVariant(tx.tx_kind)}
                          size="sm"
                        >
                          {t(TX_KIND_LABEL_KEYS[tx.tx_kind] || tx.tx_kind)}
                        </Badge>
                      </td>
                      <td
                        className={`p-2.5 font-mono font-semibold whitespace-nowrap ${
                          tx.amount_nano_usd >= 0
                            ? "text-[var(--status-success)]"
                            : "text-[var(--status-danger)]"
                        }`}
                      >
                        {formatNanoUsd(tx.amount_nano_usd, { signed: true })}
                      </td>
                      <td className="p-2.5 font-mono text-[var(--text-primary)] whitespace-nowrap">
                        {formatNanoUsd(tx.balance_after_nano_usd)}
                      </td>
                      <td className="p-2.5 text-[var(--text-secondary)] max-w-[240px]">
                        <div className="truncate" title={tx.note || ""}>
                          {tx.note || "-"}
                        </div>
                        {tx.reference_id && (
                          <div className="flex items-center gap-1 text-[10px] font-mono text-[var(--text-muted)] mt-0.5">
                            <span className="truncate max-w-[120px]">
                              {t("admin.billing.ledger_col_ref")}: {tx.reference_id}
                            </span>
                            <CopyButton
                              text={tx.reference_id}
                              size="icon"
                              variant="ghost"
                              className="h-4 w-4"
                            />
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {hasMore && (
          <div className="flex justify-center pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={loading}
              onClick={() => void handleLoadMore()}
            >
              {t("admin.audit.btn_load_more")}
            </Button>
          </div>
        )}
      </div>
    </Drawer>
  );
}
