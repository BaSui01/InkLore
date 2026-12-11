import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Globe,
  Languages,
  LayoutPanelLeft,
  Moon,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wallet,
  Wrench,
  X,
} from "lucide-react";
import { useI18n } from "@inklore/i18n";
import { ErrorPresenter, ModelBrandIcon, useTheme } from "@inklore/ui";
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
  type CreatorWalletRange,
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
import { BillingAnalyticsCharts } from "./BillingAnalyticsCharts";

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
  tagZh: string;
  tagEn: string;
}> = [
  {
    id: "ink_flow",
    nameZh: "墨韵流光（默认）",
    nameEn: "Ink Flow (Default)",
    descZh: "暖金双弧旋转、流光标题与扫频进度条",
    descEn: "Warm-gold dual arcs, shimmer titles, and sweep bar",
    tagZh: "东方书卷气质",
    tagEn: "Editorial Signature",
  },
  {
    id: "minimal_pulse",
    nameZh: "极简呼吸",
    nameEn: "Minimal Pulse",
    descZh: "克制单色呼吸光点，关闭文字流光",
    descEn: "Calm breathing dots with no text shimmer",
    tagZh: "沉浸低干扰",
    tagEn: "Low Distraction",
  },
  {
    id: "orbital_radar",
    nameZh: "星轨雷达",
    nameEn: "Orbital Radar",
    descZh: "双轨星环与雷达扫描扇面，强化多代理感知",
    descEn: "Counter-rotating rings and radar sweep",
    tagZh: "多代理编排感",
    tagEn: "Multi-Agent Telemetry",
  },
  {
    id: "reduced",
    nameZh: "静默无障碍",
    nameEn: "Reduced Motion",
    descZh: "静态线性图标，关闭所有连续动画",
    descEn: "Static icons with continuous motion disabled",
    tagZh: "零动态干扰",
    tagEn: "Accessibility Safe",
  },
];

