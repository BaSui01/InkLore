/**
 * @inklore/admin-console - 计费分组与用户钱包配额面板 (WalletsAndGroupsPanel)
 * 覆盖 BillingGroup CRUD (group_ratio / pre_consume_multiplier) 与 UserWallet 余额调整、流水审计。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CreditCard,
  Edit3,
  History,
  Plus,
  RefreshCw,
  Users,
  Wallet,
} from "lucide-react";
import { Badge, Button, CopyButton, Input, Modal, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  BillingGroup,
  PlatformMember,
  UserWallet,
  WalletTransaction,
  adjustWallet,
  createBillingGroup,
  listBillingGroups,
  listWalletTransactions,
  listWallets,
  updateBillingGroup,
} from "../api/adminApi";

const NANO_USD_PER_USD = 1_000_000_000;

function formatNanoUsd(nanoUsd: number): string {
  const usd = nanoUsd / NANO_USD_PER_USD;
  return `$${usd.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}

function formatDate(isoStr: string): string {
  if (!isoStr) return "-";
  try {
    const d = new Date(isoStr);
    return (
      d.toLocaleDateString() +
      " " +
      d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    );
  } catch {
    return isoStr;
  }
}

interface WalletsAndGroupsPanelProps {
  members: PlatformMember[];
  onSuccess: (msg: string) => void;
}

export function WalletsAndGroupsPanel({
  members,
  onSuccess,
}: WalletsAndGroupsPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [groups, setGroups] = useState<BillingGroup[]>([]);
  const [wallets, setWallets] = useState<UserWallet[]>([]);

  // Billing Group modal state
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<BillingGroup | null>(null);
  const [groupCode, setGroupCode] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupRatio, setGroupRatio] = useState("1.0");
  const [groupPreConsume, setGroupPreConsume] = useState("1.0");
  const [groupIsDefault, setGroupIsDefault] = useState(false);
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);

  // Wallet Adjust modal state
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjustTargetWallet, setAdjustTargetWallet] = useState<UserWallet | null>(null);
  const [adjustUserId, setAdjustUserId] = useState("");
  const [adjustTxKind, setAdjustTxKind] = useState<"recharge" | "admin_adjust">("recharge");
  const [adjustUsdInput, setAdjustUsdInput] = useState("");
  const [adjustGroupCode, setAdjustGroupCode] = useState("");
  const [adjustStatus, setAdjustStatus] = useState<"active" | "frozen">("active");
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);

  // Wallet Transactions Ledger modal state
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerUserId, setLedgerUserId] = useState("");
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [ledgerItems, setLedgerItems] = useState<WalletTransaction[]>([]);
  const [ledgerCursor, setLedgerCursor] = useState<string | null>(null);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);

  const memberByUserId = useMemo(() => {
    const map = new Map<string, PlatformMember>();
    members.forEach((m) => map.set(m.user_id, m));
    return map;
  }, [members]);

  const loadBillingData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [groupsRes, walletsRes] = await Promise.all([
        listBillingGroups(100),
        listWallets(100),
      ]);
      setGroups(groupsRes.items || []);
      setWallets(walletsRes.items || []);
    } catch (err: unknown) {
      setLoadError(safeErrorText(err, t));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadBillingData();
  }, [loadBillingData]);

  const openCreateGroupModal = () => {
    setEditingGroup(null);
    setGroupCode("");
    setGroupName("");
    setGroupRatio("1.0");
    setGroupPreConsume("1.2");
    setGroupIsDefault(groups.length === 0);
    setGroupError(null);
    setGroupModalOpen(true);
  };

  const openEditGroupModal = (g: BillingGroup) => {
    setEditingGroup(g);
    setGroupCode(g.code);
    setGroupName(g.name);
    setGroupRatio(String(g.group_ratio));
    setGroupPreConsume(String(g.pre_consume_multiplier));
    setGroupIsDefault(g.is_default);
    setGroupError(null);
    setGroupModalOpen(true);
  };

  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = groupCode.trim();
    const name = groupName.trim();
    const ratio = Number(groupRatio);
    const preConsume = Number(groupPreConsume);
    if (!code || !name) {
      setGroupError(t("admin.users.err_fields_required"));
      return;
    }
    if (!Number.isFinite(ratio) || ratio < 0) {
      setGroupError(t("admin.billing.err_group_ratio"));
      return;
    }
    if (!Number.isFinite(preConsume) || preConsume < 1.0) {
      setGroupError(t("admin.billing.err_pre_consume_multiplier"));
      return;
    }

    setGroupSaving(true);
    setGroupError(null);
    try {
      if (editingGroup) {
        await updateBillingGroup(editingGroup.id, {
          code,
          name,
          group_ratio: ratio,
          pre_consume_multiplier: preConsume,
          is_default: groupIsDefault,
          expected_revision: editingGroup.revision,
        });
      } else {
        await createBillingGroup({
          code,
          name,
          group_ratio: ratio,
          pre_consume_multiplier: preConsume,
          is_default: groupIsDefault,
        });
      }
      setGroupModalOpen(false);
      const msg = t("common.success");
      onSuccess(msg);
      toast.success(msg);
      await loadBillingData();
    } catch (err: unknown) {
      setGroupError(safeErrorText(err, t));
    } finally {
      setGroupSaving(false);
    }
  };

  const openAdjustModal = (wallet: UserWallet | null) => {
    const defaultGroup = groups.find((g) => g.is_default)?.code || groups[0]?.code || "";
    setAdjustTargetWallet(wallet);
    setAdjustUserId(wallet?.user_id || members[0]?.user_id || "");
    setAdjustTxKind("recharge");
    setAdjustUsdInput("");
    setAdjustGroupCode(wallet?.group_code || defaultGroup);
    setAdjustStatus(wallet?.status || "active");
    setAdjustNote("");
    setAdjustError(null);
    setAdjustModalOpen(true);
  };

  const handleSubmitAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustUserId) {
      setAdjustError(t("admin.billing.err_wallet_user_required"));
      return;
    }
    const usdNum = adjustUsdInput.trim() === "" ? 0 : Number(adjustUsdInput);
    if (!Number.isFinite(usdNum)) {
      setAdjustError(t("admin.billing.err_wallet_amount_invalid"));
      return;
    }
    const deltaNanoUsd = Math.round(usdNum * NANO_USD_PER_USD);
    if (adjustTxKind === "recharge" && deltaNanoUsd <= 0) {
      setAdjustError(t("admin.billing.err_recharge_positive"));
      return;
    }

    setAdjustSaving(true);
    setAdjustError(null);
    try {
      await adjustWallet(adjustUserId, {
        delta_nano_usd: deltaNanoUsd,
        tx_kind: adjustTxKind,
        ...(adjustGroupCode ? { group_code: adjustGroupCode } : {}),
        status: adjustStatus,
        note: adjustNote.trim(),
        ...(adjustTargetWallet ? { expected_revision: adjustTargetWallet.revision } : {}),
      });
      setAdjustModalOpen(false);
      const msg = t("common.success");
      onSuccess(msg);
      toast.success(msg);
      await loadBillingData();
    } catch (err: unknown) {
      setAdjustError(safeErrorText(err, t));
    } finally {
      setAdjustSaving(false);
    }
  };

  const openLedgerModal = async (userId: string) => {
    setLedgerUserId(userId);
    setLedgerItems([]);
    setLedgerCursor(null);
    setLedgerHasMore(false);
    setLedgerError(null);
    setLedgerOpen(true);
    setLedgerLoading(true);
    try {
      const res = await listWalletTransactions(userId, 50);
      setLedgerItems(res.items || []);
      setLedgerCursor(res.next_cursor || null);
      setLedgerHasMore(Boolean(res.has_more));
    } catch (err: unknown) {
      setLedgerError(safeErrorText(err, t));
    } finally {
      setLedgerLoading(false);
    }
  };

  const handleLoadMoreLedger = async () => {
    if (!ledgerUserId || !ledgerCursor || ledgerLoading) return;
    setLedgerLoading(true);
    setLedgerError(null);
    try {
      const res = await listWalletTransactions(ledgerUserId, 50, ledgerCursor);
      setLedgerItems((prev) => [...prev, ...(res.items || [])]);
      setLedgerCursor(res.next_cursor || null);
      setLedgerHasMore(Boolean(res.has_more));
    } catch (err: unknown) {
      setLedgerError(safeErrorText(err, t));
    } finally {
      setLedgerLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {loadError && (
        <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium">
          {loadError}
        </div>
      )}

      {/* 计费分组面板 */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
            <Users className="w-4 h-4 text-[var(--action-primary)]" />
            <span>{t("admin.billing.groups_title")}</span>
            <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
              {groups.length}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />}
              onClick={() => void loadBillingData()}
            >
              {t("common.refresh")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={openCreateGroupModal}
            >
              {t("admin.billing.add_group_btn")}
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[var(--bg-subtle)]/90 text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono">
              <tr>
                <th className="p-3.5 font-semibold">{t("admin.billing.group_code")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.group_name")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.group_ratio")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.pre_consume_multiplier")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.group_default")}</th>
                <th className="p-3.5 font-semibold text-right">{t("admin.users.col_actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
              {groups.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-[var(--text-muted)]">
                    {loading ? t("common.loading") : t("admin.billing.groups_empty")}
                  </td>
                </tr>
              ) : (
                groups.map((g) => (
                  <tr key={g.id} className="hover:bg-[var(--bg-subtle)]/50 transition-colors">
                    <td className="p-3.5 font-mono font-semibold text-[var(--text-primary)]">
                      {g.code}
                    </td>
                    <td className="p-3.5 text-[var(--text-primary)]">{g.name}</td>
                    <td className="p-3.5 font-mono">{g.group_ratio.toFixed(4)}x</td>
                    <td className="p-3.5 font-mono">{g.pre_consume_multiplier.toFixed(2)}x</td>
                    <td className="p-3.5">
                      {g.is_default ? (
                        <Badge variant="success" size="sm">
                          {t("admin.billing.default_badge")}
                        </Badge>
                      ) : (
                        <span className="text-[var(--text-muted)]">-</span>
                      )}
                    </td>
                    <td className="p-3.5 text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        icon={<Edit3 className="w-3.5 h-3.5" />}
                        onClick={() => openEditGroupModal(g)}
                      >
                        {t("common.edit")}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 用户钱包列表面板 */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[var(--status-success)]" />
            <span>{t("admin.billing.wallets_title")}</span>
            <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
              {wallets.length}
            </Badge>
          </div>
          <Button
            size="sm"
            variant="primary"
            icon={<CreditCard className="w-3.5 h-3.5" />}
            onClick={() => openAdjustModal(null)}
          >
            {t("admin.billing.wallet_adjust_btn")}
          </Button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[var(--bg-subtle)]/90 text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono">
              <tr>
                <th className="p-3.5 font-semibold">{t("admin.users.col_user")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.group_code")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.wallet_balance_usd")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.wallet_recharged_usd")}</th>
                <th className="p-3.5 font-semibold">{t("admin.billing.wallet_consumed_usd")}</th>
                <th className="p-3.5 font-semibold">{t("admin.users.col_status")}</th>
                <th className="p-3.5 font-semibold text-right">{t("admin.users.col_actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
              {wallets.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-[var(--text-muted)]">
                    {loading ? t("common.loading") : t("admin.billing.wallets_empty")}
                  </td>
                </tr>
              ) : (
                wallets.map((w) => {
                  const member = memberByUserId.get(w.user_id);
                  return (
                    <tr key={w.user_id} className="hover:bg-[var(--bg-subtle)]/50 transition-colors">
                      <td className="p-3.5">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {member?.display_name || w.user_id}
                        </div>
                        <div className="flex items-center gap-1 text-[10px] font-mono text-[var(--text-muted)]">
                          <span className="truncate max-w-[200px]">
                            {member ? `${member.email} · ${w.user_id}` : w.user_id}
                          </span>
                          <CopyButton text={w.user_id} size="icon" variant="ghost" className="h-5 w-5" />
                        </div>
                      </td>
                      <td className="p-3.5 font-mono">
                        <Badge variant="secondary" size="sm">
                          {w.group_code}
                        </Badge>
                      </td>
                      <td className="p-3.5 font-mono font-semibold text-[var(--status-success)]">
                        {formatNanoUsd(w.balance_nano_usd)}
                      </td>
                      <td className="p-3.5 font-mono text-[var(--text-primary)]">
                        {formatNanoUsd(w.total_recharged_nano_usd)}
                      </td>
                      <td className="p-3.5 font-mono text-[var(--text-secondary)]">
                        {formatNanoUsd(w.total_consumed_nano_usd)}
                      </td>
                      <td className="p-3.5">
                        <Badge
                          variant={w.status === "active" ? "success" : "danger"}
                          size="sm"
                        >
                          {w.status}
                        </Badge>
                      </td>
                      <td className="p-3.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            icon={<CreditCard className="w-3.5 h-3.5" />}
                            onClick={() => openAdjustModal(w)}
                          >
                            {t("admin.billing.wallet_adjust_action")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<History className="w-3.5 h-3.5" />}
                            onClick={() => void openLedgerModal(w.user_id)}
                          >
                            {t("admin.billing.wallet_ledger_action")}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Billing Group Create/Edit Modal */}
      <Modal
        open={groupModalOpen}
        onClose={() => !groupSaving && setGroupModalOpen(false)}
        title={
          editingGroup
            ? t("admin.billing.edit_group_title")
            : t("admin.billing.create_group_title")
        }
        maxWidth="md"
      >
        <form onSubmit={handleSaveGroup} className="space-y-3.5 text-xs">
          {groupError && (
            <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium">
              {groupError}
            </div>
          )}
          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.billing.group_code")}
            </span>
            <Input
              value={groupCode}
              onChange={(e) => setGroupCode(e.target.value)}
              placeholder="default / vip / enterprise"
              className="font-mono"
            />
          </label>
          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.billing.group_name")}
            </span>
            <Input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Standard / VIP"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.billing.group_ratio")}
              </span>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={groupRatio}
                onChange={(e) => setGroupRatio(e.target.value)}
                className="font-mono"
              />
            </label>
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.billing.pre_consume_multiplier")}
              </span>
              <Input
                type="number"
                step="0.05"
                min="1"
                value={groupPreConsume}
                onChange={(e) => setGroupPreConsume(e.target.value)}
                className="font-mono"
              />
            </label>
          </div>
          <label className="flex items-center gap-2 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={groupIsDefault}
              onChange={(e) => setGroupIsDefault(e.target.checked)}
              className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
            />
            <span>{t("admin.billing.group_default")}</span>
          </label>
          <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-decorative)]">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setGroupModalOpen(false)}
              disabled={groupSaving}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={groupSaving}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Wallet Adjust Modal */}
      <Modal
        open={adjustModalOpen}
        onClose={() => !adjustSaving && setAdjustModalOpen(false)}
        title={t("admin.billing.wallet_adjust_title")}
        maxWidth="md"
      >
        <form onSubmit={handleSubmitAdjust} className="space-y-3.5 text-xs">
          {adjustError && (
            <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium">
              {adjustError}
            </div>
          )}

          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.users.col_user")}
            </span>
            <select
              value={adjustUserId}
              disabled={Boolean(adjustTargetWallet)}
              onChange={(e) => setAdjustUserId(e.target.value)}
              className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs"
            >
              <option value="">{t("common.select")}</option>
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.display_name} ({m.email})
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.billing.wallet_tx_kind")}
              </span>
              <select
                value={adjustTxKind}
                onChange={(e) =>
                  setAdjustTxKind(e.target.value as "recharge" | "admin_adjust")
                }
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs font-mono"
              >
                <option value="recharge">recharge</option>
                <option value="admin_adjust">admin_adjust</option>
              </select>
            </label>
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.billing.wallet_delta_usd")}
              </span>
              <Input
                type="number"
                step="0.0001"
                value={adjustUsdInput}
                onChange={(e) => setAdjustUsdInput(e.target.value)}
                placeholder="10.00"
                className="font-mono"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.billing.group_code")}
              </span>
              <select
                value={adjustGroupCode}
                onChange={(e) => setAdjustGroupCode(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs font-mono"
              >
                <option value="">(default)</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.code}>
                    {g.code} ({g.name} · {g.group_ratio}x)
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.users.col_status")}
              </span>
              <select
                value={adjustStatus}
                onChange={(e) =>
                  setAdjustStatus(e.target.value as "active" | "frozen")
                }
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs font-mono"
              >
                <option value="active">active</option>
                <option value="frozen">frozen</option>
              </select>
            </label>
          </div>

          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.billing.wallet_note")}
            </span>
            <Input
              value={adjustNote}
              onChange={(e) => setAdjustNote(e.target.value)}
              placeholder={t("admin.billing.wallet_note_ph")}
            />
          </label>

          <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-decorative)]">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setAdjustModalOpen(false)}
              disabled={adjustSaving}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={adjustSaving}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Wallet Transactions Ledger Modal */}
      <Modal
        open={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        title={t(
          "admin.billing.wallet_ledger_title",
          memberByUserId.get(ledgerUserId)?.display_name || ledgerUserId
        )}
        maxWidth="2xl"
      >
        <div className="space-y-3 text-xs">
          {ledgerError && (
            <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium">
              {ledgerError}
            </div>
          )}
          <div className="max-h-96 overflow-auto rounded-xl border border-[var(--border-decorative)]">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-[var(--bg-subtle)] border-b border-[var(--border-decorative)] font-mono text-[var(--text-secondary)]">
                <tr>
                  <th className="p-2.5">{t("admin.billing.ledger_col_time")}</th>
                  <th className="p-2.5">{t("admin.billing.wallet_tx_kind")}</th>
                  <th className="p-2.5">{t("admin.billing.ledger_col_amount")}</th>
                  <th className="p-2.5">{t("admin.billing.ledger_col_balance_after")}</th>
                  <th className="p-2.5">{t("admin.billing.wallet_note")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                {ledgerItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-[var(--text-muted)]">
                      {ledgerLoading ? t("common.loading") : t("admin.billing.ledger_empty")}
                    </td>
                  </tr>
                ) : (
                  ledgerItems.map((tx) => (
                    <tr key={tx.id} className="hover:bg-[var(--bg-subtle)]/40">
                      <td className="p-2.5 font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                        {formatDate(tx.created_at)}
                      </td>
                      <td className="p-2.5 font-mono">
                        <Badge variant="secondary" size="sm">
                          {tx.tx_kind}
                        </Badge>
                      </td>
                      <td
                        className={`p-2.5 font-mono font-semibold ${
                          tx.amount_nano_usd >= 0
                            ? "text-[var(--status-success)]"
                            : "text-[var(--status-danger)]"
                        }`}
                      >
                        {tx.amount_nano_usd >= 0 ? "+" : ""}
                        {formatNanoUsd(tx.amount_nano_usd)}
                      </td>
                      <td className="p-2.5 font-mono text-[var(--text-primary)]">
                        {formatNanoUsd(tx.balance_after_nano_usd)}
                      </td>
                      <td className="p-2.5 text-[var(--text-secondary)]">
                        {tx.note || "-"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {ledgerHasMore && (
            <div className="flex justify-center">
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={ledgerLoading}
                onClick={() => void handleLoadMoreLedger()}
              >
                {t("admin.audit.btn_load_more")}
              </Button>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
