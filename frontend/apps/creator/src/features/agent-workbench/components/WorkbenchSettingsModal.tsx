import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Columns3,
  Cpu,
  CreditCard,
  PenLine,
  RotateCcw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { useI18n } from "@inklore/i18n";
import { ErrorPresenter, ModelBrandIcon, useToast } from "@inklore/ui";
import type {
  CatalogDefinition,
  CatalogWorkflow,
  CreatorWorkspacePreferences,
} from "@inklore/contracts";
import {
  getCreatorWalletSummary,
  type CreatorWalletRange,
  type CreatorWalletSummary,
} from "../../../api/llm";
import { useCreatorSession } from "../../../context/CreatorSessionContext";
import type { ModelCapabilitySpec } from "../types";
import type { PreferenceScopeMode } from "../store/useAgentModelPreferences";
import {
  DEFAULT_WORKBENCH_PREFS,
  EDITOR_FONT_STACKS,
  resolveEffectiveAgentModel,
  type AgentModelOverridePref,
  type EditorAutoSaveSeconds,
  type EditorFontFamily,
  type EditorLetterSpacing,
  type EditorMaxWidth,
  type WorkbenchPrefs,
} from "../store/useWorkbenchPrefs";
import {
  formatTokenCount,
  getThinkingEffortLabel,
  isValidModelTernarySpec,
} from "../utils/modelSpecs";
import { renderAgentRoleIcon } from "../utils/agentMeta";
import { AgentPreferenceCard } from "./AgentPreferenceCard";
import { WorkbenchAccountTab } from "./WorkbenchAccountTab";
import { WorkbenchAppearanceTab } from "./WorkbenchAppearanceTab";
import { WorkbenchWalletTab } from "./WorkbenchWalletTab";
import {
  APPROVAL_OPTIONS,
  uploadCreatorAvatarChunked,
} from "./workbenchSettingsHelpers";

