import React from "react";
import { AlertTriangle, Plus, Sparkles } from "lucide-react";
import { Badge, Button, Input, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { BillingGroup, PlatformMember, UserWallet } from "../api/adminApi";
import { StatusBadge } from "../components/StatusBadge";
import { MAX_WALLET_NOTE_LEN, formatNanoUsd } from "../utils/walletFormat";

const RECHARGE_PRESETS = [5, 10, 25, 50, 100];
const ADMIN_DEDUCT_PRESETS = [-5, -10];

const SELECT_CONTROL_CLASS =
  "w-full h-9 px-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-canvas))] text-xs text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/25 disabled:opacity-50 transition-all cursor-pointer";

export interface WalletAdjustPreview {
  validNumber: boolean;
  currentNano: number;
  deltaNano: number;
  afterNano: number;
}

export interface WalletsAdjustModalProps {
  open: boolean;
  onClose: () => void;
  adjustSaving: boolean;
  adjustError: string | null;
  adjustTargetWallet: UserWallet | null;
  groups: BillingGroup[];
  adjustGroupCode: string;
  setAdjustGroupCode: (value: string) => void;
  creatingDefaultGroup: boolean;
  onQuickCreateDefaultGroup: () => void;
  adjustUserId: string;
  onSelectTargetUser: (userId: string) => void;
  members: PlatformMember[];
  memberByUserId: Map<string, PlatformMember>;
  selectedMemberPreview: PlatformMember | undefined;
  adjustCurrentCny: string | null;
  adjustAfterCny: string | null;
  adjustTxKind: "recharge" | "admin_adjust";
  setAdjustTxKind: (kind: "recharge" | "admin_adjust") => void;
  adjustUsdInput: string;
  setAdjustUsdInput: (value: string) => void;
  adjustStatus: "active" | "frozen";
  setAdjustStatus: (status: "active" | "frozen") => void;
  adjustPreview: WalletAdjustPreview;
  adjustNote: string;
  setAdjustNote: (note: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

/**
 * Wallet Adjust Modal (strictly preserves select order & single number input for CI locators).
 */
export function WalletsAdjustModal({
  open,
  onClose,
  adjustSaving,
  adjustError,
  adjustTargetWallet,
  groups,
  adjustGroupCode,
  setAdjustGroupCode,
  creatingDefaultGroup,
  onQuickCreateDefaultGroup,
  adjustUserId,
  onSelectTargetUser,
  members,
  memberByUserId,
  selectedMemberPreview,
  adjustCurrentCny,
  adjustAfterCny,
  adjustTxKind,
  setAdjustTxKind,
  adjustUsdInput,
  setAdjustUsdInput,
  adjustStatus,
  setAdjustStatus,
  adjustPreview,
  adjustNote,
  setAdjustNote,
  onSubmit,
}: WalletsAdjustModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      open={open}
      onClose={() => !adjustSaving && onClose()}
      title={t("admin.billing.wallet_adjust_title")}
      maxWidth="md"
    >
      <form onSubmit={onSubmit} className="space-y-3.5 text-xs">
        {adjustError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium"
          >
            {adjustError}
          </div>
        )}

        {!adjustTargetWallet && groups.length === 0 && !adjustGroupCode && (
          <div className="p-3 rounded-xl bg-[var(--action-primary)]/8 border border-[var(--action-primary)]/25 text-[var(--text-secondary)] space-y-2">
            <div className="flex items-start gap-2">
              <Sparkles className="w-4 h-4 text-[var(--action-primary)] shrink-0 mt-0.5" />
              <span className="leading-relaxed">
                {t("admin.billing.info_no_groups_auto_create")}
              </span>
            </div>
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                icon={<Plus className="w-3.5 h-3.5" />}
                loading={creatingDefaultGroup}
                disabled={adjustSaving}
                onClick={onQuickCreateDefaultGroup}
              >
                {t("admin.billing.quick_create_default_group")}
              </Button>
            </div>
          </div>
        )}

        {!adjustTargetWallet && groups.length > 0 && !groups.some((g) => g.is_default) && !adjustGroupCode && (
          <div className="p-3 rounded-xl bg-[var(--status-warning)]/10 border border-[var(--status-warning)]/30 text-[var(--status-warning)] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{t("admin.billing.warn_no_default_group")}</span>
          </div>
        )}

        {/* 目标用户下拉框 (select nth 0) */}
        <label className="space-y-1.5 block">
          <span className="font-semibold text-[var(--text-secondary)]">
            {t("admin.users.col_user")}
          </span>
          <select
            value={adjustUserId}
            disabled={adjustSaving}
            onChange={(e) => onSelectTargetUser(e.target.value)}
            className={SELECT_CONTROL_CLASS}
          >
            <option value="">{t("common.select")}</option>
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.display_name} ({m.email})
              </option>
            ))}
            {adjustTargetWallet &&
              !memberByUserId.has(adjustTargetWallet.user_id) && (
                <option value={adjustTargetWallet.user_id}>
                  {adjustTargetWallet.user_id}
                </option>
              )}
          </select>
        </label>

        {/* 当前用户钱包快照 */}
        {adjustUserId && (
          <div className="p-3.5 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)]/80 flex flex-wrap items-center justify-between gap-2.5 tabular-nums">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-full bg-[var(--action-primary)]/14 border border-[var(--action-primary)]/25 text-[var(--action-primary)] font-bold text-xs flex items-center justify-center shrink-0">
                {(selectedMemberPreview?.display_name || adjustUserId).slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-[var(--text-primary)] truncate">
                  {selectedMemberPreview?.display_name || adjustUserId}
                </div>
                <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                  {adjustTargetWallet ? (
                    <>
                      {t("admin.billing.preview_current_balance")}:{" "}
                      <strong className="text-[var(--text-primary)]">
                        {formatNanoUsd(adjustTargetWallet.balance_nano_usd)}
                      </strong>
                      {adjustCurrentCny ? ` (${adjustCurrentCny})` : ""}
                    </>
                  ) : (
                    selectedMemberPreview?.email || t("admin.billing.status_uninitialized")
                  )}
                </div>
              </div>
            </div>
            {adjustTargetWallet ? (
              <StatusBadge
                status={
                  adjustTargetWallet.status === "active" ? "active" : "open"
                }
                label={
                  adjustTargetWallet.status === "active"
                    ? t("admin.billing.status_active")
                    : t("admin.billing.status_frozen")
                }
              />
            ) : (
              <Badge variant="secondary" size="sm">
                {t("admin.billing.status_uninitialized")}
              </Badge>
            )}
          </div>
        )}

        {/* 流水类型 (select nth 1) & 唯一金额输入框 (number input nth 0) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1.5 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.billing.wallet_tx_kind")}
            </span>
            <select
              value={adjustTxKind}
              disabled={adjustSaving}
              onChange={(e) => {
                const nextKind = e.target.value as "recharge" | "admin_adjust";
                setAdjustTxKind(nextKind);
              }}
              className={SELECT_CONTROL_CLASS}
            >
              <option value="recharge">{t("admin.billing.tx_kind_recharge")}</option>
              <option value="admin_adjust">{t("admin.billing.tx_kind_admin_adjust")}</option>
            </select>
          </label>
          <label className="space-y-1.5 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.billing.wallet_delta_usd")}
            </span>
            <Input
              type="number"
              step="0.0001"
              value={adjustUsdInput}
              disabled={adjustSaving}
              onChange={(e) => setAdjustUsdInput(e.target.value)}
              placeholder="10.00"
              className="font-mono"
            />
          </label>
        </div>

        {/* 快捷金额预设 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--text-muted)] mr-0.5">
            {t("admin.billing.quick_amounts_label")}:
          </span>
          {RECHARGE_PRESETS.map((amt) => {
            const active = Number(adjustUsdInput) === amt;
            return (
              <button
                key={amt}
                type="button"
                disabled={adjustSaving}
                onClick={() => setAdjustUsdInput(String(amt))}
                className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] transition-all cursor-pointer ${
                  active
                    ? "border-[var(--action-primary)] bg-[var(--action-primary)]/14 text-[var(--action-primary)] font-semibold"
                    : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--action-primary)] hover:text-[var(--action-primary)]"
                }`}
              >
                +${amt}
              </button>
            );
          })}
          {adjustTxKind === "admin_adjust" && (
            <>
              {ADMIN_DEDUCT_PRESETS.map((amt) => {
                const active = Number(adjustUsdInput) === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    disabled={adjustSaving}
                    onClick={() => setAdjustUsdInput(String(amt))}
                    className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] transition-all cursor-pointer ${
                      active
                        ? "border-[var(--status-warning)] bg-[var(--status-warning)]/14 text-[var(--status-warning)] font-semibold"
                        : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--status-warning)] hover:text-[var(--status-warning)]"
                    }`}
                  >
                    -${Math.abs(amt)}
                  </button>
                );
              })}
              <button
                type="button"
                disabled={adjustSaving}
                onClick={() => setAdjustUsdInput("0")}
                className={`px-2.5 py-1 rounded-lg border text-[11px] transition-all cursor-pointer ${
                  adjustUsdInput.trim() === "0"
                    ? "border-[var(--action-primary)] bg-[var(--action-primary)]/14 text-[var(--action-primary)] font-semibold"
                    : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--action-primary)] hover:text-[var(--action-primary)]"
                }`}
              >
                {t("admin.billing.quick_zero_out")}
              </button>
            </>
          )}
        </div>

        {/* 分组 (select nth 2) & 状态 (select nth 3) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1.5 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.billing.group_code")}
            </span>
            <select
              value={adjustGroupCode}
              disabled={adjustSaving}
              onChange={(e) => setAdjustGroupCode(e.target.value)}
              className={SELECT_CONTROL_CLASS}
            >
              <option value="">
                {groups.length === 0
                  ? t("admin.billing.auto_default_group_option")
                  : t("admin.billing.group_option_default")}
              </option>
              {groups.map((g) => (
                <option key={g.id} value={g.code}>
                  {g.name} ({g.code} · {g.group_ratio}x)
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.users.col_status")}
            </span>
            <select
              value={adjustStatus}
              disabled={adjustSaving}
              onChange={(e) =>
                setAdjustStatus(e.target.value as "active" | "frozen")
              }
              className={SELECT_CONTROL_CLASS}
            >
              <option value="active">{t("admin.billing.status_active")}</option>
              <option value="frozen">{t("admin.billing.status_frozen")}</option>
            </select>
          </label>
        </div>

        {/* 实时余额变动预览 */}
        {adjustUserId && (
          <div
            className={`p-3.5 rounded-xl border grid grid-cols-3 divide-x divide-[var(--border-subtle)] tabular-nums ${
              adjustPreview.validNumber && adjustPreview.afterNano < 0
                ? "bg-[var(--status-danger)]/8 border-[var(--status-danger)]/40"
                : "bg-[var(--bg-paper)] border-[var(--border-decorative)]/80"
            }`}
          >
            <div className="pr-2.5">
              <span className="text-[10px] text-[var(--text-muted)] block mb-0.5">
                {t("admin.billing.preview_current_balance")}
              </span>
              <span className="font-mono font-semibold text-sm text-[var(--text-primary)]">
                {formatNanoUsd(adjustPreview.currentNano)}
              </span>
            </div>
            <div className="px-2.5">
              <span className="text-[10px] text-[var(--text-muted)] block mb-0.5">
                {t("admin.billing.preview_delta")}
              </span>
              <span
                className={`font-mono font-semibold text-sm ${
                  adjustPreview.deltaNano > 0
                    ? "text-[var(--status-success)]"
                    : adjustPreview.deltaNano < 0
                    ? "text-[var(--status-danger)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {adjustPreview.validNumber
                  ? formatNanoUsd(adjustPreview.deltaNano, { signed: true })
                  : "-"}
              </span>
            </div>
            <div className="pl-2.5">
              <span className="text-[10px] text-[var(--text-muted)] block mb-0.5">
                {t("admin.billing.preview_balance_after")}
              </span>
              <span
                className={`font-mono font-bold text-sm ${
                  adjustPreview.validNumber && adjustPreview.afterNano < 0
                    ? "text-[var(--status-danger)]"
                    : "text-[var(--action-primary)]"
                }`}
              >
                {adjustPreview.validNumber
                  ? formatNanoUsd(adjustPreview.afterNano)
                  : "-"}
              </span>
              {adjustAfterCny && (
                <span className="block text-[10px] font-mono text-[var(--text-muted)] mt-0.5">
                  {adjustAfterCny}
                </span>
              )}
            </div>
          </div>
        )}

        {/* 备注说明 (最后一个非 number input) */}
        <label className="space-y-1 block">
          <span className="font-semibold text-[var(--text-secondary)]">
            {t("admin.billing.wallet_note")}
          </span>
          <Input
            value={adjustNote}
            maxLength={MAX_WALLET_NOTE_LEN}
            disabled={adjustSaving}
            onChange={(e) => setAdjustNote(e.target.value)}
            placeholder={t("admin.billing.wallet_note_ph")}
          />
        </label>

        <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-decorative)]">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onClose}
            disabled={adjustSaving}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={adjustSaving}
            disabled={
              adjustPreview.validNumber && adjustPreview.afterNano < 0
            }
          >
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
