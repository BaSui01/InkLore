import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  FileText,
  LayoutPanelLeft,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { ErrorPresenter, ModelBrandIcon } from "@inklore/ui";
import type {
  AgentApprovalMode,
  CatalogDefinition,
  CatalogWorkflow,
  CreatorWorkspacePreferences,
} from "@inklore/contracts";
import {
  formatCnyFromMicros,
  formatUsdFromNano,
  getCreatorWalletSummary,
  type CreatorWalletSummary,
} from "../../../api/llm";
import type { AgentMotionPack, ModelCapabilitySpec } from "../types";
import type { PreferenceScopeMode } from "../store/useAgentModelPreferences";
import {
  resolveEffectiveAgentModel,
  type AgentModelOverridePref,
  type WorkbenchPrefs,
} from "../store/useWorkbenchPrefs";
import {
  formatTokenCount,
  getThinkingEffortLabel,
  isValidModelTernarySpec,
} from "../utils/modelSpecs";
import { renderAgentRoleIcon } from "../utils/agentMeta";
import { AgentMotionIcon } from "./AgentMotionIcons";
import { AgentPreferenceCard } from "./AgentPreferenceCard";

export type WorkbenchSettingsTab = "layout" | "editor" | "agent" | "billing" | "appearance";

export interface WorkbenchSettingsModalProps {
  open: boolean;
  prefs: WorkbenchPrefs;
  initialTab?: WorkbenchSettingsTab;
  novelId?: string | null;
  prefScope?: PreferenceScopeMode;
  onChangePrefScope?: (next: PreferenceScopeMode) => void;
  models?: ModelCapabilitySpec[];
  decisionModels?: ModelCapabilitySpec[];
  selectedModel?: ModelCapabilitySpec | null;
  selectionInvalid?: boolean;
  definitions?: CatalogDefinition[];
  workflows?: CatalogWorkflow[];
  workspacePrefs?: CreatorWorkspacePreferences;
  agentPrefsLoading?: boolean;
  agentPrefsSaving?: boolean;
  agentPrefsSaved?: boolean;
  agentPrefsError?: unknown;
  onSaveAgentPrefs?: (nextMap: Record<string, AgentModelOverridePref>) => Promise<unknown> | void;
  onSavePreferencesBundle?: (
    nextMap: Record<string, AgentModelOverridePref>,
    nextWorkspace?: CreatorWorkspacePreferences
  ) => Promise<unknown> | void;
  onResetPlatformDefaults?: () => Promise<unknown> | void;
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

function formatBillingTier(tier: string, zh: boolean): string {
  const normalized = tier.trim().toLowerCase();
  if (!normalized) return "";
  switch (normalized) {
    case "standard":
      return zh ? "标准" : "Standard";
    case "fast":
      return zh ? "极速" : "Fast";
    case "ultrafast":
      return zh ? "超速" : "Ultrafast";
    case "batch":
      return zh ? "批处理" : "Batch";
    case "economy":
    case "eco":
      return zh ? "经济" : "Economy";
    case "priority":
      return zh ? "优先" : "Priority";
    default:
      return tier;
  }
}

function formatWalletStatus(status: string, zh: boolean): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === "frozen") return zh ? "已冻结" : "Frozen";
  if (normalized === "disabled") return zh ? "已停用" : "Disabled";
  return zh ? "正常" : "Active";
}

function formatBillingGroupName(groupName: string, groupCode: string, zh: boolean): string {
  const trimmedName = groupName.trim();
  const trimmedCode = groupCode.trim().toLowerCase();
  if (trimmedName && trimmedName.toLowerCase() !== "default") return trimmedName;
  if (!trimmedCode || trimmedCode === "default") {
    return zh ? "默认分组" : "Default Group";
  }
  return groupCode;
}

function formatBillingGroupMeta(groupCode: string, groupName: string, ratio: number, zh: boolean): string {
  const code = groupCode.trim();
  const ratioLabel = zh ? `倍率 ${ratio}x` : `${ratio}x Multiplier`;
  if (!code || code.toLowerCase() === "default" || code === groupName.trim()) {
    return ratioLabel;
  }
  return `${code} · ${ratioLabel}`;
}

