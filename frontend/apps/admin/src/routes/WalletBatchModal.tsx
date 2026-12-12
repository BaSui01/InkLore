/**
 * @inklore/admin-console - 批量配额充值 / 分组分配弹窗 (WalletBatchModal)
 * 严格逐个携带成员当前 expected_revision（未开通时不传）并发起幂等调账，如实汇报部分失败原因
 */

import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Badge, Button, Input, Modal } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  BillingGroup,
  PlatformMember,
  UserWallet,
  adjustWallet,
} from "../api/adminApi";
import {
  MAX_WALLET_NOTE_LEN,
  formatNanoUsd,
  usdInputToNanoUsd,
} from "../utils/walletFormat";

export interface BatchTargetItem {
  userId: string;
  member?: PlatformMember;
  wallet?: UserWallet;
}

export interface WalletBatchModalProps {
  open: boolean;
  mode: "topup" | "group";
  targets: BatchTargetItem[];
  groups: BillingGroup[];
  onClose: () => void;
  onSuccess: (msg: string) => void;
  onCompleted: () => Promise<void> | void;
}

interface BatchFailureDetail {
  userId: string;
  name: string;
  reason: string;
}

const BATCH_PRESET_AMOUNTS = [5, 10, 25, 50, 100];

export function WalletBatchModal({
  open,
  mode,
  targets,
  groups,
  onClose,
  onSuccess,
  onCompleted,
}: WalletBatchModalProps) {
  const { t } = useTranslation();

  const [usdInput, setUsdInput] = useState("10");
  const [groupCode, setGroupCode] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<BatchFailureDetail[]>([]);
  const [succeededCount, setSucceededCount] = useState<number | null>(null);

  useEffect(() => {
    if (open) {
      const defaultGroup =
        groups.find((g) => g.is_default)?.code || groups[0]?.code || "";
      setUsdInput("10");
      setGroupCode(mode === "group" ? defaultGroup : "");
      setNote("");
      setError(null);
      setFailures([]);
      setSucceededCount(null);
      setProgress({ done: 0, total: targets.length });
    }
  }, [open, mode, groups, targets.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (targets.length === 0) return;

    let deltaNanoUsd = 0;
    if (mode === "topup") {
      const parsed = usdInputToNanoUsd(usdInput);
      if (parsed === null || parsed <= 0) {
        setError(t("admin.billing.err_recharge_positive"));
        return;
      }
      deltaNanoUsd = parsed;
    } else if (!groupCode) {
      setError(t("admin.billing.warn_no_default_group"));
      return;
    }

    if (note.trim().length > MAX_WALLET_NOTE_LEN) {
      setError(t("admin.billing.err_note_too_long"));
      return;
    }

    const hasUninitialized = targets.some((item) => !item.wallet);
    const hasDefaultGroup = groups.some((g) => g.is_default);
    if (hasUninitialized && !groupCode && !hasDefaultGroup) {
      setError(t("admin.billing.warn_no_default_group"));
      return;
    }

    setSubmitting(true);
    setError(null);
    setFailures([]);
    setSucceededCount(null);
    setProgress({ done: 0, total: targets.length });

    let okCount = 0;
    const failedList: BatchFailureDetail[] = [];

    for (let i = 0; i < targets.length; i += 1) {
      const item = targets[i];
      const name = item.member?.display_name || item.userId;
      try {
        await adjustWallet(item.userId, {
          delta_nano_usd: deltaNanoUsd,
          tx_kind: mode === "topup" ? "recharge" : "admin_adjust",
          ...(groupCode ? { group_code: groupCode } : {}),
          note: note.trim(),
          ...(item.wallet ? { expected_revision: item.wallet.revision } : {}),
        });
        okCount += 1;
      } catch (err: unknown) {
        failedList.push({
          userId: item.userId,
          name,
          reason: safeErrorText(err, t),
        });
      }
      setProgress({ done: i + 1, total: targets.length });
    }

    setSubmitting(false);
    setSucceededCount(okCount);
    setFailures(failedList);

    if (okCount > 0) {
      await onCompleted();
    }

    if (failedList.length === 0) {
      const msg = t("admin.billing.batch_all_success", okCount);
      onSuccess(msg);
      onClose();
    } else {
      setError(t("admin.billing.batch_partial_summary", okCount, failedList.length));
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={
        mode === "topup"
          ? t("admin.billing.batch_topup_title", targets.length)
          : t("admin.billing.batch_group_title", targets.length)
      }
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] space-y-1.5"
          >
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
            {failures.length > 0 && (
              <ul className="pl-6 list-disc space-y-0.5 text-[11px] font-mono">
                {failures.map((f) => (
                  <li key={f.userId}>
                    {f.name}: {f.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {succeededCount !== null && failures.length === 0 && (
          <div className="p-3 rounded-xl bg-[var(--status-success)]/10 border border-[var(--status-success)]/30 text-[var(--status-success)] flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{t("admin.billing.batch_all_success", succeededCount)}</span>
          </div>
        )}

        {/* 目标成员预览列表 */}
        <div className="p-3 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-subtle)] max-h-32 overflow-y-auto space-y-1.5">
          {targets.map((item) => (
            <div
              key={item.userId}
              className="flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="truncate font-medium text-[var(--text-primary)]">
                {item.member?.display_name || item.userId}
                {item.member?.email && (
                  <span className="text-[var(--text-muted)] font-mono ml-1.5">
                    ({item.member.email})
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-[var(--text-secondary)]">
                {item.wallet ? (
                  formatNanoUsd(item.wallet.balance_nano_usd)
                ) : (
                  <Badge variant="secondary" size="sm">
                    {t("admin.billing.status_uninitialized")}
                  </Badge>
                )}
              </span>
            </div>
          ))}
        </div>

        {mode === "topup" && (
          <div className="space-y-2">
            <label className="space-y-1 block">
              <span className="font-semibold text-[var(--text-secondary)]">
                {t("admin.billing.wallet_delta_usd")}
              </span>
              <Input
                type="number"
                step="0.0001"
                min="0.0001"
                value={usdInput}
                onChange={(e) => setUsdInput(e.target.value)}
                placeholder="10.00"
                className="font-mono"
                disabled={submitting}
              />
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[var(--text-muted)] mr-1">
                {t("admin.billing.quick_amounts_label")}:
              </span>
              {BATCH_PRESET_AMOUNTS.map((amt) => {
                const active = Number(usdInput) === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    disabled={submitting}
                    onClick={() => setUsdInput(String(amt))}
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
            </div>
          </div>
        )}

        <label className="space-y-1.5 block">
          <span className="font-semibold text-[var(--text-secondary)]">
            {t("admin.billing.group_code")}
          </span>
          <select
            value={groupCode}
            onChange={(e) => setGroupCode(e.target.value)}
            disabled={submitting}
            className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/25 transition-all cursor-pointer"
          >
            {mode === "topup" && (
              <option value="">{t("admin.billing.group_option_keep_default")}</option>
            )}
            {groups.map((g) => (
              <option key={g.id} value={g.code}>
                {g.name} ({g.code} · {g.group_ratio}x)
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 block">
          <span className="font-semibold text-[var(--text-secondary)]">
            {t("admin.billing.wallet_note")}
          </span>
          <Input
            value={note}
            maxLength={MAX_WALLET_NOTE_LEN}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("admin.billing.wallet_note_ph")}
            disabled={submitting}
          />
        </label>

        {submitting && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-[11px] font-mono text-[var(--text-secondary)]">
              <span>{t("admin.billing.batch_progress", progress.done, progress.total)}</span>
              <span>
                {progress.total > 0
                  ? `${Math.round((progress.done / progress.total) * 100)}%`
                  : "0%"}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                className="h-full bg-[var(--action-primary)] transition-all duration-200 rounded-full"
                style={{
                  width: `${progress.total > 0 ? (progress.done / progress.total) * 100 : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-decorative)]">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
          >
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="sm" variant="primary" loading={submitting}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
