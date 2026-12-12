import React from "react";
import { ChevronRight, CreditCard, LogOut, Mail, Shield, Upload } from "lucide-react";
import { AuthenticatedImage, ErrorPresenter } from "@inklore/ui";
import { formatUsdFromNano, type CreatorWalletSummary } from "../../../api/llm";
import { formatBillingGroupName, formatWalletStatus } from "./workbenchSettingsHelpers";

export interface WorkbenchAccountTabProps {
  zh: boolean;
  accountName: string;
  setAccountName: (value: string) => void;
  accountAvatar: string;
  setAccountAvatar: (value: string) => void;
  accountAvatarBroken: boolean;
  setAccountAvatarBroken: (broken: boolean) => void;
  accountDirty: boolean;
  setAccountDirty: (dirty: boolean) => void;
  accountSaving: boolean;
  accountUploading: boolean;
  accountUploadPct: number;
  accountError: unknown;
  avatarInputRef: React.RefObject<HTMLInputElement | null>;
  profile: { display_name?: string | null; email?: string | null } | null | undefined;
  principal: {
    display_name?: string | null;
    global_roles?: string[];
    roles?: string[];
  } | null | undefined;
  effectiveWallet: CreatorWalletSummary | null | undefined;
  effectiveWalletLoading: boolean;
  loggingOut: boolean;
  onSaveAccount: (e: React.FormEvent) => Promise<void>;
  onAvatarUpload: (file: File) => Promise<void>;
  onOpenBillingTab: () => void;
  onLogout: () => void;
}

