import React from "react";
import { Button, Input, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { BillingGroup } from "../api/adminApi";

export interface WalletsBillingGroupModalProps {
  open: boolean;
  onClose: () => void;
  editingGroup: BillingGroup | null;
  groupCode: string;
  setGroupCode: (value: string) => void;
  groupName: string;
  setGroupName: (value: string) => void;
  groupRatio: string;
  setGroupRatio: (value: string) => void;
  groupPreConsume: string;
  setGroupPreConsume: (value: string) => void;
  groupIsDefault: boolean;
  setGroupIsDefault: (value: boolean) => void;
  groupSaving: boolean;
  groupError: string | null;
  groupCodeLocked: boolean;
  groupFormulaValid: boolean;
  parsedGroupRatioPreview: number;
  parsedPreConsumePreview: number;
  onSubmit: (e: React.FormEvent) => void;
}

export function WalletsBillingGroupModal({
  open,
  onClose,
  editingGroup,
  groupCode,
  setGroupCode,
  groupName,
  setGroupName,
  groupRatio,
  setGroupRatio,
  groupPreConsume,
  setGroupPreConsume,
  groupIsDefault,
  setGroupIsDefault,
  groupSaving,
  groupError,
  groupCodeLocked,
  groupFormulaValid,
  parsedGroupRatioPreview,
  parsedPreConsumePreview,
  onSubmit,
}: WalletsBillingGroupModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      open={open}
      onClose={() => !groupSaving && onClose()}
      title={
        editingGroup
          ? t("admin.billing.edit_group_title")
          : t("admin.billing.create_group_title")
      }
      maxWidth="md"
    >
      <form onSubmit={onSubmit} className="space-y-3.5 text-xs">
        {groupError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium"
          >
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
            placeholder={t("admin.billing.group_code_ph")}
            disabled={groupCodeLocked || groupSaving}
            className="font-mono"
          />
          {groupCodeLocked && (
            <span className="text-[11px] text-[var(--text-muted)] block pt-0.5">
              {t("admin.billing.group_code_locked_hint")}
            </span>
          )}
        </label>
        <label className="space-y-1 block">
          <span className="font-semibold text-[var(--text-secondary)]">
            {t("admin.billing.group_name")}
          </span>
          <Input
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder={t("admin.billing.group_name_ph")}
            disabled={groupSaving}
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
              max="1000"
              value={groupRatio}
              onChange={(e) => setGroupRatio(e.target.value)}
              disabled={groupSaving}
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
              max="100"
              value={groupPreConsume}
              onChange={(e) => setGroupPreConsume(e.target.value)}
              disabled={groupSaving}
              className="font-mono"
            />
          </label>
        </div>
        {groupFormulaValid && (
          <div className="p-2.5 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] space-y-0.5">
            <div className="font-mono">
              {t(
                "admin.billing.group_ratio_formula",
                `$${parsedGroupRatioPreview.toFixed(2)}`,
                `$${(parsedGroupRatioPreview * parsedPreConsumePreview).toFixed(2)}`
              )}
            </div>
            <div className="text-[var(--text-muted)]">
              {t("admin.billing.pre_consume_hint")}
            </div>
          </div>
        )}
        <label className="flex items-center gap-2 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={groupIsDefault}
            onChange={(e) => setGroupIsDefault(e.target.checked)}
            disabled={groupSaving}
            className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
          />
          <span>{t("admin.billing.group_default")}</span>
        </label>
        <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-decorative)]">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onClose}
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
  );
}