export type WorkbenchSettingsTab =
  | "account"
  | "layout"
  | "editor"
  | "agent"
  | "billing"
  | "appearance";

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
  const { t, locale } = useI18n();
  const toast = useToast();
  const { principal, profile, refreshProfile, updateProfile, logout } = useCreatorSession();

  const [tab, setTab] = useState<WorkbenchSettingsTab>(initialTab);
  const [draftAgentPrefs, setDraftAgentPrefs] = useState<Record<string, AgentModelOverridePref>>(
    () => prefs.agentModelPrefs ?? {}
  );
  const [draftWsPrefs, setDraftWsPrefs] = useState<CreatorWorkspacePreferences>(
    () => workspacePrefs ?? {}
  );
  const [agentDirty, setAgentDirty] = useState(false);

  // Account ("我的") state
  const [accountName, setAccountName] = useState("");
  const [accountAvatar, setAccountAvatar] = useState("");
  const [accountAvatarBroken, setAccountAvatarBroken] = useState(false);
  const [accountDirty, setAccountDirty] = useState(false);
  const [accountUploading, setAccountUploading] = useState(false);
  const [accountUploadPct, setAccountUploadPct] = useState(0);
  const [accountSaving, setAccountSaving] = useState(false);
  const [accountError, setAccountError] = useState<unknown>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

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
  const [approvalDropdownOpen, setApprovalDropdownOpen] = useState(false);
  const [langDropdownOpen, setLangDropdownOpen] = useState(false);
  const pageSizeDropdownRef = useRef<HTMLDivElement>(null);
  const decisionDropdownRef = useRef<HTMLDivElement>(null);
  const approvalDropdownRef = useRef<HTMLDivElement>(null);
  const langDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDraftAgentPrefs(prefs.agentModelPrefs ?? {});
      setDraftWsPrefs(workspacePrefs ?? {});
      setAgentDirty(false);
      setReceiptsPage(1);
      setPageSizeDropdownOpen(false);
      setDecisionDropdownOpen(false);
      setApprovalDropdownOpen(false);
      setLangDropdownOpen(false);
      setAccountDirty(false);
      setAccountError(null);
      setAccountAvatarBroken(false);
      setAccountName(profile?.display_name ?? principal?.display_name ?? "");
      setAccountAvatar(profile?.avatar_url ?? principal?.avatar_url ?? "");
      if (!profile) {
        void refreshProfile().catch(() => {
          // Non-fatal fallback to principal metadata
        });
      }
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (open && !accountDirty) {
      setAccountName(profile?.display_name ?? principal?.display_name ?? "");
      setAccountAvatar(profile?.avatar_url ?? principal?.avatar_url ?? "");
    }
  }, [open, accountDirty, profile, principal]);

  useEffect(() => {
    if (open && !agentDirty) {
      setDraftAgentPrefs(prefs.agentModelPrefs ?? {});
      setDraftWsPrefs(workspacePrefs ?? {});
    }
  }, [open, agentDirty, prefs.agentModelPrefs, workspacePrefs]);

  useEffect(() => {
    if (!open || (tab !== "billing" && tab !== "account")) return;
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
      if (
        approvalDropdownOpen &&
        approvalDropdownRef.current &&
        !approvalDropdownRef.current.contains(target)
      ) {
        setApprovalDropdownOpen(false);
      }
      if (
        langDropdownOpen &&
        langDropdownRef.current &&
        !langDropdownRef.current.contains(target)
      ) {
        setLangDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (
        pageSizeDropdownOpen ||
        decisionDropdownOpen ||
        approvalDropdownOpen ||
        langDropdownOpen
      ) {
        event.stopPropagation();
        setPageSizeDropdownOpen(false);
        setDecisionDropdownOpen(false);
        setApprovalDropdownOpen(false);
        setLangDropdownOpen(false);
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
  }, [
    open,
    onClose,
    pageSizeDropdownOpen,
    decisionDropdownOpen,
    approvalDropdownOpen,
    langDropdownOpen,
  ]);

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
    icon: React.ReactNode;
  }> = [
    {
      id: "account",
      label: zh ? "我的" : "Account",
      icon: <UserRound size={14} aria-hidden="true" />,
    },
    {
      id: "layout",
      label: zh ? "布局与分栏" : "Layout & Panes",
      icon: <Columns3 size={14} aria-hidden="true" />,
    },
    {
      id: "editor",
      label: zh ? "写作与排版" : "Writing & Typography",
      icon: <PenLine size={14} aria-hidden="true" />,
    },
    {
      id: "agent",
      label: zh ? "模型与代理" : "Models & Agent",
      icon: <Cpu size={14} aria-hidden="true" />,
    },
    {
      id: "billing",
      label: t("agentWorkbench.settingsBillingTab"),
      icon: <CreditCard size={14} aria-hidden="true" />,
    },
    {
      id: "appearance",
      label: zh ? "外观与动效" : "Theme & Motion",
      icon: <Sparkles size={14} aria-hidden="true" />,
    },
  ];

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

  const handleAvatarUpload = async (file: File) => {
    if (!file || accountUploading) return;
    setAccountUploading(true);
    setAccountUploadPct(0);
    setAccountError(null);
    try {
      const nextUrl = await uploadCreatorAvatarChunked(file, setAccountUploadPct);
      setAccountAvatar(nextUrl);
      setAccountAvatarBroken(false);
      setAccountDirty(true);
      toast.success(t("home.profile.avatarUploadDone"));
    } catch (err) {
      setAccountError(err);
    } finally {
      setAccountUploading(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (accountSaving) return;
    const trimmedName = accountName.trim();
    const trimmedAvatar = accountAvatar.trim();
    const nameLen = [...trimmedName].length;
    const validAvatar =
      !trimmedAvatar ||
      (trimmedAvatar.startsWith("/") && !trimmedAvatar.startsWith("//")) ||
      /^https?:\/\/\S+$/i.test(trimmedAvatar);
    if (nameLen < 1 || nameLen > 60 || [...trimmedAvatar].length > 500 || !validAvatar) {
      setAccountError(new Error(t("home.profile.validation")));
      return;
    }
    setAccountSaving(true);
    setAccountError(null);
    try {
      const expectedRevision = profile?.revision ?? principal?.user_revision ?? 1;
      await updateProfile({
        display_name: trimmedName,
        avatar_url: trimmedAvatar,
        expected_revision: expectedRevision,
      });
      setAccountDirty(false);
      toast.success(t("home.profile.saved"));
    } catch (err) {
      setAccountError(err);
    } finally {
      setAccountSaving(false);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={zh ? "设置" : "Settings"}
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
              {zh ? "设置" : "Settings"}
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
          <aside className="flex min-h-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3">
            <div className="space-y-1">
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                {zh ? "偏好与账号" : "Preferences"}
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
          </aside>

          {/* Right Pane Content */}
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
            {/* TAB 0: ACCOUNT ("我的") */}
            {tab === "account" ? (
              <WorkbenchAccountTab
                zh={zh}
                accountName={accountName}
                setAccountName={setAccountName}
                accountAvatar={accountAvatar}
                setAccountAvatar={setAccountAvatar}
                accountAvatarBroken={accountAvatarBroken}
                setAccountAvatarBroken={setAccountAvatarBroken}
                accountDirty={accountDirty}
                setAccountDirty={setAccountDirty}
                accountSaving={accountSaving}
                accountUploading={accountUploading}
                accountUploadPct={accountUploadPct}
                accountError={accountError}
                avatarInputRef={avatarInputRef}
                profile={profile}
                principal={principal}
                effectiveWallet={effectiveWallet}
                effectiveWalletLoading={effectiveWalletLoading}
                loggingOut={loggingOut}
                onSaveAccount={handleSaveAccount}
                onAvatarUpload={handleAvatarUpload}
                onOpenBillingTab={() => setTab("billing")}
                onLogout={() => {
                  setLoggingOut(true);
                  void logout()
                    .then(() => onClose())
                    .finally(() => setLoggingOut(false));
                }}
              />
            ) : null}

            {/* TAB 1: LAYOUT */}
            {tab === "layout" ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2.5">
                  <div className="text-xs font-bold text-[var(--text-primary)]">
                    {zh ? "主工作区布局与位置切换" : "Workspace Layout & Swap"}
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
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "栏宽比例精调" : "Column Width Tuning"}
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
                        checked: prefs.navOpen,
                      },
                      {
                        key: "assistantOpen" as const,
                        title: zh ? "展示智能助手栏" : "Show Agent Workbench",
                        checked: prefs.assistantOpen,
                      },
                      {
                        key: "autoCompact" as const,
                        title: zh ? "窄屏自动互斥" : "Auto-Compact Narrow",
                        checked: prefs.autoCompact,
                      },
                    ].map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => onUpdate({ [item.key]: !item.checked })}
                        className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-subtle)]/40 cursor-pointer"
                      >
                        <div className="min-w-0 truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                          {item.title}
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
            {tab === "editor" ? (() => {
              const numericSize = parseFloat(prefs.editorSize) || 16;
              const numericLh = parseFloat(prefs.editorLineHeight) || 2.1;
              return (
                <div className="flex flex-col gap-4">
                  {/* Font Family Specimen Grid */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "正文字体风貌" : "Manuscript Typeface"}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdate({
                            editorFontFamily: DEFAULT_WORKBENCH_PREFS.editorFontFamily,
                            editorSize: DEFAULT_WORKBENCH_PREFS.editorSize,
                            editorLineHeight: DEFAULT_WORKBENCH_PREFS.editorLineHeight,
                            editorLetterSpacing: DEFAULT_WORKBENCH_PREFS.editorLetterSpacing,
                            editorMaxWidth: DEFAULT_WORKBENCH_PREFS.editorMaxWidth,
                            editorIndent: DEFAULT_WORKBENCH_PREFS.editorIndent,
                            editorTypewriterMode: DEFAULT_WORKBENCH_PREFS.editorTypewriterMode,
                            editorShowSelectionBar: DEFAULT_WORKBENCH_PREFS.editorShowSelectionBar,
                            editorAutoSaveSeconds: DEFAULT_WORKBENCH_PREFS.editorAutoSaveSeconds,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text-muted)] transition-colors hover:border-[var(--action-primary)]/40 hover:text-[var(--action-primary)] cursor-pointer"
                      >
                        <RotateCcw size={10} aria-hidden="true" />
                        <span>{zh ? "恢复默认排版" : "Reset Typography"}</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {(
                        [
                          { id: "serif", labelZh: "书卷宋体", labelEn: "Literary Serif" },
                          { id: "sans", labelZh: "现代黑体", labelEn: "Clean Sans" },
                          { id: "kai", labelZh: "雅韵楷体", labelEn: "Editorial Kai" },
                          { id: "mono", labelZh: "审校等宽", labelEn: "Proof Mono" },
                        ] as Array<{ id: EditorFontFamily; labelZh: string; labelEn: string }>
                      ).map((fontOpt) => {
                        const active = prefs.editorFontFamily === fontOpt.id;
                        return (
                          <button
                            key={fontOpt.id}
                            type="button"
                            onClick={() => onUpdate({ editorFontFamily: fontOpt.id })}
                            className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                              active
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/50"
                            }`}
                          >
                            <span
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-sm font-bold text-[var(--text-primary)]"
                              style={{ fontFamily: EDITOR_FONT_STACKS[fontOpt.id] }}
                            >
                              墨
                            </span>
                            <span className="truncate text-xs font-bold">
                              {zh ? fontOpt.labelZh : fontOpt.labelEn}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Font Size + Line Height Sliders & Presets */}
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {zh ? "正文字号" : "Body Font Size"}
                        </span>
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--action-primary)]">
                          {prefs.editorSize}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={13}
                        max={24}
                        step={0.5}
                        value={numericSize}
                        onChange={(e) => onUpdate({ editorSize: `${e.target.value}px` })}
                        aria-label={zh ? "正文字号滑块" : "Font size slider"}
                        className="w-full accent-[var(--action-primary)] cursor-pointer"
                      />
                      <div className="grid grid-cols-4 gap-1.5">
                        {(["14.5px", "16px", "18px", "20px"] as const).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => onUpdate({ editorSize: sz })}
                            className={`rounded-lg border py-1 font-mono text-[10.5px] font-semibold transition-colors cursor-pointer ${
                              prefs.editorSize === sz
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/50"
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {zh ? "段落行距" : "Line Height"}
                        </span>
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--action-primary)]">
                          {prefs.editorLineHeight}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1.5}
                        max={2.6}
                        step={0.05}
                        value={numericLh}
                        onChange={(e) => onUpdate({ editorLineHeight: e.target.value })}
                        aria-label={zh ? "段落行距滑块" : "Line height slider"}
                        className="w-full accent-[var(--action-primary)] cursor-pointer"
                      />
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { value: "1.85", title: zh ? "紧致 1.85×" : "Tight 1.85×" },
                            { value: "2.1", title: zh ? "均衡 2.10×" : "Balanced 2.1×" },
                            { value: "2.35", title: zh ? "宽松 2.35×" : "Airy 2.35×" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => onUpdate({ editorLineHeight: opt.value })}
                            className={`rounded-lg border py-1 font-mono text-[10.5px] font-semibold transition-colors cursor-pointer ${
                              prefs.editorLineHeight === opt.value
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/50"
                            }`}
                          >
                            {opt.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Letter Spacing + Measure Width + Auto-Save */}
                  <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-3">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 space-y-2">
                      <div className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "字距" : "Letter Spacing"}
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { value: "0em", label: zh ? "零" : "0" },
                            { value: "0.02em", label: zh ? "微" : ".02" },
                            { value: "0.04em", label: zh ? "适" : ".04" },
                            { value: "0.06em", label: zh ? "宽" : ".06" },
                          ] as Array<{ value: EditorLetterSpacing; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => onUpdate({ editorLetterSpacing: opt.value })}
                            className={`rounded-lg border py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                              prefs.editorLetterSpacing === opt.value
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 space-y-2">
                      <div className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "版心栏宽" : "Reading Measure"}
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { value: "680px", label: "680" },
                            { value: "760px", label: "760" },
                            { value: "900px", label: "900" },
                            { value: "100%", label: zh ? "铺满" : "Full" },
                          ] as Array<{ value: EditorMaxWidth; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => onUpdate({ editorMaxWidth: opt.value })}
                            className={`rounded-lg border py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                              prefs.editorMaxWidth === opt.value
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 space-y-2">
                      <div className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "自动保存节奏" : "Auto-Save"}
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { value: 3, label: zh ? "3秒" : "3s" },
                            { value: 8, label: zh ? "8秒" : "8s" },
                            { value: 15, label: zh ? "15秒" : "15s" },
                            { value: 0, label: zh ? "手动" : "Manual" },
                          ] as Array<{ value: EditorAutoSaveSeconds; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => onUpdate({ editorAutoSaveSeconds: opt.value })}
                            className={`rounded-lg border py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                              prefs.editorAutoSaveSeconds === opt.value
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Writing Ergonomics Switches */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {[
                      {
                        label: zh ? "段落首行缩进两字符" : "2em paragraph indent",
                        checked: prefs.editorIndent,
                        onToggle: () => onUpdate({ editorIndent: !prefs.editorIndent }),
                      },
                      {
                        label: zh ? "打字机底部留白" : "Typewriter bottom space",
                        checked: prefs.editorTypewriterMode,
                        onToggle: () => onUpdate({ editorTypewriterMode: !prefs.editorTypewriterMode }),
                      },
                      {
                        label: zh ? "选区 AI 快捷浮条" : "Selection AI toolbar",
                        checked: prefs.editorShowSelectionBar,
                        onToggle: () => onUpdate({ editorShowSelectionBar: !prefs.editorShowSelectionBar }),
                      },
                    ].map((sw) => (
                      <button
                        key={sw.label}
                        type="button"
                        role="switch"
                        aria-checked={sw.checked}
                        onClick={sw.onToggle}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-subtle)]/35 cursor-pointer"
                      >
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {sw.label}
                        </span>
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                            sw.checked
                              ? "justify-end bg-[var(--action-primary)]"
                              : "justify-start bg-[var(--border-subtle)]"
                          }`}
                        >
                          <span className="h-4 w-4 rounded-full bg-[var(--action-on-primary)] shadow-2xs" />
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* Live Literary Preview */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="font-bold text-[var(--text-primary)]">
                        {zh ? "实时正文排版预览" : "Live Manuscript Preview"}
                      </span>
                      <span className="font-mono tabular-nums">
                        {prefs.editorSize} · {prefs.editorLineHeight}× · {prefs.editorLetterSpacing} ·{" "}
                        {prefs.editorMaxWidth === "100%" ? (zh ? "铺满" : "Full") : prefs.editorMaxWidth}
                      </span>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-5 py-4 overflow-x-auto">
                      <div
                        className="novel-reading-font mx-auto text-[var(--text-primary)]"
                        style={{
                          fontFamily: EDITOR_FONT_STACKS[prefs.editorFontFamily],
                          fontSize: prefs.editorSize,
                          lineHeight: prefs.editorLineHeight,
                          letterSpacing: prefs.editorLetterSpacing,
                          maxWidth: prefs.editorMaxWidth,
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
                  </div>

                  {/* Inline Chapter Word-Count Policy Editor */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        {zh ? "单章字数规范" : "Chapter Word-Count Policy"}
                      </span>
                      <button
                        type="button"
                        disabled={agentPrefsSaving || Boolean(wordBoundsError)}
                        onClick={() => void handleSaveAgentPrefs()}
                        className="rounded-lg bg-[var(--action-primary)] px-3 py-1 text-[11px] font-semibold text-[var(--action-on-primary)] transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
                      >
                        {agentPrefsSaving
                          ? zh
                            ? "保存中…"
                            : "Saving..."
                          : zh
                            ? "保存字数规范"
                            : "Save Word Policy"}
                      </button>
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
                          className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs tabular-nums text-[var(--text-primary)]"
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
                          className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs tabular-nums text-[var(--text-primary)]"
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
                          className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs tabular-nums text-[var(--text-primary)]"
                        />
                      </label>
                    </div>
                    {wordBoundsError ? (
                      <div className="text-[11px] font-medium text-[var(--status-danger)]">
                        {wordBoundsError}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })() : null}

            {/* TAB 3: MODELS & AGENT */}
            {tab === "agent" ? (
              <div className="flex flex-col gap-4">
                {/* Workspace / Novel Execution Strategy Preferences */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {t("agentWorkbench.prefScopeLabel")}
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
                        {zh ? "AI 审核 / 决策模型" : "AI Review / Decision Model"}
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
                            <span className="truncate">{t("agentWorkbench.prefPlatformDefault")}</span>
                            {!draftWsPrefs.decision_model_id ? (
                              <Check size={13} className="shrink-0" aria-hidden="true" />
                            ) : null}
                          </button>

                          {decisionModels.length > 0 ? (
                            <>
                              <div className="mt-1 border-t border-[var(--border-subtle)] px-2.5 pt-1.5 pb-1 text-[10px] font-bold text-[var(--text-muted)]">
                                {zh ? "判别式决策模型" : "Discriminative Decision Models"}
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
                                {zh ? "通用推理模型" : "General LLM Reviewers"}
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

                    <div ref={approvalDropdownRef} className="relative">
                      <label className="mb-1.5 block text-[11px] font-semibold text-[var(--text-secondary)]">
                        {t("agentWorkbench.prefAutonomyMode")}
                      </label>
                      {(() => {
                        const currentApprovalValue =
                          draftWsPrefs.approval_mode ?? "decision_auto";
                        const selectedApproval =
                          APPROVAL_OPTIONS.find((opt) => opt.value === currentApprovalValue) ??
                          APPROVAL_OPTIONS[0];
                        return (
                          <>
                            <button
                              type="button"
                              disabled={agentPrefsSaving}
                              aria-haspopup="listbox"
                              aria-expanded={approvalDropdownOpen}
                              onClick={() => setApprovalDropdownOpen((v) => !v)}
                              className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 text-left text-xs text-[var(--text-primary)] transition-colors hover:border-[var(--border-control)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-50 cursor-pointer"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                {selectedApproval.value === "decision_auto" ? (
                                  <ShieldCheck
                                    size={14}
                                    className="shrink-0 text-[var(--action-primary)]"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Shield
                                    size={14}
                                    className="shrink-0 text-[var(--text-secondary)]"
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="truncate font-medium">
                                  {t(selectedApproval.labelKey)}
                                </span>
                                {selectedApproval.value === "decision_auto" ? (
                                  <span className="shrink-0 rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                                    {zh ? "推荐" : "Recommended"}
                                  </span>
                                ) : null}
                              </span>
                              <ChevronDown
                                size={13}
                                className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                                  approvalDropdownOpen ? "rotate-180" : ""
                                }`}
                                aria-hidden="true"
                              />
                            </button>

                            {approvalDropdownOpen ? (
                              <div
                                role="listbox"
                                aria-label={t("agentWorkbench.prefAutonomyMode")}
                                className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-1 shadow-xl"
                              >
                                {APPROVAL_OPTIONS.map((opt) => {
                                  const active = currentApprovalValue === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      role="option"
                                      aria-selected={active}
                                      onClick={() => {
                                        updateDraftWsPrefs({ approval_mode: opt.value });
                                        setApprovalDropdownOpen(false);
                                      }}
                                      className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                                        active
                                          ? "bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                                          : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/60"
                                      }`}
                                    >
                                      <span className="flex min-w-0 items-start gap-2">
                                        {opt.value === "decision_auto" ? (
                                          <ShieldCheck
                                            size={13}
                                            className="mt-0.5 shrink-0 text-[var(--action-primary)]"
                                            aria-hidden="true"
                                          />
                                        ) : (
                                          <Shield
                                            size={13}
                                            className="mt-0.5 shrink-0 text-[var(--text-muted)]"
                                            aria-hidden="true"
                                          />
                                        )}
                                        <span className="min-w-0">
                                          <span className="block font-semibold">
                                            {t(opt.labelKey)}
                                          </span>
                                          <span className="mt-0.5 block text-[10.5px] text-[var(--text-muted)]">
                                            {zh ? opt.descZh : opt.descEn}
                                          </span>
                                        </span>
                                      </span>
                                      {active ? (
                                        <Check size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                                      ) : null}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : null}
                          </>
                        );
                      })()}
                    </div>

                    {/* Budget Cap */}
                    <div className="md:col-span-2 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] p-3 space-y-1.5">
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
                      <div className="text-[11.5px] font-bold text-[var(--text-primary)]">
                        {zh ? "单章字数限制与目标" : "Chapter Word-Count Constraints"}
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
                              title={`${preset.min}–${preset.max}`}
                              className={`rounded-md border px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer ${
                                active
                                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                                  : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                              }`}
                            >
                              {preset.label}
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

                  {agentPrefsError != null ? (
                    <div role="alert" className="mt-3">
                      <ErrorPresenter error={agentPrefsError} variant="inline" />
                    </div>
                  ) : null}
                </div>

                {/* Per-Agent Overrides */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4">
                  <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                    <div className="min-w-0 flex items-center gap-2">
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
              <WorkbenchWalletTab
                zh={zh}
                effectiveWallet={effectiveWallet}
                effectiveWalletLoading={effectiveWalletLoading}
                effectiveWalletError={effectiveWalletError}
                pagedLoading={pagedLoading}
                analyticsRange={analyticsRange}
                setAnalyticsRange={setAnalyticsRange}
                receiptsPage={receiptsPage}
                setReceiptsPage={setReceiptsPage}
                receiptsPageSize={receiptsPageSize}
                setReceiptsPageSize={setReceiptsPageSize}
                pageSizeDropdownOpen={pageSizeDropdownOpen}
                setPageSizeDropdownOpen={setPageSizeDropdownOpen}
                pageSizeDropdownRef={pageSizeDropdownRef}
                resolveModelLabel={resolveModelLabel}
                resolveModelSpec={resolveModelSpec}
                onRefreshBilling={handleRefreshBilling}
              />
            ) : null}



            {/* TAB 5: APPEARANCE & MOTION */}
            {tab === "appearance" ? (
              <WorkbenchAppearanceTab
                zh={zh}
                prefs={prefs}
                onUpdate={onUpdate}
                langDropdownOpen={langDropdownOpen}
                setLangDropdownOpen={setLangDropdownOpen}
                langDropdownRef={langDropdownRef}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
};
