import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw, Wallet } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { ErrorPresenter } from "@inklore/ui";
import type { CreatorWalletSummary } from "../../../api/llm";
import { formatCnyFromMicros, formatUsdFromNano } from "../../../api/llm";
import type { AgentMotionPack, ModelCapabilitySpec } from "../types";
import type { WorkbenchPrefs } from "../store/useWorkbenchPrefs";
import { formatTokenCount, isValidModelTernarySpec, THINK_LABELS } from "../utils/modelSpecs";
import { AgentMotionIcon } from "./AgentMotionIcons";

export type WorkbenchSettingsTab = "layout" | "editor" | "agent" | "billing" | "appearance";

export interface WorkbenchSettingsModalProps {
  open: boolean;
  prefs: WorkbenchPrefs;
  initialTab?: WorkbenchSettingsTab;
  models?: ModelCapabilitySpec[];
  selectedModel?: ModelCapabilitySpec | null;
  selectionInvalid?: boolean;
  wallet?: CreatorWalletSummary | null;
  walletLoading?: boolean;
  walletError?: unknown;
  onRefreshWallet?: () => void;
  onUpdate: (patch: Partial<WorkbenchPrefs>) => void;
  onResetWidths: () => void;
  onClose: () => void;
}

const MOTION_PACKS: Array<{
  id: AgentMotionPack;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
}> = [
  {
    id: "ink_flow",
    nameZh: "墨韵流光（默认）",
    nameEn: "Ink Flow (Default)",
    descZh: "暖金双弧旋转、流光标题与扫频进度条",
    descEn: "Warm-gold dual arcs, shimmer titles, and sweep bar",
  },
  {
    id: "minimal_pulse",
    nameZh: "极简呼吸",
    nameEn: "Minimal Pulse",
    descZh: "克制单色呼吸光点，关闭文字流光",
    descEn: "Calm breathing dots with no text shimmer",
  },
  {
    id: "orbital_radar",
    nameZh: "星轨雷达",
    nameEn: "Orbital Radar",
    descZh: "双轨星环与雷达扫描扇面，强化多代理感知",
    descEn: "Counter-rotating rings and radar sweep",
  },
  {
    id: "reduced",
    nameZh: "静默无障碍",
    nameEn: "Reduced Motion",
    descZh: "静态线性图标，关闭所有连续动画",
    descEn: "Static icons with continuous motion disabled",
  },
];

function formatReceiptTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export const WorkbenchSettingsModal: React.FC<WorkbenchSettingsModalProps> = ({
  open,
  prefs,
  initialTab = "layout",
  models = [],
  selectedModel = null,
  selectionInvalid = false,
  wallet = null,
  walletLoading = false,
  walletError = null,
  onRefreshWallet,
  onUpdate,
  onResetWidths,
  onClose,
}) => {
  const { t } = useTranslation();
  const [tab, setTab] = useState<WorkbenchSettingsTab>(initialTab);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  if (!open) return null;
  const zh = prefs.lang === "zh";

  const tabs: Array<{ id: WorkbenchSettingsTab; label: string }> = [
    { id: "layout", label: zh ? "布局与分栏" : "Layout & Panes" },
    { id: "editor", label: zh ? "写作与排版" : "Writing & Typography" },
    { id: "agent", label: zh ? "模型与代理" : "Models & Agent" },
    { id: "billing", label: t("agentWorkbench.settingsBillingTab") },
    { id: "appearance", label: zh ? "外观与动效" : "Theme & Motion" },
  ];

  const resolveModelLabel = (modelId: string) =>
    models.find((m) => m.id === modelId)?.label ?? modelId.slice(0, 8);

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex h-[min(560px,90vh)] w-[min(740px,96vw)] flex-col overflow-hidden rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
          <span className="text-xs font-bold text-[var(--text-primary)]">
            {zh ? "工作台全局设置" : "Workspace Settings"}
          </span>
          <button
            type="button"
            className="rounded-md px-2 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            onClick={onClose}
          >
            {zh ? "关闭" : "Close"}
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[168px_1fr]">
          <div className="flex flex-col gap-1 border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`w-full rounded-lg px-2.5 py-2 text-left text-xs font-semibold ${
                  tab === item.id
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                }`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-4 overflow-y-auto p-5">
            {tab === "layout" ? (
              <>
                <div className="flex flex-col gap-2">
                  <div className="text-xs font-bold text-[var(--text-primary)]">
                    {zh ? "主工作区位置切换（智能助手与正文可互换）" : "Swap Center Column"}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      className={`rounded-xl border p-3 text-left ${
                        prefs.agentFirst
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)]"
                      }`}
                      onClick={() => onUpdate({ agentFirst: true })}
                    >
                      <div className="text-xs font-bold text-[var(--action-primary)]">
                        {zh ? "智能助手居中（协同优先）" : "Assistant-First"}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                        {zh ? "主/子代理与工具流占中心主视野" : "Agent stream takes center stage"}
                      </div>
                    </button>
                    <button
                      type="button"
                      className={`rounded-xl border p-3 text-left ${
                        !prefs.agentFirst
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)]"
                      }`}
                      onClick={() => onUpdate({ agentFirst: false })}
                    >
                      <div className="text-xs font-bold text-[var(--action-primary)]">
                        {zh ? "正文编辑居中（传统写作）" : "Manuscript-First"}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                        {zh ? "正文居中沉浸写作，助手在右侧" : "Distraction-free writing center"}
                      </div>
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5">
                  <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                    {zh
                      ? `当前已自动记忆：左栏 ${prefs.navWidth} px · 侧栏 ${prefs.sideWidth} px`
                      : `Persisted: Nav ${prefs.navWidth} px · Side ${prefs.sideWidth} px`}
                  </span>
                  <button
                    type="button"
                    className="rounded-lg bg-[var(--action-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--action-on-primary)]"
                    onClick={onResetWidths}
                  >
                    {zh ? "恢复默认宽度" : "Reset Widths"}
                  </button>
                </div>
              </>
            ) : null}

            {tab === "editor" ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5">
                  <span className="text-xs font-bold text-[var(--text-primary)]">
                    {zh ? "段落首行缩进两字符" : "First-line indent (2em)"}
                  </span>
                  <button
                    type="button"
                    className="rounded-md border border-[var(--border-decorative)] px-2.5 py-1 text-xs font-semibold"
                    onClick={() => onUpdate({ editorIndent: !prefs.editorIndent })}
                  >
                    {prefs.editorIndent
                      ? zh
                        ? "已开启"
                        : "Enabled"
                      : zh
                        ? "已关闭"
                        : "Disabled"}
                  </button>
                </div>
              </div>
            ) : null}

            {tab === "agent" ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5">
                  <div>
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "智能体上下文自动折叠" : "Auto-compact context"}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {zh
                        ? "接近上限 80% 时自动压缩早期中间结果"
                        : "Compress older outputs at 80% budget"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="rounded-md border border-[var(--border-decorative)] px-2.5 py-1 text-xs font-semibold"
                    onClick={() => onUpdate({ autoCompact: !prefs.autoCompact })}
                  >
                    {prefs.autoCompact
                      ? zh
                        ? "已开启"
                        : "Enabled"
                      : zh
                        ? "已关闭"
                        : "Disabled"}
                  </button>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      {t("agentWorkbench.modelSpecsTitle")}
                    </span>
                    {selectedModel ? (
                      <span className="rounded bg-[var(--action-primary)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--action-primary)]">
                        {selectedModel.label}
                      </span>
                    ) : null}
                  </div>
                  {selectedModel ? (
                    <div className="space-y-2 text-[11px]">
                      <div className="grid grid-cols-3 gap-2">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
                          <div className="text-[var(--text-muted)]">
                            {t("agentWorkbench.maxInputTokens")}
                          </div>
                          <div className="mt-0.5 font-mono font-bold tabular-nums text-[var(--text-primary)]">
                            {selectedModel.maxInputTokens.toLocaleString()} (
                            {formatTokenCount(selectedModel.maxInputTokens)})
                          </div>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
                          <div className="text-[var(--text-muted)]">
                            {t("agentWorkbench.maxOutputTokens")}
                          </div>
                          <div className="mt-0.5 font-mono font-bold tabular-nums text-[var(--text-primary)]">
                            {selectedModel.maxOutputTokens.toLocaleString()} (
                            {formatTokenCount(selectedModel.maxOutputTokens)})
                          </div>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
                          <div className="text-[var(--text-muted)]">
                            {t("agentWorkbench.contextWindow")}
                          </div>
                          <div className="mt-0.5 font-mono font-bold tabular-nums text-[var(--text-primary)]">
                            {selectedModel.contextWindow.toLocaleString()} (
                            {formatTokenCount(selectedModel.contextWindow)})
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[var(--text-secondary)]">
                        <span>
                          {t("agentWorkbench.visionCapability")}:{" "}
                          <strong className="text-[var(--text-primary)]">
                            {selectedModel.supportsVision
                              ? t("agentWorkbench.visionSupported")
                              : t("agentWorkbench.visionUnsupported")}
                          </strong>
                        </span>
                        <span>
                          {t("agentWorkbench.thinkingEffortsLabel")}:{" "}
                          <strong className="text-[var(--text-primary)]">
                            {selectedModel.supportedThinkingEfforts
                              .map((effort) => THINK_LABELS[effort] ?? effort)
                              .join(" / ")}
                          </strong>
                        </span>
                      </div>
                      {!isValidModelTernarySpec(selectedModel) ? (
                        <div className="rounded-md bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[var(--status-warning)]">
                          {t("agentWorkbench.tokenSpecsInvalid")}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {models.length === 0
                        ? t("agentWorkbench.noModelsBlocked")
                        : selectionInvalid
                          ? t("agentWorkbench.modelSelectionInvalid")
                          : t("agentWorkbench.selectModelPrompt")}
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {tab === "billing" ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
                    <Wallet size={14} className="text-[var(--action-primary)]" aria-hidden="true" />
                    <span>{t("agentWorkbench.walletBalance")}</span>
                  </div>
                  {onRefreshWallet ? (
                    <button
                      type="button"
                      disabled={walletLoading}
                      onClick={onRefreshWallet}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-decorative)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                    >
                      <RefreshCw
                        size={11}
                        className={walletLoading ? "animate-spin" : ""}
                        aria-hidden="true"
                      />
                      <span>{t("common.refresh")}</span>
                    </button>
                  ) : null}
                </div>

                {walletLoading && !wallet ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 text-xs text-[var(--text-muted)]">
                    {t("agentWorkbench.walletLoading")}
                  </div>
                ) : walletError != null && !wallet ? (
                  <ErrorPresenter
                    error={walletError}
                    variant="inline"
                    onRetry={onRefreshWallet}
                  />
                ) : wallet ? (
                  <>
                    {walletError != null ? (
                      <ErrorPresenter
                        error={walletError}
                        variant="inline"
                        onRetry={onRefreshWallet}
                      />
                    ) : null}
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.walletBalance")}
                        </div>
                        <div className="mt-1 font-mono text-base font-bold tabular-nums text-[var(--text-primary)]">
                          {formatUsdFromNano(wallet.wallet.balance_nano_usd)}
                        </div>
                        <div
                          className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            wallet.wallet.status === "frozen"
                              ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                              : "bg-[var(--status-success-bg)] text-[var(--status-success)]"
                          }`}
                        >
                          {wallet.wallet.status === "frozen"
                            ? t("agentWorkbench.walletFrozen")
                            : t("agentWorkbench.walletActive")}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.billingGroup")}
                        </div>
                        <div className="mt-1 truncate text-xs font-bold text-[var(--text-primary)]">
                          {wallet.group_name || wallet.wallet.group_code}
                        </div>
                        <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                          {wallet.wallet.group_code} ·{" "}
                          {t("agentWorkbench.groupRatio", wallet.group_ratio)}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.totalRecharged")}
                        </div>
                        <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          {formatUsdFromNano(wallet.wallet.total_recharged_nano_usd)}
                        </div>
                        <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                          {t("agentWorkbench.preConsumeMultiplier")}:{" "}
                          {wallet.pre_consume_multiplier}x
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.totalConsumed")}
                        </div>
                        <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          {formatUsdFromNano(wallet.wallet.total_consumed_nano_usd)}
                        </div>
                        <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                          {t("agentWorkbench.exchangeRate")}: {wallet.usd_to_cny_rate}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                      <div className="mb-2 text-xs font-bold text-[var(--text-primary)]">
                        {t("agentWorkbench.recentReceipts")}
                      </div>
                      {wallet.recent_receipts.length === 0 ? (
                        <div className="py-3 text-center text-[11px] text-[var(--text-muted)]">
                          {t("agentWorkbench.noReceipts")}
                        </div>
                      ) : (
                        <div className="flex max-h-[210px] flex-col gap-1.5 overflow-y-auto">
                          {wallet.recent_receipts.map((receipt) => (
                            <div
                              key={receipt.usage_id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px]"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                  <span className="truncate">
                                    {resolveModelLabel(receipt.model_id)}
                                  </span>
                                  {receipt.matched_tier ? (
                                    <span className="rounded bg-[var(--accent-gold-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-gold-text)]">
                                      {receipt.matched_tier}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                  {t(
                                    "agentWorkbench.receiptTokens",
                                    receipt.input_tokens.toLocaleString(),
                                    receipt.output_tokens.toLocaleString(),
                                    receipt.cached_input_tokens.toLocaleString()
                                  )}{" "}
                                  · {formatReceiptTime(receipt.created_at)}
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums">
                                <div className="font-bold text-[var(--text-primary)]">
                                  {formatUsdFromNano(receipt.cost_nano_usd)}
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)]">
                                  {formatCnyFromMicros(receipt.cost_micros)}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 text-xs text-[var(--text-muted)]">
                    {t("agentWorkbench.walletLoadFailed")}
                  </div>
                )}
              </div>
            ) : null}

            {tab === "appearance" ? (
              <div className="flex flex-col gap-2.5">
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  {zh ? "智能体运行动效方案（实时切换）" : "Agent Motion Style"}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {MOTION_PACKS.map((pk) => (
                    <button
                      key={pk.id}
                      type="button"
                      className={`flex flex-col gap-1.5 rounded-xl border p-3 text-left ${
                        prefs.animPack === pk.id
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)]"
                      }`}
                      onClick={() => onUpdate({ animPack: pk.id })}
                    >
                      <div className="flex items-center gap-2">
                        <AgentMotionIcon kind="think" pack={pk.id} />
                        <AgentMotionIcon kind="run" pack={pk.id} />
                        <AgentMotionIcon kind="spawn" pack={pk.id} />
                        <span className="text-xs font-bold text-[var(--action-primary)]">
                          {zh ? pk.nameZh : pk.nameEn}
                        </span>
                      </div>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {zh ? pk.descZh : pk.descEn}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
};