const APPROVAL_OPTIONS: Array<{
  value: AgentApprovalMode;
  labelKey: string;
  descZh: string;
  descEn: string;
}> = [
  {
    value: "decision_auto",
    labelKey: "approvalMode.decision_auto",
    descZh: "由判别式模型智能代审常规写操作",
    descEn: "Decision model auto-vets routine writes",
  },
  {
    value: "yolo",
    labelKey: "approvalMode.yolo",
    descZh: "无确认阻断，适合连续自动生成",
    descEn: "No pauses for autonomous generation",
  },
  {
    value: "high_risk_only",
    labelKey: "approvalMode.high_risk_only",
    descZh: "仅删除或覆盖等高风险操作需确认",
    descEn: "Prompt only before destructive edits",
  },
  {
    value: "review_all",
    labelKey: "approvalMode.review_all",
    descZh: "全部写入操作均需作者逐项确认",
    descEn: "Review every write action manually",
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

function formatBillingGroupMeta(
  groupCode: string,
  groupName: string,
  ratio: number,
  zh: boolean
): string {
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
  const { t, locale, setLocale } = useI18n();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();

  const [tab, setTab] = useState<WorkbenchSettingsTab>(initialTab);
  const [draftAgentPrefs, setDraftAgentPrefs] = useState<Record<string, AgentModelOverridePref>>(
    () => prefs.agentModelPrefs ?? {}
  );
  const [draftWsPrefs, setDraftWsPrefs] = useState<CreatorWorkspacePreferences>(
    () => workspacePrefs ?? {}
  );
  const [agentDirty, setAgentDirty] = useState(false);

  // Billing pagination & analytics query state
  const [receiptsPage, setReceiptsPage] = useState(1);
  const [receiptsPageSize, setReceiptsPageSize] = useState(10);
  const [analyticsRange, setAnalyticsRange] = useState<CreatorWalletRange>("all");
  const [pagedWallet, setPagedWallet] = useState<CreatorWalletSummary | null>(null);
  const [pagedLoading, setPagedLoading] = useState(false);
  const [pagedError, setPagedError] = useState<unknown>(null);
  const [billingRefreshSeq, setBillingRefreshSeq] = useState(0);

  // Custom dropdown open states
  const [pageSizeDropdownOpen, setPageSizeDropdownOpen] = useState(false);
  const [decisionDropdownOpen, setDecisionDropdownOpen] = useState(false);
  const pageSizeDropdownRef = useRef<HTMLDivElement>(null);
  const decisionDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDraftAgentPrefs(prefs.agentModelPrefs ?? {});
      setDraftWsPrefs(workspacePrefs ?? {});
      setAgentDirty(false);
      setReceiptsPage(1);
      setPageSizeDropdownOpen(false);
      setDecisionDropdownOpen(false);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (open && !agentDirty) {
      setDraftAgentPrefs(prefs.agentModelPrefs ?? {});
      setDraftWsPrefs(workspacePrefs ?? {});
    }
  }, [open, agentDirty, prefs.agentModelPrefs, workspacePrefs]);

  useEffect(() => {
    if (!open || tab !== "billing") return;
    const controller = new AbortController();
    setPagedLoading(true);
    setPagedError(null);
    getCreatorWalletSummary({
      signal: controller.signal,
      page: receiptsPage,
      pageSize: receiptsPageSize,
      range: analyticsRange,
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
  }, [open, tab, receiptsPage, receiptsPageSize, analyticsRange, billingRefreshSeq]);

  // Close inner dropdowns first on outside click or Escape; otherwise close modal on Escape
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        pageSizeDropdownOpen &&
        pageSizeDropdownRef.current &&
        !pageSizeDropdownRef.current.contains(target)
      ) {
        setPageSizeDropdownOpen(false);
      }
      if (
        decisionDropdownOpen &&
        decisionDropdownRef.current &&
        !decisionDropdownRef.current.contains(target)
      ) {
        setDecisionDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pageSizeDropdownOpen || decisionDropdownOpen) {
        event.stopPropagation();
        setPageSizeDropdownOpen(false);
        setDecisionDropdownOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose, pageSizeDropdownOpen, decisionDropdownOpen]);

  if (!open) return null;
  const zh = locale.startsWith("zh") || prefs.lang === "zh";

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
    if (wordBoundsError) return;
    onUpdate({
      agentModelPrefs: draftAgentPrefs,
      ...(draftWsPrefs.lead_model_id ? { modelId: draftWsPrefs.lead_model_id } : {}),
      ...(draftWsPrefs.reasoning_effort
        ? { thinkingEffort: draftWsPrefs.reasoning_effort as WorkbenchPrefs["thinkingEffort"] }
        : {}),
      ...(draftWsPrefs.service_tier
        ? { serviceTier: draftWsPrefs.service_tier as WorkbenchPrefs["serviceTier"] }
        : {}),
      ...(typeof draftWsPrefs.chapter_min_words === "number"
        ? { chapterMinWords: draftWsPrefs.chapter_min_words }
        : {}),
      ...(typeof draftWsPrefs.chapter_target_words === "number"
        ? { chapterTargetWords: draftWsPrefs.chapter_target_words }
        : {}),
      ...(typeof draftWsPrefs.chapter_max_words === "number"
        ? { chapterMaxWords: draftWsPrefs.chapter_max_words }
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

  const tabs: Array<{
    id: WorkbenchSettingsTab;
    label: string;
    subtitle: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "layout",
      label: zh ? "布局与分栏" : "Layout & Panes",
      subtitle: zh
        ? "切换主视图分工、调整三栏宽度并管理侧栏默认显隐"
        : "Configure pane placement, column widths, and responsive behavior",
      icon: <LayoutPanelLeft size={14} aria-hidden="true" />,
    },
    {
      id: "editor",
      label: zh ? "写作与排版" : "Writing & Typography",
      subtitle: zh
        ? "调整正文字号、段落行距与首行缩进，下方可实时预览成文效果"
        : "Fine-tune body size, line height, and paragraph indentation with live preview",
      icon: <FileText size={14} aria-hidden="true" />,
    },
    {
      id: "agent",
      label: zh ? "模型与代理" : "Models & Agent",
      subtitle: zh
        ? "设定默认裁判模型、自治档位、温度与各专业子代理的偏好配置"
        : "Configure decision model, autonomy tier, temperature, and per-agent defaults",
      icon: <Bot size={14} aria-hidden="true" />,
    },
    {
      id: "billing",
      label: t("agentWorkbench.settingsBillingTab"),
      subtitle: zh
        ? "实时余额、周期消耗趋势折线图、模型占比分布与完整分页账单明细"
        : "Wallet balance, trend charts, model breakdown, and full paginated receipts",
      icon: <Wallet size={14} aria-hidden="true" />,
    },
    {
      id: "appearance",
      label: zh ? "外观与动效" : "Theme & Motion",
      subtitle: zh
        ? "切换日间宣纸 / 深邃墨夜主题、界面语言及智能体运行动效方案"
        : "Switch light/dark theme, interface language, and agent motion style",
      icon: <Sparkles size={14} aria-hidden="true" />,
    },
  ];

  const activeTabMeta = tabs.find((item) => item.id === tab) ?? tabs[0]!;

  const resolveModelSpec = (modelId: string) =>
    models.find((m) => m.id === modelId) ??
    decisionModels.find((m) => m.id === modelId) ??
    null;

  const resolveModelLabel = (modelId: string) =>
    resolveModelSpec(modelId)?.label ?? modelId.slice(0, 8);

  const effectiveWallet = pagedWallet ?? wallet;
  const effectiveWalletLoading = pagedLoading || (walletLoading && !effectiveWallet);
  const effectiveWalletError = pagedError ?? walletError;
  const handleRefreshBilling = () => {
    setBillingRefreshSeq((prev) => prev + 1);
    onRefreshWallet?.();
  };

  const allReviewerModels = [...decisionModels, ...models];
  const selectedDecisionModel = allReviewerModels.find(
    (dm) => dm.id === (draftWsPrefs.decision_model_id ?? "")
  );
  const selectedDecisionIsTypesafe = selectedDecisionModel
    ? decisionModels.some((d) => d.id === selectedDecisionModel.id)
    : false;

  const effMinWords = draftWsPrefs.chapter_min_words ?? prefs.chapterMinWords ?? 1500;
  const effTargetWords = draftWsPrefs.chapter_target_words ?? prefs.chapterTargetWords ?? 2500;
  const effMaxWords = draftWsPrefs.chapter_max_words ?? prefs.chapterMaxWords ?? 4000;
  const wordBoundsError =
    effMinWords < 200 || effMinWords > 50000
      ? zh
        ? "单章最低字数需在 200–50,000 之间"
        : "Min words must be between 200 and 50,000"
      : effTargetWords < 300 || effTargetWords > 80000
        ? zh
          ? "推荐目标字数需在 300–80,000 之间"
          : "Target words must be between 300 and 80,000"
        : effMaxWords < 500 || effMaxWords > 100000
          ? zh
            ? "单章字数上限需在 500–100,000 之间"
            : "Max words must be between 500 and 100,000"
          : effMinWords > effTargetWords
            ? zh
              ? "最低字数不能大于推荐目标字数"
              : "Min words cannot exceed target words"
            : effTargetWords > effMaxWords
              ? zh
                ? "推荐目标字数不能大于字数上限"
                : "Target words cannot exceed max words"
              : null;

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={zh ? "工作台全局设置" : "Workspace Settings"}
      onClick={onClose}
    >
      <div
        className="flex h-[min(820px,90vh)] w-[min(1120px,95vw)] flex-col overflow-hidden rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={14} className="text-[var(--action-primary)]" aria-hidden="true" />
            <span className="text-[13.5px] font-bold text-[var(--text-primary)]">
              {zh ? "工作台全局设置" : "Workspace Settings"}
            </span>
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
            <span>{zh ? "关闭" : "Close"}</span>
          </button>
        </div>

        {/* Left Nav + Right Content */}
        <div className="grid min-h-0 flex-1 grid-cols-[184px_1fr] md:grid-cols-[216px_1fr]">
          {/* Sidebar Navigation */}
          <aside className="flex min-h-0 flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3">
            <div className="space-y-1">
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                {zh ? "控制台偏好" : "Preferences"}
              </div>
              {tabs.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`relative flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition-all cursor-pointer ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--action-primary)] ring-1 ring-[var(--border-subtle)] shadow-xs"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                    }`}
                    onClick={() => setTab(item.id)}
                  >
                    {active ? (
                      <span
                        aria-hidden="true"
                        className="absolute left-1 top-2 bottom-2 w-0.5 rounded-full bg-[var(--action-primary)]"
                      />
                    ) : null}
                    <span
                      className={
                        active ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"
                      }
                    >
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Bottom Live Summary Pill */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 text-[11px] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">{zh ? "当前主题" : "Theme"}</span>
                <span className="font-semibold text-[var(--text-primary)]">
                  {themeMode === "dark"
                    ? zh
                      ? "深邃墨夜"
                      : "Dark"
                    : zh
                      ? "浅色宣纸"
                      : "Light"}
                </span>
              </div>
              {effectiveWallet ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-muted)]">{zh ? "可用余额" : "Balance"}</span>
                  <span className="font-mono font-bold tabular-nums text-[var(--action-primary)]">
                    {formatUsdFromNano(effectiveWallet.wallet.balance_nano_usd)}
                  </span>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">{zh ? "运行动效" : "Motion"}</span>
                <span className="truncate font-medium text-[var(--text-secondary)]">
                  {MOTION_PACKS.find((p) => p.id === prefs.animPack)?.[
                    zh ? "nameZh" : "nameEn"
                  ]?.replace("（默认）", "") ?? prefs.animPack}
                </span>
              </div>
            </div>
          </aside>

          {/* Right Pane Content */}
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
            {/* Unified Tab Subheader */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                  <span className="text-[var(--action-primary)]">{activeTabMeta.icon}</span>
                  <span>{activeTabMeta.label}</span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                  {activeTabMeta.subtitle}
                </p>
              </div>
              {tab === "billing" ? (
                <button
                  type="button"
                  disabled={effectiveWalletLoading}
                  onClick={handleRefreshBilling}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    size={12}
                    className={effectiveWalletLoading ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  <span>{t("common.refresh")}</span>
                </button>
              ) : null}
            </div>

            {/* TAB 1: LAYOUT */}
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
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)] hover:bg-[var(--bg-subtle)]/50"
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

            {/* TAB 2: WRITING & TYPOGRAPHY */}
            {tab === "editor" ? (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                  {/* Font Size */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "正文字号" : "Body Font Size"}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[var(--action-primary)]">
                        {prefs.editorSize}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { value: "14.5px", title: zh ? "紧凑" : "Compact", sub: "14.5px" },
                          { value: "16px", title: zh ? "标准" : "Standard", sub: "16px" },
                          { value: "18px", title: zh ? "舒朗" : "Large", sub: "18px" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => onUpdate({ editorSize: opt.value })}
                          className={`rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            prefs.editorSize === opt.value
                              ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/50"
                          }`}
                        >
                          <div className="text-xs font-bold">{opt.title}</div>
                          <div className="mt-0.5 font-mono text-[10.5px] opacity-80">{opt.sub}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Line Height */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "段落行距" : "Line Height"}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[var(--action-primary)]">
                        {prefs.editorLineHeight}×
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { value: "1.85", title: zh ? "紧致" : "Tight", sub: "1.85×" },
                          { value: "2.1", title: zh ? "均衡" : "Balanced", sub: "2.10×" },
                          { value: "2.35", title: zh ? "宽松" : "Airy", sub: "2.35×" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => onUpdate({ editorLineHeight: opt.value })}
                          className={`rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            prefs.editorLineHeight === opt.value
                              ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/50"
                          }`}
                        >
                          <div className="text-xs font-bold">{opt.title}</div>
                          <div className="mt-0.5 font-mono text-[10.5px] opacity-80">{opt.sub}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* First-line Indent Switch */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.editorIndent}
                  onClick={() => onUpdate({ editorIndent: !prefs.editorIndent })}
                  className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3 text-left transition-colors hover:bg-[var(--bg-subtle)]/35 cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "段落首行缩进两字符（2em）" : "First-line paragraph indent (2em)"}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {zh
                        ? "符合中文长篇小说出版排版惯例，开启后每段开头自动空两格"
                        : "Automatically indents the first line of each paragraph by 2em"}
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                      prefs.editorIndent
                        ? "justify-end bg-[var(--action-primary)]"
                        : "justify-start bg-[var(--border-subtle)]"
                    }`}
                  >
                    <span className="h-5 w-5 rounded-full bg-[var(--action-on-primary)] shadow-xs" />
                  </span>
                </button>

                {/* Live Literary Preview */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                    <span className="font-bold text-[var(--text-primary)]">
                      {zh ? "实时正文排版预览" : "Live Manuscript Preview"}
                    </span>
                    <span className="font-mono tabular-nums">
                      {prefs.editorSize} · {prefs.editorLineHeight}× ·{" "}
                      {prefs.editorIndent
                        ? zh
                          ? "缩进 2em"
                          : "2em indent"
                        : zh
                          ? "无缩进"
                          : "No indent"}
                    </span>
                  </div>
                  <div
                    className="novel-reading-font rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-5 py-4 text-[var(--text-primary)]"
                    style={{
                      fontSize: prefs.editorSize,
                      lineHeight: prefs.editorLineHeight,
                    }}
                  >
                    <p style={{ textIndent: prefs.editorIndent ? "2em" : "0" }}>
                      {zh
                        ? "云海湿雾漫过青石试炼台，沈砚握紧自制测灵铜筒，将校准玉尺贴在岩缝边缘。灵汞液面微微跃动，测得阵内灵压竟比阵外高出四厘有余。"
                        : "Mist drifted across the cyan stone terrace as Shen Yan pressed his calibrated jade scale along the crevice."}
                    </p>
                    <p
                      className="mt-2"
                      style={{ textIndent: prefs.editorIndent ? "2em" : "0" }}
                    >
                      {zh
                        ? "他从袖中取出炭笔，在格物手札上记下一行密算公式——修仙一事，原来也可以从一条灵脉的微积分讲起。"
                        : "He jotted a compact differential relation into his notebook—even immortality bowed to measurement."}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3">
                  <div>
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "当前生效单章字数规范" : "Active Chapter Word-Count Policy"}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      {zh
                        ? `最低 ${prefs.chapterMinWords.toLocaleString()} 字 · 推荐目标 ${prefs.chapterTargetWords.toLocaleString()} 字 · 上限 ${prefs.chapterMaxWords.toLocaleString()} 字`
                        : `Min ${prefs.chapterMinWords.toLocaleString()} · Target ${prefs.chapterTargetWords.toLocaleString()} · Max ${prefs.chapterMaxWords.toLocaleString()} words`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab("agent")}
                    className="rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-semibold text-[var(--action-primary)] transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    {zh ? "调整字数限制" : "Configure Limits"}
                  </button>
                </div>
              </div>
            ) : null}

            {/* TAB 3: MODELS & AGENT */}
            {tab === "agent" ? (
              <div className="flex flex-col gap-4">
                {/* Workspace / Novel Execution Strategy Preferences */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-4">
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
                            className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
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
                            className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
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
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{t("agentWorkbench.prefResetPlatform")}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* Custom Decision Model Dropdown + Segmented Autonomy Pills */}
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    <div ref={decisionDropdownRef} className="relative">
                      <label className="mb-1.5 block text-[11px] font-semibold text-[var(--text-secondary)]">
                        {zh ? "AI 审核 / 决策模型（用于 AI 代审）" : "AI Review / Decision Model"}
                      </label>
                      <button
                        type="button"
                        disabled={agentPrefsSaving}
                        aria-haspopup="listbox"
                        aria-expanded={decisionDropdownOpen}
                        onClick={() => setDecisionDropdownOpen((v) => !v)}
                        className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 text-left text-xs text-[var(--text-primary)] transition-colors hover:border-[var(--border-control)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-50 cursor-pointer"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {selectedDecisionModel ? (
                            <>
                              <ModelBrandIcon
                                name={
                                  selectedDecisionModel.upstreamName || selectedDecisionModel.label
                                }
                                provider={selectedDecisionModel.provider}
                                size={14}
                                className="shrink-0"
                              />
                              <span className="truncate font-medium">
                                {selectedDecisionModel.label}
                              </span>
                              <span className="shrink-0 rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                                {selectedDecisionIsTypesafe
                                  ? zh
                                    ? "判别"
                                    : "Decision"
                                  : zh
                                    ? "LLM 代审"
                                    : "LLM"}
                              </span>
                            </>
                          ) : (
                            <span className="truncate text-[var(--text-secondary)]">
                              {t("agentWorkbench.prefPlatformDefault")}
                            </span>
                          )}
                        </span>
                        <ChevronDown
                          size={13}
                          className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                            decisionDropdownOpen ? "rotate-180" : ""
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      {decisionDropdownOpen ? (
                        <div
                          role="listbox"
                          aria-label={zh ? "AI 审核 / 决策模型" : "AI Review / Decision Model"}
                          className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 max-h-64 overflow-y-auto rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-1 shadow-xl"
                        >
                          <button
                            type="button"
                            role="option"
                            aria-selected={!draftWsPrefs.decision_model_id}
                            onClick={() => {
                              updateDraftWsPrefs({ decision_model_id: "" });
                              setDecisionDropdownOpen(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                              !draftWsPrefs.decision_model_id
                                ? "bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/60"
                            }`}
                          >
                            <div className="min-w-0">
                              <div>{t("agentWorkbench.prefPlatformDefault")}</div>
                              <div className="mt-0.5 text-[10px] font-normal text-[var(--text-muted)]">
                                {zh
                                  ? "优先用平台默认策略，未配置时降级为仅高危审"
                                  : "Uses platform policy; falls back to high-risk-only if unset"}
                              </div>
                            </div>
                            {!draftWsPrefs.decision_model_id ? (
                              <Check size={13} className="shrink-0" aria-hidden="true" />
                            ) : null}
                          </button>

                          {decisionModels.length > 0 ? (
                            <>
                              <div className="mt-1 border-t border-[var(--border-subtle)] px-2.5 pt-1.5 pb-1 text-[10px] font-bold text-[var(--text-muted)]">
                                {zh ? "判别式决策模型（极速推荐）" : "Discriminative Decision Models"}
                              </div>
                              {decisionModels.map((dm) => {
                                const selected = draftWsPrefs.decision_model_id === dm.id;
                                return (
                                  <button
                                    key={dm.id}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    onClick={() => {
                                      updateDraftWsPrefs({ decision_model_id: dm.id });
                                      setDecisionDropdownOpen(false);
                                    }}
                                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                                      selected
                                        ? "bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                                        : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/60"
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <ModelBrandIcon
                                        name={dm.upstreamName || dm.label}
                                        provider={dm.provider}
                                        size={14}
                                        className="shrink-0"
                                      />
                                      <span className="truncate">{dm.label}</span>
                                      <span className="rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--action-primary)]">
                                        {zh ? "判别" : "Decision"}
                                      </span>
                                    </span>
                                    {selected ? (
                                      <Check size={13} className="shrink-0" aria-hidden="true" />
                                    ) : null}
                                  </button>
                                );
                              })}
                            </>
                          ) : null}

                          {models.length > 0 ? (
                            <>
                              <div className="mt-1 border-t border-[var(--border-subtle)] px-2.5 pt-1.5 pb-1 text-[10px] font-bold text-[var(--text-muted)]">
                                {zh ? "通用推理模型（LLM 代审）" : "General LLM Reviewers"}
                              </div>
                              {models.map((lm) => {
                                const selected = draftWsPrefs.decision_model_id === lm.id;
                                return (
                                  <button
                                    key={lm.id}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    onClick={() => {
                                      updateDraftWsPrefs({ decision_model_id: lm.id });
                                      setDecisionDropdownOpen(false);
                                    }}
                                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                                      selected
                                        ? "bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                                        : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/60"
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <ModelBrandIcon
                                        name={lm.upstreamName || lm.label}
                                        provider={lm.provider}
                                        size={14}
                                        className="shrink-0"
                                      />
                                      <span className="truncate">{lm.label}</span>
                                      <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-muted)]">
                                        {zh ? "LLM 代审" : "LLM"}
                                      </span>
                                    </span>
                                    {selected ? (
                                      <Check size={13} className="shrink-0" aria-hidden="true" />
                                    ) : null}
                                  </button>
                                );
                              })}
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                          {t("agentWorkbench.prefAutonomyMode")}
                        </span>
                        <span className="text-[10.5px] text-[var(--text-muted)]">
                          {zh
                            ? APPROVAL_OPTIONS.find(
                                (o) => o.value === (draftWsPrefs.approval_mode ?? "decision_auto")
                              )?.descZh
                            : APPROVAL_OPTIONS.find(
                                (o) => o.value === (draftWsPrefs.approval_mode ?? "decision_auto")
                              )?.descEn}
                        </span>
                      </div>
                      <div
                        role="group"
                        aria-label={t("agentWorkbench.prefAutonomyMode")}
                        className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-1 sm:grid-cols-4"
                      >
                        {APPROVAL_OPTIONS.map((opt) => {
                          const active =
                            (draftWsPrefs.approval_mode ?? "decision_auto") === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={agentPrefsSaving}
                              onClick={() => updateDraftWsPrefs({ approval_mode: opt.value })}
                              title={zh ? opt.descZh : opt.descEn}
                              className={`truncate rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                                active
                                  ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-2xs ring-1 ring-[var(--border-subtle)]"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {t(opt.labelKey)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Temperature + Presets */}
                    <div className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-[var(--text-secondary)]">
                          {t("agentWorkbench.prefTemperature")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {[
                            { label: zh ? "默认" : "Default", val: null },
                            { label: zh ? "严谨 0.3" : "0.3", val: 0.3 },
                            { label: zh ? "均衡 0.7" : "0.7", val: 0.7 },
                            { label: zh ? "发散 1.0" : "1.0", val: 1.0 },
                          ].map((preset) => {
                            const selected =
                              preset.val === null
                                ? draftWsPrefs.temperature == null
                                : draftWsPrefs.temperature != null &&
                                  Math.abs(draftWsPrefs.temperature - preset.val) < 0.05;
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                disabled={agentPrefsSaving}
                                onClick={() => updateDraftWsPrefs({ temperature: preset.val })}
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                                  selected
                                    ? "bg-[var(--action-primary)]/14 text-[var(--action-primary)]"
                                    : "text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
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
                          aria-label={t("agentWorkbench.prefTemperature")}
                          className="h-2 flex-1 accent-[var(--action-primary)] cursor-pointer"
                        />
                        <span className="min-w-[56px] text-right font-mono text-[11px] font-semibold tabular-nums text-[var(--action-primary)]">
                          {draftWsPrefs.temperature != null
                            ? draftWsPrefs.temperature.toFixed(1)
                            : t("agentWorkbench.prefTemperatureDefault")}
                        </span>
                      </div>
                    </div>

                    {/* Budget Cap */}
                    <div className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] p-3 space-y-1.5">
                      <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                        {t("agentWorkbench.prefMaxBudgetCny")}
                      </label>
                      <div className="relative flex items-center">
                        <span className="pointer-events-none absolute left-2.5 font-mono text-xs font-semibold text-[var(--text-muted)]">
                          ¥
                        </span>
                        <input
                          type="number"
                          min={0}
                          step="0.1"
                          disabled={agentPrefsSaving}
                          placeholder={zh ? "例如 5.00，留空表示不限制" : "e.g. 5.00 (empty = unlimited)"}
                          value={
                            draftWsPrefs.max_budget_micros != null &&
                            draftWsPrefs.max_budget_micros > 0
                              ? String(
                                  Number((draftWsPrefs.max_budget_micros / 1_000_000).toFixed(4))
                                )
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
                              updateDraftWsPrefs({
                                max_budget_micros: Math.round(num * 1_000_000),
                              });
                            }
                          }}
                          className="h-9 w-full rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)]/50 pl-6 pr-2.5 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Chapter Word-Count Constraints & Target */}
                  <div className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[11.5px] font-bold text-[var(--text-primary)]">
                          {zh ? "单章字数限制与目标" : "Chapter Word-Count Constraints"}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                          {zh
                            ? "约束主笔 Agent 起草与审校单章篇幅，并在编辑器实时提示达标进度"
                            : "Enforced by drafting agents & shown live in the editor header"}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          { label: zh ? "轻量短章" : "Short", min: 1000, target: 1500, max: 2000 },
                          { label: zh ? "网文标准" : "Standard", min: 1500, target: 2500, max: 4000 },
                          { label: zh ? "精装大章" : "Long", min: 3000, target: 4000, max: 6000 },
                        ].map((preset) => {
                          const active =
                            effMinWords === preset.min &&
                            effTargetWords === preset.target &&
                            effMaxWords === preset.max;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              disabled={agentPrefsSaving}
                              onClick={() =>
                                updateDraftWsPrefs({
                                  chapter_min_words: preset.min,
                                  chapter_target_words: preset.target,
                                  chapter_max_words: preset.max,
                                })
                              }
                              className={`rounded-md border px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer ${
                                active
                                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                                  : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                              }`}
                            >
                              {preset.label} ({preset.min}–{preset.max})
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <label className="flex flex-col gap-1">
                        <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                          {zh ? "单章最低字数" : "Min Words"}
                        </span>
                        <input
                          type="number"
                          min={200}
                          max={50000}
                          step={100}
                          disabled={agentPrefsSaving}
                          value={effMinWords}
                          onChange={(e) => {
                            const num = Number(e.target.value);
                            if (Number.isFinite(num)) {
                              updateDraftWsPrefs({ chapter_min_words: Math.round(num) });
                            }
                          }}
                          className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)]/50 px-2.5 font-mono text-xs tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                          {zh ? "推荐目标字数" : "Target Words"}
                        </span>
                        <input
                          type="number"
                          min={300}
                          max={80000}
                          step={100}
                          disabled={agentPrefsSaving}
                          value={effTargetWords}
                          onChange={(e) => {
                            const num = Number(e.target.value);
                            if (Number.isFinite(num)) {
                              updateDraftWsPrefs({ chapter_target_words: Math.round(num) });
                            }
                          }}
                          className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)]/50 px-2.5 font-mono text-xs tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                          {zh ? "单章字数上限" : "Max Words"}
                        </span>
                        <input
                          type="number"
                          min={500}
                          max={100000}
                          step={100}
                          disabled={agentPrefsSaving}
                          value={effMaxWords}
                          onChange={(e) => {
                            const num = Number(e.target.value);
                            if (Number.isFinite(num)) {
                              updateDraftWsPrefs({ chapter_max_words: Math.round(num) });
                            }
                          }}
                          className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)]/50 px-2.5 font-mono text-xs tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                      </label>
                    </div>

                    {wordBoundsError ? (
                      <div
                        role="alert"
                        className="rounded-md bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--status-danger)]"
                      >
                        {wordBoundsError}
                      </div>
                    ) : null}
                  </div>

                  {/* Unified 3-column Capability Toggles */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.autoCompact}
                      onClick={() => onUpdate({ autoCompact: !prefs.autoCompact })}
                      className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)]/40 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                          <ShieldCheck size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                          <span className="truncate">
                            {zh ? "上下文自动折叠" : "Auto-compact context"}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
                          {zh ? "接近上限 80% 时压缩早期结果" : "Compress older outputs at 80%"}
                        </div>
                      </div>
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                          prefs.autoCompact
                            ? "justify-end bg-[var(--action-primary)]"
                            : "justify-start bg-[var(--border-subtle)]"
                        }`}
                      >
                        <span className="h-4 w-4 rounded-full bg-[var(--action-on-primary)]" />
                      </span>
                    </button>

                    <button
                      type="button"
                      role="switch"
                      disabled={agentPrefsSaving}
                      aria-checked={draftWsPrefs.web_search_enabled ?? true}
                      onClick={() =>
                        updateDraftWsPrefs({
                          web_search_enabled: !(draftWsPrefs.web_search_enabled ?? true),
                        })
                      }
                      className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)]/40 cursor-pointer disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                          <Globe size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                          <span className="truncate">
                            {zh ? "联网考据检索" : "Web Research"}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
                          {zh ? "允许代理查询实时资料" : "Allow live web lookup"}
                        </div>
                      </div>
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                          (draftWsPrefs.web_search_enabled ?? true)
                            ? "justify-end bg-[var(--action-primary)]"
                            : "justify-start bg-[var(--border-subtle)]"
                        }`}
                      >
                        <span className="h-4 w-4 rounded-full bg-[var(--action-on-primary)]" />
                      </span>
                    </button>

                    <button
                      type="button"
                      role="switch"
                      disabled={agentPrefsSaving}
                      aria-checked={draftWsPrefs.mcp_enabled ?? true}
                      onClick={() =>
                        updateDraftWsPrefs({
                          mcp_enabled: !(draftWsPrefs.mcp_enabled ?? true),
                        })
                      }
                      className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)]/40 cursor-pointer disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                          <Wrench size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                          <span className="truncate">
                            {zh ? "挂载外部工具" : "External MCP Tools"}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
                          {zh ? "按平台授权启用扩展工具" : "Enable configured MCP tools"}
                        </div>
                      </div>
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                          (draftWsPrefs.mcp_enabled ?? true)
                            ? "justify-end bg-[var(--action-primary)]"
                            : "justify-start bg-[var(--border-subtle)]"
                        }`}
                      >
                        <span className="h-4 w-4 rounded-full bg-[var(--action-on-primary)]" />
                      </span>
                    </button>
                  </div>

                  {agentPrefsError != null ? (
                    <div role="alert" className="mt-3">
                      <ErrorPresenter error={agentPrefsError} variant="inline" />
                    </div>
                  ) : null}
                </div>

                {/* Per-Agent Overrides */}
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
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{t("agentWorkbench.agentResetAll")}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={
                          agentPrefsSaving ||
                          Boolean(wordBoundsError) ||
                          (!agentDirty && Boolean(onSavePreferencesBundle ?? onSaveAgentPrefs))
                        }
                        onClick={() => void handleSaveAgentPrefs()}
                        className="shrink-0 rounded-lg bg-[var(--action-primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--action-on-primary)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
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

                {/* Sticky Save Bar when dirty */}
                {agentDirty ? (
                  <div className="sticky bottom-0 z-30 flex items-center justify-between gap-3 rounded-xl border border-[var(--action-primary)]/35 bg-[var(--bg-surface)]/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      {zh
                        ? "模型与策略配置有未保存的更改"
                        : "You have unsaved model & policy changes"}
                    </span>
                    <button
                      type="button"
                      disabled={agentPrefsSaving || Boolean(wordBoundsError)}
                      onClick={() => void handleSaveAgentPrefs()}
                      className="rounded-lg bg-[var(--action-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-on-primary)] transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {agentPrefsSaving
                        ? t("agentWorkbench.agentSavingPrefs")
                        : t("agentWorkbench.agentSavePrefs")}
                    </button>
                  </div>
                ) : null}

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
                              {t(
                                "agentWorkbench.workflowNodeCount",
                                wf.nodes?.length ?? wf.node_count ?? 0
                              )}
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
                                            name={
                                              resolved.model.upstreamName || resolved.model.label
                                            }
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

            {/* TAB 4: WALLET, ANALYTICS CHARTS & PAGINATED RECEIPTS */}
            {tab === "billing" ? (
              <div className="flex flex-col gap-3.5">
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

                    {/* 4 KPI Cards */}
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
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

                    {/* Interactive Consumption Analytics Charts */}
                    <BillingAnalyticsCharts
                      analytics={effectiveWallet.analytics}
                      range={analyticsRange}
                      onChangeRange={(nextRange) => {
                        setAnalyticsRange(nextRange);
                      }}
                      loading={pagedLoading}
                      zh={zh}
                      resolveModelLabel={resolveModelLabel}
                      resolveModelSpec={resolveModelSpec}
                    />

                    {/* Paginated Usage Receipts Table */}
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
                        <div className="flex flex-col overflow-visible rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]">
                          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2.5 rounded-t-xl">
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
                            <div className="flex items-center justify-center p-6 text-center text-xs text-[var(--text-muted)]">
                              {t("agentWorkbench.noReceipts")}
                            </div>
                          ) : (
                            <div className="max-h-[380px] overflow-y-auto">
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

                          {/* Pagination Footer with Upward Page Size Dropdown */}
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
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

                              {/* Page-size Custom Dropdown */}
                              <div ref={pageSizeDropdownRef} className="relative">
                                <button
                                  type="button"
                                  aria-haspopup="listbox"
                                  aria-expanded={pageSizeDropdownOpen}
                                  aria-label={zh ? "每页展示条数" : "Rows per page"}
                                  onClick={() => setPageSizeDropdownOpen((v) => !v)}
                                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                                >
                                  <span>
                                    {zh ? `每页 ${receiptsPageSize} 条` : `${receiptsPageSize} / page`}
                                  </span>
                                  <ChevronDown
                                    size={12}
                                    className={`text-[var(--text-muted)] transition-transform duration-150 ${
                                      pageSizeDropdownOpen ? "rotate-180" : ""
                                    }`}
                                    aria-hidden="true"
                                  />
                                </button>

                                {pageSizeDropdownOpen ? (
                                  <div
                                    role="listbox"
                                    aria-label={zh ? "选择每页条数" : "Select page size"}
                                    className="absolute bottom-[calc(100%+4px)] left-0 z-40 min-w-[118px] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-1 shadow-xl"
                                  >
                                    {[10, 20, 50, 100].map((size) => {
                                      const selected = receiptsPageSize === size;
                                      return (
                                        <button
                                          key={size}
                                          type="button"
                                          role="option"
                                          aria-selected={selected}
                                          onClick={() => {
                                            setReceiptsPageSize(size);
                                            setReceiptsPage(1);
                                            setPageSizeDropdownOpen(false);
                                          }}
                                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                                            selected
                                              ? "bg-[var(--action-primary)]/12 font-semibold text-[var(--action-primary)]"
                                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/65 hover:text-[var(--text-primary)]"
                                          }`}
                                        >
                                          <span>{zh ? `${size} 条 / 页` : `${size} rows`}</span>
                                          {selected ? <Check size={12} aria-hidden="true" /> : null}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : null}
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

            {/* TAB 5: APPEARANCE & MOTION */}
            {tab === "appearance" ? (
              <div className="flex flex-col gap-4">
                {/* Theme & Language Row */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* Light / Dark Theme Cards */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "界面主题外观" : "Interface Theme"}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setThemeMode("light");
                          onUpdate({ dark: false });
                        }}
                        className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                          themeMode !== "dark"
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                            : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
                        }`}
                      >
                        <div className="settings-theme-preview-light mb-2 overflow-hidden rounded-lg">
                          <div className="settings-preview-bar flex h-3 items-center gap-1 px-1.5">
                            <span className="h-1.5 w-1.5 rounded-full settings-preview-accent" />
                            <span className="h-1 w-6 rounded bg-current opacity-20" />
                          </div>
                          <div className="grid grid-cols-[1fr_2fr] gap-1 p-1.5">
                            <div className="settings-preview-block h-6 rounded" />
                            <div className="settings-preview-block h-6 rounded" />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-xs font-bold text-[var(--text-primary)]">
                          <span className="inline-flex items-center gap-1.5">
                            <Sun size={12} className="text-[var(--accent-gold)]" aria-hidden="true" />
                            <span>{zh ? "浅色宣纸" : "Light Paper"}</span>
                          </span>
                          {themeMode !== "dark" ? (
                            <Check size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                          ) : null}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setThemeMode("dark");
                          onUpdate({ dark: true });
                        }}
                        className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                          themeMode === "dark"
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                            : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
                        }`}
                      >
                        <div className="settings-theme-preview-dark mb-2 overflow-hidden rounded-lg">
                          <div className="settings-preview-bar flex h-3 items-center gap-1 px-1.5">
                            <span className="h-1.5 w-1.5 rounded-full settings-preview-accent" />
                            <span className="h-1 w-6 rounded bg-current opacity-25" />
                          </div>
                          <div className="grid grid-cols-[1fr_2fr] gap-1 p-1.5">
                            <div className="settings-preview-block h-6 rounded" />
                            <div className="settings-preview-block h-6 rounded" />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-xs font-bold text-[var(--text-primary)]">
                          <span className="inline-flex items-center gap-1.5">
                            <Moon size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                            <span>{zh ? "深邃墨夜" : "Dark Ink"}</span>
                          </span>
                          {themeMode === "dark" ? (
                            <Check size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                          ) : null}
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Language Switcher */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                      <Languages size={13} className="text-[var(--action-primary)]" aria-hidden="true" />
                      <span>{zh ? "界面语言" : "Interface Language"}</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2">
                      {[
                        {
                          code: "zh-CN" as const,
                          lang: "zh" as const,
                          title: "简体中文",
                          desc: "面向中文长篇创作的术语与排版体例",
                        },
                        {
                          code: "en-US" as const,
                          lang: "en" as const,
                          title: "English",
                          desc: "English workspace labels and telemetry",
                        },
                      ].map((item) => {
                        const active = item.lang === "zh" ? zh : !zh;
                        return (
                          <button
                            key={item.code}
                            type="button"
                            onClick={() => {
                              setLocale(item.code);
                              onUpdate({ lang: item.lang });
                            }}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                              active
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/20"
                                : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
                            }`}
                          >
                            <div>
                              <div className="text-xs font-bold text-[var(--text-primary)]">
                                {item.title}
                              </div>
                              <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                                {item.desc}
                              </div>
                            </div>
                            {active ? (
                              <span className="rounded-full bg-[var(--action-primary)]/15 px-2 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                                {zh ? "已选用" : "Active"}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Motion Pack Selector */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "智能体运行动效方案（实时切换）" : "Agent Motion Style"}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {zh ? "影响思维推演、工具执行与派发动画" : "Controls thinking & execution motion"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {MOTION_PACKS.map((pk) => {
                      const active = prefs.animPack === pk.id;
                      return (
                        <button
                          key={pk.id}
                          type="button"
                          className={`flex flex-col gap-2 rounded-xl border p-3 text-left transition-all cursor-pointer ${
                            active
                              ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                              : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
                          }`}
                          onClick={() => onUpdate({ animPack: pk.id })}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <AgentMotionIcon kind="think" pack={pk.id} />
                              <AgentMotionIcon kind="run" pack={pk.id} />
                              <AgentMotionIcon kind="spawn" pack={pk.id} />
                              <span className="text-xs font-bold text-[var(--text-primary)]">
                                {zh ? pk.nameZh : pk.nameEn}
                              </span>
                            </div>
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                active
                                  ? "bg-[var(--action-primary)]/15 text-[var(--action-primary)]"
                                  : "bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                              }`}
                            >
                              {active ? (zh ? "当前" : "Active") : zh ? pk.tagZh : pk.tagEn}
                            </span>
                          </div>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {zh ? pk.descZh : pk.descEn}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Motion Stage Preview */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "实时动效预览舞台" : "Live Motion Preview Stage"}
                    </span>
                    <span className="text-[10.5px] font-medium text-[var(--action-primary)]">
                      {MOTION_PACKS.find((p) => p.id === prefs.animPack)?.[
                        zh ? "nameZh" : "nameEn"
                      ] ?? prefs.animPack}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {[
                      {
                        kind: "think" as const,
                        title: zh ? "深度推演中" : "Reasoning",
                        sub: zh ? "上下文锚定与情节推算" : "Context synthesis",
                      },
                      {
                        kind: "run" as const,
                        title: zh ? "工具执行中" : "Tool Calling",
                        sub: zh ? "写入设定账本与章纲" : "Updating canon & outline",
                      },
                      {
                        kind: "spawn" as const,
                        title: zh ? "派发子代理" : "Delegating",
                        sub: zh ? "长篇主笔并行起草正文" : "Parallel drafting worker",
                      },
                    ].map((stage) => (
                      <div
                        key={stage.kind}
                        className="flex items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5"
                      >
                        <AgentMotionIcon kind={stage.kind} pack={prefs.animPack} />
                        <div className="min-w-0">
                          <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                            {stage.title}
                          </div>
                          <div className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                            {stage.sub}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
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