export const WorkbenchSettingsModal: React.FC<WorkbenchSettingsModalProps> = ({
  open,
  prefs,
  initialTab = "layout",
  novelId = null,
  prefScope = "global",
  onChangePrefScope,
  models = [],
  decisionModels = [],
  selectedModel = null,
  selectionInvalid = false,
  definitions = [],
  workflows = [],
  workspacePrefs,
  agentPrefsLoading = false,
  agentPrefsSaving = false,
  agentPrefsSaved = false,
  agentPrefsError = null,
  onSaveAgentPrefs,
  onSavePreferencesBundle,
  onResetPlatformDefaults,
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
  const [draftAgentPrefs, setDraftAgentPrefs] = useState<Record<string, AgentModelOverridePref>>(
    () => prefs.agentModelPrefs ?? {}
  );
  const [draftWsPrefs, setDraftWsPrefs] = useState<CreatorWorkspacePreferences>(
    () => workspacePrefs ?? {}
  );
  const [agentDirty, setAgentDirty] = useState(false);
  const [receiptsPage, setReceiptsPage] = useState(1);
  const [receiptsPageSize, setReceiptsPageSize] = useState(10);
  const [pagedWallet, setPagedWallet] = useState<CreatorWalletSummary | null>(null);
  const [pagedLoading, setPagedLoading] = useState(false);
  const [pagedError, setPagedError] = useState<unknown>(null);
  const [billingRefreshSeq, setBillingRefreshSeq] = useState(0);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDraftAgentPrefs(prefs.agentModelPrefs ?? {});
      setDraftWsPrefs(workspacePrefs ?? {});
      setAgentDirty(false);
      setReceiptsPage(1);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== "billing") return;
    const controller = new AbortController();
    setPagedLoading(true);
    setPagedError(null);
    getCreatorWalletSummary({
      signal: controller.signal,
      page: receiptsPage,
      pageSize: receiptsPageSize,
    })
      .then((summary) => {
        if (!controller.signal.aborted) {
          setPagedWallet(summary);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setPagedError(err);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setPagedLoading(false);
        }
      });
    return () => controller.abort();
  }, [open, tab, receiptsPage, receiptsPageSize, billingRefreshSeq]);

  useEffect(() => {
    if (open && !agentDirty) {
      setDraftAgentPrefs(prefs.agentModelPrefs ?? {});
      setDraftWsPrefs(workspacePrefs ?? {});
    }
  }, [open, agentDirty, prefs.agentModelPrefs, workspacePrefs]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  const zh = prefs.lang === "zh";

  const updateDraftAgentPref = (defId: string, patch: Partial<AgentModelOverridePref>) => {
    setAgentDirty(true);
    setDraftAgentPrefs((prev) => {
      const current = prev[defId] ?? { modelId: "", thinkingEffort: "", serviceTier: "" };
      const merged: AgentModelOverridePref = { ...current, ...patch };
      if (!merged.modelId && !merged.thinkingEffort && !merged.serviceTier) {
        const next = { ...prev };
        delete next[defId];
        return next;
      }
      return { ...prev, [defId]: merged };
    });
  };

  const resetOneAgentPref = (defId: string) => {
    setAgentDirty(true);
    setDraftAgentPrefs((prev) => {
      const next = { ...prev };
      delete next[defId];
      return next;
    });
  };

  const updateDraftWsPrefs = (patch: Partial<CreatorWorkspacePreferences>) => {
    setAgentDirty(true);
    setDraftWsPrefs((prev) => ({ ...prev, ...patch }));
  };

  const resetAllAgentPrefs = () => {
    setAgentDirty(true);
    setDraftAgentPrefs({});
  };

  const handleSaveAgentPrefs = async () => {
    onUpdate({
      agentModelPrefs: draftAgentPrefs,
      ...(draftWsPrefs.lead_model_id ? { modelId: draftWsPrefs.lead_model_id } : {}),
      ...(draftWsPrefs.reasoning_effort
        ? { thinkingEffort: draftWsPrefs.reasoning_effort as WorkbenchPrefs["thinkingEffort"] }
        : {}),
      ...(draftWsPrefs.service_tier
        ? { serviceTier: draftWsPrefs.service_tier as WorkbenchPrefs["serviceTier"] }
        : {}),
    });
    if (onSavePreferencesBundle) {
      try {
        await onSavePreferencesBundle(draftAgentPrefs, draftWsPrefs);
        setAgentDirty(false);
      } catch {
        // Error state is surfaced cleanly by ErrorPresenter; keep dirty state so user can retry.
      }
      return;
    }
    if (onSaveAgentPrefs) {
      try {
        await onSaveAgentPrefs(draftAgentPrefs);
        setAgentDirty(false);
      } catch {
        // Error state is surfaced cleanly by the caller/ErrorPresenter; keep dirty state so user can retry.
      }
      return;
    }
    setAgentDirty(false);
  };

  const previewPrefs = { ...prefs, agentModelPrefs: draftAgentPrefs };
  const resolvedGlobalModel =
    selectedModel ?? models.find((m) => m.id === prefs.modelId) ?? null;

  const customizedCount = definitions.filter((def) => {
    const p = draftAgentPrefs[def.id];
    return Boolean(p?.modelId || p?.thinkingEffort || p?.serviceTier);
  }).length;

  const tabs: Array<{ id: WorkbenchSettingsTab; label: string; icon: React.ReactNode }> = [
    {
      id: "layout",
      label: zh ? "布局与分栏" : "Layout & Panes",
      icon: <LayoutPanelLeft size={14} aria-hidden="true" />,
    },
    {
      id: "editor",
      label: zh ? "写作与排版" : "Writing & Typography",
      icon: <FileText size={14} aria-hidden="true" />,
    },
    {
      id: "agent",
      label: zh ? "模型与代理" : "Models & Agent",
      icon: <Bot size={14} aria-hidden="true" />,
    },
    {
      id: "billing",
      label: t("agentWorkbench.settingsBillingTab"),
      icon: <Wallet size={14} aria-hidden="true" />,
    },
    {
      id: "appearance",
      label: zh ? "外观与动效" : "Theme & Motion",
      icon: <Sparkles size={14} aria-hidden="true" />,
    },
  ];

  const resolveModelSpec = (modelId: string) =>
    models.find((m) => m.id === modelId) ?? null;

  const resolveModelLabel = (modelId: string) =>
    resolveModelSpec(modelId)?.label ?? modelId.slice(0, 8);

  const effectiveWallet = pagedWallet ?? wallet;
  const effectiveWalletLoading = pagedLoading || (walletLoading && !effectiveWallet);
  const effectiveWalletError = pagedError ?? walletError;
  const handleRefreshBilling = () => {
    setBillingRefreshSeq((prev) => prev + 1);
    onRefreshWallet?.();
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex h-[min(780px,90vh)] w-[min(1080px,94vw)] flex-col overflow-hidden rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5">
          <span className="text-[13px] font-bold text-[var(--text-primary)]">
            {zh ? "工作台全局设置" : "Workspace Settings"}
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
            <span>{zh ? "关闭" : "Close"}</span>
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[176px_1fr] md:grid-cols-[204px_1fr]">
          <div className="flex flex-col gap-1 border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors ${
                  tab === item.id
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] ring-1 ring-[var(--border-subtle)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
                onClick={() => setTab(item.id)}
              >
                <span
                  className={
                    tab === item.id
                      ? "text-[var(--action-primary)]"
                      : "text-[var(--text-muted)]"
                  }
                >
                  {item.icon}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>

          <div
            className={
              tab === "billing"
                ? "flex min-h-0 flex-col gap-4 overflow-hidden p-5"
                : "flex min-h-0 flex-col gap-4 overflow-y-auto p-5"
            }
          >
            {tab === "layout" ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "主工作区布局与位置切换" : "Workspace Layout & Swap"}
                    </div>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {zh ? "切换即时生效，无需刷新页面" : "Applies immediately without reload"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <button
                      type="button"
                      className={`group rounded-xl border p-3 text-left transition-all cursor-pointer ${
                        !prefs.agentFirst && !prefs.agentFullWidth
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)] hover:border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/50"
                      }`}
                      onClick={() => onUpdate({ agentFirst: false, agentFullWidth: false })}
                    >
                      <div className="mb-2.5 flex h-12 w-full gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-1.5">
                        <div className="w-[18%] rounded bg-[var(--border-subtle)]/80" />
                        <div className="flex-1 rounded border border-[var(--action-primary)]/40 bg-[var(--action-primary)]/18" />
                        <div className="w-[28%] rounded bg-[var(--border-subtle)]/65" />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {zh ? "正文编辑居中" : "Manuscript-First"}
                        </span>
                        {!prefs.agentFirst && !prefs.agentFullWidth ? (
                          <span className="rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                            {zh ? "当前" : "Active"}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                        {zh ? "传统三栏写作布局，正文居于中心主视野" : "Distraction-free writing center"}
                      </div>
                    </button>

                    <button
                      type="button"
                      className={`group rounded-xl border p-3 text-left transition-all cursor-pointer ${
                        prefs.agentFirst && !prefs.agentFullWidth
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)] hover:bg-[var(--bg-subtle)]/50"
                      }`}
                      onClick={() => onUpdate({ agentFirst: true, agentFullWidth: false })}
                    >
                      <div className="mb-2.5 flex h-12 w-full gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-1.5">
                        <div className="w-[18%] rounded bg-[var(--border-subtle)]/80" />
                        <div className="flex-1 rounded border border-[var(--action-primary)]/45 bg-[var(--action-primary)]/25" />
                        <div className="w-[28%] rounded bg-[var(--border-subtle)]/65" />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {zh ? "智能助手居中" : "Assistant-First"}
                        </span>
                        {prefs.agentFirst && !prefs.agentFullWidth ? (
                          <span className="rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                            {zh ? "当前" : "Active"}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                        {zh ? "主/子代理协作流占中心视野，右侧参照正文" : "Agent stream takes center stage"}
                      </div>
                    </button>

                    <button
                      type="button"
                      className={`group rounded-xl border p-3 text-left transition-all cursor-pointer ${
                        prefs.agentFullWidth
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)] hover:bg-[var(--bg-subtle)]/50"
                      }`}
                      onClick={() => onUpdate({ agentFullWidth: true })}
                    >
                      <div className="mb-2.5 flex h-12 w-full gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-1.5">
                        <div className="flex-1 rounded border border-[var(--action-primary)]/45 bg-[var(--action-primary)]/25" />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {zh ? "智能助手全页" : "Full-Page Agent"}
                        </span>
                        {prefs.agentFullWidth ? (
                          <span className="rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                            {zh ? "当前" : "Active"}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                        {zh ? "铺满整页开展长篇规划、推演与多轮审校" : "Expand Agent across full page width"}
                      </div>
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "栏宽比例精调" : "Column Width Tuning"}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {zh
                          ? "支持拖拽分隔条调整，也可在此直接拉动滑块或套用预设"
                          : "Drag splitters in editor or adjust sliders and presets below"}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { label: zh ? "紧凑" : "Compact", navWidth: 220, sideWidth: 400 },
                        { label: zh ? "标准" : "Standard", navWidth: 252, sideWidth: 480 },
                        { label: zh ? "宽屏协同" : "Wide", navWidth: 240, sideWidth: 660 },
                      ].map((preset) => {
                        const active =
                          !prefs.agentFullWidth &&
                          Math.abs(prefs.navWidth - preset.navWidth) <= 4 &&
                          Math.abs(prefs.sideWidth - preset.sideWidth) <= 10;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              onUpdate({
                                navWidth: preset.navWidth,
                                sideWidth: preset.sideWidth,
                                agentFullWidth: false,
                              })
                            }
                            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                              active
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                        onClick={onResetWidths}
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        <span>{zh ? "恢复默认" : "Reset"}</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {zh ? "左侧作品目录栏" : "Left Navigation Rail"}
                        </span>
                        <span className="font-mono tabular-nums text-[var(--action-primary)] font-semibold">
                          {prefs.navWidth} px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={210}
                        max={380}
                        step={2}
                        value={prefs.navWidth}
                        onChange={(e) => onUpdate({ navWidth: Number(e.target.value) })}
                        aria-label={zh ? "左侧作品目录栏宽度" : "Left navigation width"}
                        className="w-full accent-[var(--action-primary)] cursor-pointer"
                      />
                    </label>

                    <label className="flex flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {zh ? "右侧协作 / 副屏栏" : "Right Workbench Width"}
                        </span>
                        <span className="font-mono tabular-nums text-[var(--action-primary)] font-semibold">
                          {prefs.agentFullWidth
                            ? zh
                              ? "全页自适应"
                              : "Full width"
                            : `${prefs.sideWidth} px`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={360}
                        max={Math.max(960, prefs.sideWidth)}
                        step={10}
                        value={prefs.sideWidth}
                        disabled={prefs.agentFullWidth}
                        onChange={(e) => onUpdate({ sideWidth: Number(e.target.value) })}
                        aria-label={zh ? "右侧协作栏宽度" : "Right workbench width"}
                        className="w-full accent-[var(--action-primary)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
                      />
                    </label>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-[var(--text-primary)]">
                    {zh ? "面板显隐与响应式行为" : "Pane Visibility & Responsive Behavior"}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {[
                      {
                        key: "navOpen" as const,
                        title: zh ? "展示左侧目录栏" : "Show Left Rail",
                        desc: zh ? "快速切换设定、大纲与章节" : "Catalog, outline & worldview",
                        checked: prefs.navOpen,
                      },
                      {
                        key: "assistantOpen" as const,
                        title: zh ? "展示智能助手栏" : "Show Agent Workbench",
                        desc: zh ? "常驻开启右侧编排协同流" : "Keep AI workbench open",
                        checked: prefs.assistantOpen,
                      },
                      {
                        key: "autoCompact" as const,
                        title: zh ? "窄屏自动互斥" : "Auto-Compact Narrow",
                        desc: zh ? "屏幕不足时自动收敛边栏" : "Collapse side rails on narrow viewports",
                        checked: prefs.autoCompact,
                      },
                    ].map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => onUpdate({ [item.key]: !item.checked })}
                        className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)]/40 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                            {item.title}
                          </div>
                          <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
                            {item.desc}
                          </div>
                        </div>
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                            item.checked
                              ? "justify-end bg-[var(--action-primary)]"
                              : "justify-start bg-[var(--border-subtle)]"
                          }`}
                        >
                          <span className="h-4 w-4 rounded-full bg-[var(--action-on-primary)]" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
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
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "智能体上下文自动折叠" : "Auto-compact context"}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {zh
                        ? "接近上限 80% 时自动压缩早期中间结果"
                        : "Compress older outputs at 80% budget"}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.autoCompact}
                    aria-label={zh ? "智能体上下文自动折叠" : "Auto-compact context"}
                    onClick={() => onUpdate({ autoCompact: !prefs.autoCompact })}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                      prefs.autoCompact
                        ? "border-[var(--action-primary)] bg-[var(--action-primary)]"
                        : "border-[var(--border-decorative)] bg-[var(--bg-canvas)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                        prefs.autoCompact ? "translate-x-5" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>

                {/* Workspace / Novel Execution Strategy Preferences */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                    <div>
                      <div className="text-xs font-bold text-[var(--text-primary)]">
                        {t("agentWorkbench.prefScopeLabel")}
                      </div>
                      {prefScope === "novel" && novelId ? (
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {t("agentWorkbench.prefScopeInheritHint")}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {novelId && onChangePrefScope ? (
                        <div className="inline-flex rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                          <button
                            type="button"
                            disabled={agentPrefsSaving}
                            onClick={() => onChangePrefScope("global")}
                            className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                              prefScope === "global"
                                ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-2xs"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {t("agentWorkbench.prefScopeGlobal")}
                          </button>
                          <button
                            type="button"
                            disabled={agentPrefsSaving}
                            onClick={() => onChangePrefScope("novel")}
                            className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                              prefScope === "novel"
                                ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-2xs"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {t("agentWorkbench.prefScopeNovel")}
                          </button>
                        </div>
                      ) : null}
                      {onResetPlatformDefaults ? (
                        <button
                          type="button"
                          disabled={agentPrefsSaving}
                          onClick={() => void onResetPlatformDefaults()}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)] disabled:opacity-45"
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{t("agentWorkbench.prefResetPlatform")}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                        {t("agentWorkbench.prefDecisionModel")}
                      </label>
                      <select
                        value={draftWsPrefs.decision_model_id ?? ""}
                        disabled={agentPrefsSaving}
                        onChange={(e) => updateDraftWsPrefs({ decision_model_id: e.target.value })}
                        className="h-9 w-full rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                      >
                        <option value="">{t("agentWorkbench.prefPlatformDefault")}</option>
                        {decisionModels.map((dm) => (
                          <option key={dm.id} value={dm.id}>
                            {dm.label} ({dm.upstreamName || dm.provider || "decision"})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                        {t("agentWorkbench.prefAutonomyMode")}
                      </label>
                      <select
                        value={draftWsPrefs.approval_mode ?? "decision_auto"}
                        disabled={agentPrefsSaving}
                        onChange={(e) =>
                          updateDraftWsPrefs({
                            approval_mode: (e.target.value || "decision_auto") as AgentApprovalMode,
                          })
                        }
                        className="h-9 w-full rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                      >
                        <option value="decision_auto">{t("approvalMode.decision_auto")}</option>
                        <option value="yolo">{t("approvalMode.yolo")}</option>
                        <option value="high_risk_only">{t("approvalMode.high_risk_only")}</option>
                        <option value="review_all">{t("approvalMode.review_all")}</option>
                      </select>
                    </div>

                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-[var(--text-secondary)]">
                          {t("agentWorkbench.prefTemperature")}
                        </span>
                        <span className="font-mono font-semibold text-[var(--action-primary)]">
                          {draftWsPrefs.temperature != null
                            ? draftWsPrefs.temperature.toFixed(1)
                            : t("agentWorkbench.prefTemperatureDefault")}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.1}
                          disabled={agentPrefsSaving}
                          value={draftWsPrefs.temperature ?? 0.7}
                          onChange={(e) =>
                            updateDraftWsPrefs({ temperature: Number(e.target.value) })
                          }
                          className="h-2 flex-1 accent-[var(--action-primary)]"
                        />
                        {draftWsPrefs.temperature != null ? (
                          <button
                            type="button"
                            disabled={agentPrefsSaving}
                            onClick={() => updateDraftWsPrefs({ temperature: null })}
                            className="rounded border border-[var(--border-decorative)] px-2 py-0.5 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            {t("agentWorkbench.agentResetOne")}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                        {t("agentWorkbench.prefMaxBudgetCny")}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="0.1"
                        disabled={agentPrefsSaving}
                        placeholder="e.g. 5.00"
                        value={
                          draftWsPrefs.max_budget_micros != null && draftWsPrefs.max_budget_micros > 0
                            ? String(Number((draftWsPrefs.max_budget_micros / 1_000_000).toFixed(4)))
                            : ""
                        }
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            updateDraftWsPrefs({ max_budget_micros: null });
                            return;
                          }
                          const num = Number(raw);
                          if (Number.isFinite(num) && num >= 0) {
                            updateDraftWsPrefs({ max_budget_micros: Math.round(num * 1_000_000) });
                          }
                        }}
                        className="h-9 w-full rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        disabled={agentPrefsSaving}
                        checked={draftWsPrefs.web_search_enabled ?? true}
                        onChange={(e) =>
                          updateDraftWsPrefs({ web_search_enabled: e.target.checked })
                        }
                        className="h-4 w-4 rounded accent-[var(--action-primary)]"
                      />
                      <span>{t("agentWorkbench.prefWebSearch")}</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        disabled={agentPrefsSaving}
                        checked={draftWsPrefs.mcp_enabled ?? true}
                        onChange={(e) => updateDraftWsPrefs({ mcp_enabled: e.target.checked })}
                        className="h-4 w-4 rounded accent-[var(--action-primary)]"
                      />
                      <span>{t("agentWorkbench.prefMcpEnabled")}</span>
                    </label>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4">
                  <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {t("agentWorkbench.agentDefaultsTitle")}
                        </span>
                        {customizedCount > 0 ? (
                          <span className="rounded-full bg-[var(--action-primary)]/12 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--action-primary)] tabular-nums">
                            {t(
                              "agentWorkbench.agentCustomizedCount",
                              String(customizedCount),
                              String(definitions.length)
                            )}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {t("agentWorkbench.agentDefaultsDesc")}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {customizedCount > 0 ? (
                        <button
                          type="button"
                          disabled={agentPrefsSaving}
                          onClick={resetAllAgentPrefs}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--text-primary)] disabled:opacity-45"
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{t("agentWorkbench.agentResetAll")}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={agentPrefsSaving || (!agentDirty && Boolean(onSavePreferencesBundle ?? onSaveAgentPrefs))}
                        onClick={() => void handleSaveAgentPrefs()}
                        className="shrink-0 rounded-lg bg-[var(--action-primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--action-on-primary)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {agentPrefsSaving
                          ? t("agentWorkbench.agentSavingPrefs")
                          : t("agentWorkbench.agentSavePrefs")}
                      </button>
                    </div>
                  </div>

                  {agentPrefsError != null ? (
                    <div className="mb-3">
                      <ErrorPresenter error={agentPrefsError} variant="inline" />
                    </div>
                  ) : null}

                  {agentPrefsSaved && !agentDirty && agentPrefsError == null ? (
                    <div
                      role="status"
                      className="mb-3 rounded-lg border border-[var(--status-success)]/30 bg-[var(--status-success-bg)] px-3 py-2 text-[11px] text-[var(--status-success)]"
                    >
                      {t("agentWorkbench.agentDefaultsSyncOk")}
                    </div>
                  ) : null}

                  {agentPrefsLoading && definitions.length === 0 ? (
                    <div className="py-4 text-[11px] text-[var(--text-muted)]">
                      {t("agentWorkbench.agentLoadingPrefs")}
                    </div>
                  ) : definitions.length === 0 ? (
                    <div className="py-4 text-[11px] text-[var(--text-muted)]">
                      {t("agentWorkbench.agentNoDefinitions")}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
                      {definitions.map((def) => {
                        const rowPref = draftAgentPrefs[def.id] ?? {
                          modelId: "",
                          thinkingEffort: "",
                          serviceTier: "",
                        };
                        const effective = resolveEffectiveAgentModel(
                          previewPrefs,
                          def.id,
                          models
                        );
                        return (
                          <AgentPreferenceCard
                            key={def.id}
                            definition={def}
                            rowPref={rowPref}
                            effective={effective}
                            globalModel={resolvedGlobalModel}
                            globalThinkingEffort={prefs.thinkingEffort}
                            globalServiceTier={prefs.serviceTier}
                            models={models}
                            disabled={agentPrefsSaving}
                            lang={prefs.lang}
                            onChange={(patch) => updateDraftAgentPref(def.id, patch)}
                            onReset={() => resetOneAgentPref(def.id)}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>

                {workflows.length > 0 ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4">
                    <div className="mb-2.5 text-xs font-bold text-[var(--text-primary)]">
                      {t("agentWorkbench.workflowPreviewTitle")}
                    </div>
                    <div className="space-y-2">
                      {workflows.map((wf) => (
                        <div
                          key={wf.id}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11.5px] font-bold text-[var(--text-primary)]">
                            <span>{wf.title}</span>
                            <span className="text-[10.5px] font-normal tabular-nums text-[var(--text-muted)]">
                              {t("agentWorkbench.workflowNodeCount", wf.nodes?.length ?? wf.node_count ?? 0)}
                            </span>
                          </div>
                          {wf.nodes && wf.nodes.length > 0 ? (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                              {wf.nodes.map((node, idx) => {
                                const resolved = resolveEffectiveAgentModel(
                                  previewPrefs,
                                  node.definition_id ?? "",
                                  models
                                );
                                return (
                                  <React.Fragment key={node.node_key}>
                                    {idx > 0 ? (
                                      <span className="text-[var(--text-muted)]">→</span>
                                    ) : null}
                                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-2 py-1 text-[var(--text-secondary)]">
                                      {renderAgentRoleIcon(
                                        {
                                          definition_key: node.definition_key,
                                          title: node.definition_title || node.role,
                                          role: node.role,
                                          node_key: node.node_key,
                                          task_kinds: [],
                                        },
                                        18
                                      )}
                                      <span className="font-semibold text-[var(--text-primary)]">
                                        {node.definition_title || node.role}
                                      </span>
                                      <span className="text-[var(--border-decorative)]">·</span>
                                      {resolved.model ? (
                                        <span className="inline-flex items-center gap-1">
                                          <ModelBrandIcon
                                            name={resolved.model.upstreamName || resolved.model.label}
                                            provider={resolved.model.provider}
                                            size={12}
                                          />
                                          <span>{resolved.model.label}</span>
                                        </span>
                                      ) : (
                                        <span>{t("agentWorkbench.followGlobal")}</span>
                                      )}
                                      <span className="rounded bg-[var(--accent-gold-subtle)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-gold-text)]">
                                        {getThinkingEffortLabel(resolved.thinkingEffort, prefs.lang)}
                                      </span>
                                    </span>
                                  </React.Fragment>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      {t("agentWorkbench.modelSpecsTitle")}
                    </span>
                    {resolvedGlobalModel ? (
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--action-primary)]/20 bg-[var(--action-primary)]/10 px-2.5 py-1 text-[11px] font-semibold text-[var(--action-primary)]">
                        <ModelBrandIcon
                          name={resolvedGlobalModel.upstreamName || resolvedGlobalModel.label}
                          provider={resolvedGlobalModel.provider}
                          size={15}
                        />
                        <span>{resolvedGlobalModel.label}</span>
                      </span>
                    ) : null}
                  </div>
                  {resolvedGlobalModel ? (
                    <div className="space-y-2.5 text-[11px]">
                      <div className="grid grid-cols-3 gap-2.5">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                          <div className="text-[var(--text-muted)]">
                            {t("agentWorkbench.maxInputTokens")}
                          </div>
                          <div className="mt-0.5 font-mono font-bold tabular-nums text-[var(--text-primary)]">
                            {resolvedGlobalModel.maxInputTokens.toLocaleString()} (
                            {formatTokenCount(resolvedGlobalModel.maxInputTokens)})
                          </div>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                          <div className="text-[var(--text-muted)]">
                            {t("agentWorkbench.maxOutputTokens")}
                          </div>
                          <div className="mt-0.5 font-mono font-bold tabular-nums text-[var(--text-primary)]">
                            {resolvedGlobalModel.maxOutputTokens.toLocaleString()} (
                            {formatTokenCount(resolvedGlobalModel.maxOutputTokens)})
                          </div>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                          <div className="text-[var(--text-muted)]">
                            {t("agentWorkbench.contextWindow")}
                          </div>
                          <div className="mt-0.5 font-mono font-bold tabular-nums text-[var(--text-primary)]">
                            {resolvedGlobalModel.contextWindow.toLocaleString()} (
                            {formatTokenCount(resolvedGlobalModel.contextWindow)})
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[var(--text-secondary)]">
                        <span>
                          {t("agentWorkbench.visionCapability")}:{" "}
                          <strong className="text-[var(--text-primary)]">
                            {resolvedGlobalModel.supportsVision
                              ? t("agentWorkbench.visionSupported")
                              : t("agentWorkbench.visionUnsupported")}
                          </strong>
                        </span>
                        <span>
                          {t("agentWorkbench.thinkingEffortsLabel")}:{" "}
                          <strong className="text-[var(--text-primary)]">
                            {resolvedGlobalModel.supportedThinkingEfforts
                              .map((effort) => getThinkingEffortLabel(effort, prefs.lang))
                              .join(" / ")}
                          </strong>
                        </span>
                      </div>
                      {!isValidModelTernarySpec(resolvedGlobalModel) ? (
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
              <div className="flex min-h-0 flex-1 flex-col gap-3.5">
                <div className="flex shrink-0 items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
                    <Wallet size={14} className="text-[var(--action-primary)]" aria-hidden="true" />
                    <span>{t("agentWorkbench.walletBalance")}</span>
                  </div>
                  <button
                    type="button"
                    disabled={effectiveWalletLoading}
                    onClick={handleRefreshBilling}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-decorative)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      size={11}
                      className={effectiveWalletLoading ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                    <span>{t("common.refresh")}</span>
                  </button>
                </div>

                {effectiveWalletLoading && !effectiveWallet ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 text-xs text-[var(--text-muted)]">
                    {t("agentWorkbench.walletLoading")}
                  </div>
                ) : effectiveWalletError != null && !effectiveWallet ? (
                  <ErrorPresenter
                    error={effectiveWalletError}
                    variant="inline"
                    onRetry={handleRefreshBilling}
                  />
                ) : effectiveWallet ? (
                  <>
                    {effectiveWalletError != null ? (
                      <ErrorPresenter
                        error={effectiveWalletError}
                        variant="inline"
                        onRetry={handleRefreshBilling}
                      />
                    ) : null}
                    <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.walletBalance")}
                        </div>
                        <div className="mt-1 font-mono text-base font-bold tabular-nums text-[var(--text-primary)]">
                          {formatUsdFromNano(effectiveWallet.wallet.balance_nano_usd)}
                        </div>
                        <div
                          className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            effectiveWallet.wallet.status === "frozen"
                              ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                              : "bg-[var(--status-success-bg)] text-[var(--status-success)]"
                          }`}
                        >
                          {formatWalletStatus(effectiveWallet.wallet.status, zh)}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.billingGroup")}
                        </div>
                        <div className="mt-1 truncate text-xs font-bold text-[var(--text-primary)]">
                          {formatBillingGroupName(
                            effectiveWallet.group_name,
                            effectiveWallet.wallet.group_code,
                            zh
                          )}
                        </div>
                        <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                          {formatBillingGroupMeta(
                            effectiveWallet.wallet.group_code,
                            effectiveWallet.group_name,
                            effectiveWallet.group_ratio,
                            zh
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.totalRecharged")}
                        </div>
                        <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          {formatUsdFromNano(effectiveWallet.wallet.total_recharged_nano_usd)}
                        </div>
                        <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                          {t("agentWorkbench.preConsumeMultiplier")}:{" "}
                          {effectiveWallet.pre_consume_multiplier}x
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                          {t("agentWorkbench.totalConsumed")}
                        </div>
                        <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          {formatUsdFromNano(effectiveWallet.wallet.total_consumed_nano_usd)}
                        </div>
                        <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                          {t("agentWorkbench.exchangeRate")}: {effectiveWallet.usd_to_cny_rate}
                        </div>
                      </div>
                    </div>

                    {(() => {
                      const rows = effectiveWallet.recent_receipts ?? [];
                      const totalReceipts =
                        typeof effectiveWallet.receipts_total === "number" &&
                        effectiveWallet.receipts_total >= rows.length
                          ? effectiveWallet.receipts_total
                          : rows.length;
                      const currentPage = Math.max(
                        1,
                        effectiveWallet.receipts_page ?? receiptsPage
                      );
                      const currentPageSize = Math.max(
                        1,
                        effectiveWallet.receipts_page_size ?? receiptsPageSize
                      );
                      const totalPages = Math.max(1, Math.ceil(totalReceipts / currentPageSize));
                      const startIdx =
                        totalReceipts === 0 ? 0 : (currentPage - 1) * currentPageSize + 1;
                      const endIdx =
                        totalReceipts === 0
                          ? 0
                          : Math.min(totalReceipts, startIdx + rows.length - 1);

                      return (
                        <div className="flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]">
                          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2.5">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-[var(--text-primary)]">
                                {zh ? "运行计费明细" : "Usage Billing Receipts"}
                              </span>
                              <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--text-secondary)]">
                                {zh ? `共 ${totalReceipts} 条` : `${totalReceipts} total`}
                              </span>
                            </div>
                            {pagedLoading ? (
                              <span className="text-[11px] text-[var(--text-muted)]">
                                {zh ? "加载中..." : "Loading..."}
                              </span>
                            ) : null}
                          </div>

                          {rows.length === 0 ? (
                            <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-[var(--text-muted)]">
                              {t("agentWorkbench.noReceipts")}
                            </div>
                          ) : (
                            <div className="min-h-0 flex-1 overflow-y-auto">
                              <table className="w-full border-collapse text-left text-xs">
                                <thead className="sticky top-0 z-10 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/95 backdrop-blur-xs text-[10.5px] font-semibold text-[var(--text-muted)]">
                                  <tr>
                                    <th className="px-3.5 py-2 font-semibold">
                                      {zh ? "模型与档位" : "Model & Tier"}
                                    </th>
                                    <th className="px-3 py-2 font-semibold">
                                      {zh ? "Token 用量" : "Tokens"}
                                    </th>
                                    <th className="px-3 py-2 font-semibold">
                                      {zh ? "记录时间" : "Recorded At"}
                                    </th>
                                    <th className="px-3.5 py-2 text-right font-semibold">
                                      {zh ? "费用" : "Cost"}
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[var(--border-subtle)]/65">
                                  {rows.map((receipt) => {
                                    const modelSpec = resolveModelSpec(receipt.model_id);
                                    const modelLabel = resolveModelLabel(receipt.model_id);
                                    const tierLabel = receipt.matched_tier
                                      ? formatBillingTier(receipt.matched_tier, zh)
                                      : "";
                                    const cachePct =
                                      receipt.input_tokens > 0 && receipt.cached_input_tokens > 0
                                        ? Math.round(
                                            (receipt.cached_input_tokens / receipt.input_tokens) *
                                              100
                                          )
                                        : 0;
                                    return (
                                      <tr
                                        key={receipt.usage_id}
                                        className="transition-colors hover:bg-[var(--bg-subtle)]/45"
                                      >
                                        <td className="px-3.5 py-2.5">
                                          <div className="flex items-center gap-2 min-w-0">
                                            <ModelBrandIcon
                                              name={
                                                modelSpec?.upstreamName ||
                                                modelSpec?.label ||
                                                modelLabel
                                              }
                                              provider={modelSpec?.provider}
                                              size={15}
                                              className="shrink-0"
                                            />
                                            <span className="truncate font-semibold text-[var(--text-primary)]">
                                              {modelLabel}
                                            </span>
                                            {tierLabel ? (
                                              <span className="shrink-0 rounded bg-[var(--accent-gold-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-gold-text)]">
                                                {tierLabel}
                                              </span>
                                            ) : null}
                                          </div>
                                        </td>
                                        <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span>
                                              ↑{receipt.input_tokens.toLocaleString()} · ↓
                                              {receipt.output_tokens.toLocaleString()}
                                            </span>
                                            {receipt.cached_input_tokens > 0 ? (
                                              <span className="rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                                                {zh ? "缓存" : "Cache"} {cachePct}%
                                              </span>
                                            ) : null}
                                          </div>
                                        </td>
                                        <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                                          {formatReceiptTime(receipt.created_at)}
                                        </td>
                                        <td className="px-3.5 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                                          <div className="text-[11.5px] font-bold text-[var(--text-primary)]">
                                            {formatUsdFromNano(receipt.cost_nano_usd)}
                                          </div>
                                          <div className="text-[10px] text-[var(--text-muted)]">
                                            {formatCnyFromMicros(receipt.cost_micros)}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}

                          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
                            <div className="flex items-center gap-2.5">
                              <span className="font-mono tabular-nums">
                                {totalReceipts > 0
                                  ? zh
                                    ? `显示第 ${startIdx}–${endIdx} 条，共 ${totalReceipts} 条`
                                    : `Showing ${startIdx}–${endIdx} of ${totalReceipts}`
                                  : zh
                                    ? "暂无记录"
                                    : "No records"}
                              </span>
                              <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                                {[10, 20, 50].map((size) => (
                                  <button
                                    key={size}
                                    type="button"
                                    onClick={() => {
                                      setReceiptsPageSize(size);
                                      setReceiptsPage(1);
                                    }}
                                    className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums transition-colors cursor-pointer ${
                                      receiptsPageSize === size
                                        ? "bg-[var(--action-primary)] font-semibold text-[var(--action-on-primary)]"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                                    }`}
                                  >
                                    {size}
                                    {zh ? "条" : ""}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={currentPage <= 1 || pagedLoading}
                                onClick={() => setReceiptsPage((p) => Math.max(1, p - 1))}
                                className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                              >
                                <ChevronLeft size={12} aria-hidden="true" />
                                <span>{zh ? "上一页" : "Prev"}</span>
                              </button>
                              <span className="min-w-[68px] text-center font-mono tabular-nums text-[var(--text-primary)]">
                                {currentPage} / {totalPages}
                              </span>
                              <button
                                type="button"
                                disabled={currentPage >= totalPages || pagedLoading}
                                onClick={() =>
                                  setReceiptsPage((p) => Math.min(totalPages, p + 1))
                                }
                                className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                              >
                                <span>{zh ? "下一页" : "Next"}</span>
                                <ChevronRight size={12} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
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