export function WorkbenchAccountTab({
  zh,
  accountName,
  setAccountName,
  accountAvatar,
  setAccountAvatar,
  accountAvatarBroken,
  setAccountAvatarBroken,
  accountDirty,
  setAccountDirty,
  accountSaving,
  accountUploading,
  accountUploadPct,
  accountError,
  avatarInputRef,
  profile,
  principal,
  effectiveWallet,
  effectiveWalletLoading,
  loggingOut,
  onSaveAccount,
  onAvatarUpload,
  onOpenBillingTab,
  onLogout,
}: WorkbenchAccountTabProps) {
  const displayLabel = accountName.trim() || profile?.display_name || principal?.display_name || (zh ? "作者" : "Author");
  const initialChar = Array.from(displayLabel)[0] || "A";
  const isOperator =
    Boolean(principal?.global_roles?.includes("super_admin")) ||
    Boolean(principal?.roles?.includes("operator"));
  const billingGroup = effectiveWallet
    ? formatBillingGroupName(
        effectiveWallet.group_name,
        effectiveWallet.wallet.group_code,
        zh
      )
    : zh
      ? "默认套餐"
      : "Standard Plan";
  const billingRatio = effectiveWallet?.group_ratio ?? 1;

  return (
    <div className="flex flex-col gap-4">
      {/* Profile Card */}
      <form
        onSubmit={(e) => void onSaveAccount(e)}
        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] flex items-center justify-center text-lg font-bold text-[var(--action-primary)]">
              {accountAvatar && !accountAvatarBroken ? (
                <AuthenticatedImage
                  src={accountAvatar}
                  alt={displayLabel}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                  onError={() => setAccountAvatarBroken(true)}
                />
              ) : (
                <span>{initialChar}</span>
              )}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-bold text-[var(--text-primary)]">
                  {displayLabel}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--action-primary)]/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                  <Shield size={10} aria-hidden="true" />
                  <span>{isOperator ? (zh ? "管理员 · 创作者" : "Operator · Author") : zh ? "创作者" : "Author"}</span>
                </span>
              </div>
              {profile?.email ? (
                <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                  <Mail size={11} aria-hidden="true" />
                  <span className="truncate">{profile.email}</span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onAvatarUpload(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={accountUploading || accountSaving}
              onClick={() => avatarInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--action-primary)] hover:text-[var(--action-primary)] disabled:opacity-50 cursor-pointer"
            >
              <Upload size={12} aria-hidden="true" />
              <span>
                {accountUploading
                  ? `${accountUploadPct}%`
                  : zh
                    ? "更换头像"
                    : "Upload Avatar"}
              </span>
            </button>
            {accountAvatar.trim() ? (
              <button
                type="button"
                disabled={accountUploading || accountSaving}
                onClick={() => {
                  setAccountAvatar("");
                  setAccountAvatarBroken(false);
                  setAccountDirty(true);
                }}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
              >
                {zh ? "使用默认头像" : "Use initial avatar"}
              </button>
            ) : null}
          </div>
        </div>

        {accountError != null ? (
          <ErrorPresenter error={accountError} variant="inline" />
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              {zh ? "笔名 / 展示昵称" : "Pen Name"}
            </span>
            <input
              type="text"
              value={accountName}
              maxLength={60}
              onChange={(e) => {
                setAccountName(e.target.value);
                setAccountDirty(true);
              }}
              className="h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              {zh ? "头像地址" : "Avatar URL"}
            </span>
            <input
              type="text"
              value={accountAvatar}
              maxLength={500}
              placeholder="/v1/platform/files/..."
              onChange={(e) => {
                setAccountAvatar(e.target.value);
                setAccountAvatarBroken(false);
                setAccountDirty(true);
              }}
              className="h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-3 font-mono text-[11px] text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="submit"
            disabled={!accountDirty || accountSaving || accountUploading}
            className="rounded-lg bg-[var(--action-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-on-primary)] transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            {accountSaving ? (zh ? "保存中…" : "Saving...") : zh ? "保存个人资料" : "Save Profile"}
          </button>
        </div>
      </form>

      {/* Plan & Quota Overview Card */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
            <CreditCard size={14} className="text-[var(--action-primary)]" aria-hidden="true" />
            <span>{zh ? "当前计费套餐与额度" : "Active Plan & Quota"}</span>
          </div>
          <button
            type="button"
            onClick={onOpenBillingTab}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--action-primary)] transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <span>{zh ? "账单与用量分析" : "Billing & Analytics"}</span>
            <ChevronRight size={12} aria-hidden="true" />
          </button>
        </div>

        {effectiveWallet ? (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {zh ? "所属套餐分组" : "Billing Plan"}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                <span>{billingGroup}</span>
                <span className="rounded-full bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-muted)]">
                  {billingRatio}×
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {zh ? "当前可用余额" : "Available Balance"}
              </div>
              <div className="mt-1 font-mono text-sm font-bold tabular-nums text-[var(--action-primary)]">
                {formatUsdFromNano(effectiveWallet.wallet.balance_nano_usd)}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {zh ? "累计已消耗 / 状态" : "Spent / Status"}
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                <span>{formatUsdFromNano(effectiveWallet.wallet.total_consumed_nano_usd)}</span>
                <span className="rounded-full bg-[var(--status-success-bg)] px-1.5 py-0.5 text-[10px] text-[var(--status-success)]">
                  {formatWalletStatus(effectiveWallet.wallet.status, zh)}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-[var(--text-muted)]">
            {effectiveWalletLoading
              ? zh
                ? "正在加载账户额度…"
                : "Loading account balance..."
              : zh
                ? "暂未获取到钱包快照"
                : "Wallet summary unavailable"}
          </div>
        )}
      </div>

      {/* Quick Session Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3">
        <div className="text-xs font-semibold text-[var(--text-secondary)]">
          {zh ? "切换账号或退出当前登录会话" : "Session & Sign Out"}
        </div>
        <button
          type="button"
          disabled={loggingOut}
          onClick={onLogout}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--status-danger)] transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          <LogOut size={12} aria-hidden="true" />
          <span>{loggingOut ? (zh ? "退出中…" : "Signing out...") : zh ? "退出登录" : "Sign Out"}</span>
        </button>
      </div>
    </div>
  );
}
