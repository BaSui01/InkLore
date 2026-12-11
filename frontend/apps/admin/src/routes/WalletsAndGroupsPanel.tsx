/**
 * @inklore/admin-console - 计费分组与用户钱包配额面板 (WalletsAndGroupsPanel)
 * 支持 standalone (用户额度独立页) 与 embedded (计费规则页嵌入) 双模式：
 * - 成员与钱包全量合并视图（未开通成员可一键开通并充值）
 * - 300ms 防抖搜索、状态胶囊、分组筛选、排序、分页与 URL Query 同步
 * - 多选悬浮操作栏（批量充值 / 批量改分组）、快捷冻结/解冻确认、实时余额预览与流水抽屉
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CreditCard,
  Edit3,
  History,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Unlock,
  Users,
  Wallet,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyButton,
  Input,
  isImeComposing,
  Modal,
  SegmentedControl,
  SkeletonTableRows,
  UnifiedPagination,
  useToast,
} from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  BillingGroup,
  PlatformMember,
  UserWallet,
  adjustWallet,
  createBillingGroup,
  listAllBillingGroups,
  listAllWallets,
  updateBillingGroup,
} from "../api/adminApi";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState } from "../components/EmptyState";
import { WalletLedgerDrawer } from "./WalletLedgerDrawer";
import { WalletBatchModal, type BatchTargetItem } from "./WalletBatchModal";
import {
  BILLING_GROUP_CODE_REGEX,
  LOW_BALANCE_THRESHOLD_NANO_USD,
  MAX_WALLET_NOTE_LEN,
  formatNanoUsd,
  formatNanoUsdCnyApprox,
  formatWalletDateTime,
  usdInputToNanoUsd,
} from "../utils/walletFormat";

export type WalletStatusFilter = "all" | "active" | "frozen" | "uninitialized";
export type WalletSortKey =
  | "balance_desc"
  | "balance_asc"
  | "consumed_desc"
  | "updated_desc"
  | "name_asc";

export interface UserQuotaRow {
  userId: string;
  member?: PlatformMember;
  wallet?: UserWallet;
  displayName: string;
  email: string;
  roles: string[];
  walletStatus: "active" | "frozen" | "uninitialized";
  balanceNanoUsd: number;
  totalRechargedNanoUsd: number;
  totalConsumedNanoUsd: number;
  groupCode: string;
  updatedAt: string;
}

export interface WalletsAndGroupsPanelProps {
  members: PlatformMember[];
  onSuccess: (msg: string) => void;
  mode?: "standalone" | "embedded";
  usdToCnyRate?: number;
  externalWallets?: UserWallet[];
  externalGroups?: BillingGroup[];
  externalLoading?: boolean;
  onDataMutated?: () => Promise<void> | void;
  initialFocusUserId?: string;
  initialAction?: "adjust" | "ledger";
  onConsumeInitialIntent?: () => void;
  onOpenStandalonePage?: () => void;
  sectionOrder?: "wallets-first" | "groups-first";
}

const VALID_STATUS_FILTERS: WalletStatusFilter[] = [
  "all",
  "active",
  "frozen",
  "uninitialized",
];
const VALID_SORTS: WalletSortKey[] = [
  "balance_desc",
  "balance_asc",
  "consumed_desc",
  "updated_desc",
  "name_asc",
];

const RECHARGE_PRESETS = [5, 10, 25, 50, 100];
const ADMIN_DEDUCT_PRESETS = [-5, -10];

const SELECT_CONTROL_CLASS =
  "w-full h-9 px-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-canvas))] text-xs text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/25 disabled:opacity-50 transition-all cursor-pointer";
const TOOLBAR_SELECT_CLASS =
  "h-9 px-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-canvas))] text-xs text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/25 transition-all cursor-pointer";

function readInitialQueryState(enabled: boolean): {
  q: string;
  status: WalletStatusFilter;
  group: string;
  sort: WalletSortKey;
  page: number;
} {
  if (!enabled || typeof window === "undefined") {
    return {
      q: "",
      status: "all",
      group: "all",
      sort: "balance_desc",
      page: 1,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const q = params.get("q") || "";
  const rawStatus = params.get("status") as WalletStatusFilter | null;
  const status =
    rawStatus && VALID_STATUS_FILTERS.includes(rawStatus) ? rawStatus : "all";
  const group = params.get("group") || "all";
  const rawSort = params.get("sort") as WalletSortKey | null;
  const sort = rawSort && VALID_SORTS.includes(rawSort) ? rawSort : "balance_desc";
  const parsedPage = Number(params.get("page") || "1");
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.trunc(parsedPage) : 1;
  return { q, status, group, sort, page };
}

export function WalletsAndGroupsPanel({
  members,
  onSuccess,
  mode = "embedded",
  usdToCnyRate,
  externalWallets,
  externalGroups,
  externalLoading,
  onDataMutated,
  initialFocusUserId,
  initialAction,
  onConsumeInitialIntent,
  onOpenStandalonePage,
  sectionOrder = "groups-first",
}: WalletsAndGroupsPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const isStandalone = mode === "standalone";
  const usesExternalData =
    externalWallets !== undefined && externalGroups !== undefined;

  const [internalLoading, setInternalLoading] = useState(!usesExternalData);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [internalGroups, setInternalGroups] = useState<BillingGroup[]>([]);
  const [internalWallets, setInternalWallets] = useState<UserWallet[]>([]);

  const groups = usesExternalData ? externalGroups : internalGroups;
  const wallets = usesExternalData ? externalWallets : internalWallets;
  const loading = usesExternalData ? Boolean(externalLoading) : internalLoading;

  // 筛选与分页状态（standalone 支持 URL Query 同步）
  const initialQuery = useMemo(
    () => readInitialQueryState(isStandalone),
    [isStandalone]
  );
  const [searchInput, setSearchInput] = useState(initialQuery.q);
  const [debouncedSearch, setDebouncedSearch] = useState(initialQuery.q);
  const [statusFilter, setStatusFilter] = useState<WalletStatusFilter>(
    initialQuery.status
  );
  const [groupFilter, setGroupFilter] = useState(initialQuery.group);
  const [sortBy, setSortBy] = useState<WalletSortKey>(initialQuery.sort);
  const [page, setPage] = useState(initialQuery.page);
  const [pageSize, setPageSize] = useState(20);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 多选状态（standalone 模式）
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [batchModalMode, setBatchModalMode] = useState<"topup" | "group" | null>(
    null
  );

  // Billing Group modal state
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<BillingGroup | null>(null);
  const [groupCode, setGroupCode] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupRatio, setGroupRatio] = useState("1.0");
  const [groupPreConsume, setGroupPreConsume] = useState("1.2");
  const [groupIsDefault, setGroupIsDefault] = useState(false);
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [creatingDefaultGroup, setCreatingDefaultGroup] = useState(false);

  // Wallet Adjust modal state
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjustTargetWallet, setAdjustTargetWallet] = useState<UserWallet | null>(
    null
  );
  const [adjustUserId, setAdjustUserId] = useState("");
  const [adjustTxKind, setAdjustTxKind] = useState<"recharge" | "admin_adjust">(
    "recharge"
  );
  const [adjustUsdInput, setAdjustUsdInput] = useState("");
  const [adjustGroupCode, setAdjustGroupCode] = useState("");
  const [adjustStatus, setAdjustStatus] = useState<"active" | "frozen">("active");
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);

  // Freeze / Unfreeze confirm state
  const [freezeConfirmRow, setFreezeConfirmRow] = useState<UserQuotaRow | null>(
    null
  );
  const [freezing, setFreezing] = useState(false);

  // Wallet Transactions Ledger drawer state
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerUserId, setLedgerUserId] = useState("");

  // 300ms 搜索防抖
  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 300);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [searchInput]);

  // URL Query 双向同步与脏参数清洗（standalone 模式）
  useEffect(() => {
    if (!isStandalone || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    // 保留一次性 intent 参数以外的筛选参数
    const setOrDelete = (key: string, val: string, defaultVal: string) => {
      if (!val || val === defaultVal) {
        params.delete(key);
      } else {
        params.set(key, val);
      }
    };
    setOrDelete("q", debouncedSearch, "");
    setOrDelete("status", statusFilter, "all");
    setOrDelete("group", groupFilter, "all");
    setOrDelete("sort", sortBy, "balance_desc");
    setOrDelete("page", String(page), "1");

    const qs = params.toString();
    const nextUrl = window.location.pathname + (qs ? `?${qs}` : "");
    if (window.location.pathname + window.location.search !== nextUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [isStandalone, debouncedSearch, statusFilter, groupFilter, sortBy, page]);

  const loadBillingData = useCallback(async () => {
    if (usesExternalData) {
      if (onDataMutated) {
        await onDataMutated();
      }
      return;
    }
    setInternalLoading(true);
    setLoadError(null);
    try {
      const [groupsList, walletsList] = await Promise.all([
        listAllBillingGroups(),
        listAllWallets(),
      ]);
      setInternalGroups(groupsList || []);
      setInternalWallets(walletsList || []);
    } catch (err: unknown) {
      setLoadError(safeErrorText(err, t));
    } finally {
      setInternalLoading(false);
    }
  }, [usesExternalData, onDataMutated, t]);

  useEffect(() => {
    if (!usesExternalData) {
      void loadBillingData();
    }
  }, [usesExternalData, loadBillingData]);

  const memberByUserId = useMemo(() => {
    const map = new Map<string, PlatformMember>();
    members.forEach((m) => map.set(m.user_id, m));
    return map;
  }, [members]);

  const walletByUserId = useMemo(() => {
    const map = new Map<string, UserWallet>();
    wallets.forEach((w) => map.set(w.user_id, w));
    return map;
  }, [wallets]);

  const groupByCode = useMemo(() => {
    const map = new Map<string, BillingGroup>();
    groups.forEach((g) => map.set(g.code, g));
    return map;
  }, [groups]);

  const defaultGroup = useMemo(
    () => groups.find((g) => g.is_default) || groups[0],
    [groups]
  );

  // 分组绑定人数统计
  const groupMemberCounts = useMemo(() => {
    const counts = new Map<string, number>();
    wallets.forEach((w) => {
      counts.set(w.group_code, (counts.get(w.group_code) || 0) + 1);
    });
    return counts;
  }, [wallets]);

  // 合并租户成员与钱包记录，确保未开通钱包成员也完整呈现
  const mergedRows = useMemo<UserQuotaRow[]>(() => {
    const seen = new Set<string>();
    const list: UserQuotaRow[] = [];

    for (const m of members) {
      seen.add(m.user_id);
      const w = walletByUserId.get(m.user_id);
      list.push({
        userId: m.user_id,
        member: m,
        wallet: w,
        displayName: m.display_name || m.email || m.user_id,
        email: m.email || "",
        roles: m.roles || [],
        walletStatus: w ? w.status : "uninitialized",
        balanceNanoUsd: w ? w.balance_nano_usd : 0,
        totalRechargedNanoUsd: w ? w.total_recharged_nano_usd : 0,
        totalConsumedNanoUsd: w ? w.total_consumed_nano_usd : 0,
        groupCode: w ? w.group_code : "",
        updatedAt: w ? w.updated_at : m.updated_at || m.created_at,
      });
    }

    for (const w of wallets) {
      if (seen.has(w.user_id)) continue;
      list.push({
        userId: w.user_id,
        wallet: w,
        displayName: w.user_id,
        email: "",
        roles: [],
        walletStatus: w.status,
        balanceNanoUsd: w.balance_nano_usd,
        totalRechargedNanoUsd: w.total_recharged_nano_usd,
        totalConsumedNanoUsd: w.total_consumed_nano_usd,
        groupCode: w.group_code,
        updatedAt: w.updated_at,
      });
    }

    return list;
  }, [members, wallets, walletByUserId]);

  // 过滤 + 排序
  const filteredRows = useMemo(() => {
    const q = debouncedSearch.toLowerCase();
    const filtered = mergedRows.filter((row) => {
      if (q) {
        const hit =
          row.displayName.toLowerCase().includes(q) ||
          row.email.toLowerCase().includes(q) ||
          row.userId.toLowerCase().includes(q) ||
          row.groupCode.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (statusFilter !== "all" && row.walletStatus !== statusFilter) {
        return false;
      }
      if (groupFilter !== "all" && row.groupCode !== groupFilter) {
        return false;
      }
      return true;
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case "balance_desc":
          if (a.walletStatus === "uninitialized" && b.walletStatus !== "uninitialized") return 1;
          if (b.walletStatus === "uninitialized" && a.walletStatus !== "uninitialized") return -1;
          return b.balanceNanoUsd - a.balanceNanoUsd;
        case "balance_asc":
          if (a.walletStatus === "uninitialized" && b.walletStatus !== "uninitialized") return 1;
          if (b.walletStatus === "uninitialized" && a.walletStatus !== "uninitialized") return -1;
          return a.balanceNanoUsd - b.balanceNanoUsd;
        case "consumed_desc":
          return b.totalConsumedNanoUsd - a.totalConsumedNanoUsd;
        case "updated_desc":
          return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
        case "name_asc":
          return a.displayName.localeCompare(b.displayName);
        default:
          return 0;
      }
    });
    return sorted;
  }, [mergedRows, debouncedSearch, statusFilter, groupFilter, sortBy]);

  useEffect(() => {
    const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [filteredRows.length, pageSize, page]);

  const paginatedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, page, pageSize]);

  // 清除已不存在于当前数据的选中项
  useEffect(() => {
    if (selectedUserIds.length === 0) return;
    const validSet = new Set(mergedRows.map((r) => r.userId));
    const next = selectedUserIds.filter((id) => validSet.has(id));
    if (next.length !== selectedUserIds.length) {
      setSelectedUserIds(next);
    }
  }, [mergedRows, selectedUserIds]);

  const selectedSet = useMemo(() => new Set(selectedUserIds), [selectedUserIds]);

  const allPageSelected =
    paginatedRows.length > 0 &&
    paginatedRows.every((r) => selectedSet.has(r.userId));

  const toggleSelectPage = () => {
    if (allPageSelected) {
      const pageIds = new Set(paginatedRows.map((r) => r.userId));
      setSelectedUserIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      const merged = new Set(selectedUserIds);
      paginatedRows.forEach((r) => merged.add(r.userId));
      setSelectedUserIds(Array.from(merged));
    }
  };

  const toggleSelectRow = (userId: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const batchTargets = useMemo<BatchTargetItem[]>(() => {
    return selectedUserIds.map((userId) => ({
      userId,
      member: memberByUserId.get(userId),
      wallet: walletByUserId.get(userId),
    }));
  }, [selectedUserIds, memberByUserId, walletByUserId]);

  // 计费分组弹窗操作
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
    if (!BILLING_GROUP_CODE_REGEX.test(code) || code.length > 64) {
      setGroupError(t("admin.billing.err_group_code_format"));
      return;
    }
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1000) {
      setGroupError(t("admin.billing.err_group_ratio_range"));
      return;
    }
    if (!Number.isFinite(preConsume) || preConsume < 1.0 || preConsume > 100) {
      setGroupError(t("admin.billing.err_pre_consume_range"));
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

  // 打开调账弹窗（按 userId 或 wallet 初始化，且切换目标用户时自动同步）
  const applyTargetUserToModal = useCallback(
    (userId: string) => {
      const existing = userId ? walletByUserId.get(userId) || null : null;
      const fallbackGroup = defaultGroup?.code || "";
      setAdjustUserId(userId);
      setAdjustTargetWallet(existing);
      setAdjustGroupCode(existing?.group_code || fallbackGroup);
      setAdjustStatus(existing?.status || "active");
    },
    [walletByUserId, defaultGroup]
  );

  const openAdjustModal = useCallback(
    (wallet: UserWallet | null, preferredUserId?: string) => {
      const targetUserId =
        wallet?.user_id ||
        preferredUserId ||
        members[0]?.user_id ||
        "";
      const existing =
        wallet || (targetUserId ? walletByUserId.get(targetUserId) || null : null);
      const fallbackGroup = defaultGroup?.code || "";

      setAdjustTargetWallet(existing);
      setAdjustUserId(targetUserId);
      setAdjustTxKind("recharge");
      setAdjustUsdInput("");
      setAdjustGroupCode(existing?.group_code || fallbackGroup);
      setAdjustStatus(existing?.status || "active");
      setAdjustNote("");
      setAdjustError(null);
      setAdjustModalOpen(true);
    },
    [members, walletByUserId, defaultGroup]
  );

  const openLedgerForUser = useCallback((userId: string) => {
    setLedgerUserId(userId);
    setLedgerOpen(true);
  }, []);

  // 处理外部跳转意图（如 /quotas?user_id=xxx&action=adjust）
  const consumedIntentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialFocusUserId || loading) return;
    const intentKey = `${initialFocusUserId}:${initialAction || ""}`;
    if (consumedIntentRef.current === intentKey) return;

    const targetMember = memberByUserId.get(initialFocusUserId);
    const targetWallet = walletByUserId.get(initialFocusUserId) || null;
    if (!targetMember && !targetWallet) return;

    consumedIntentRef.current = intentKey;
    if (initialAction === "ledger") {
      openLedgerForUser(initialFocusUserId);
    } else if (initialAction === "adjust") {
      openAdjustModal(targetWallet, initialFocusUserId);
    } else {
      setSearchInput(targetMember?.email || initialFocusUserId);
      setDebouncedSearch(targetMember?.email || initialFocusUserId);
    }
    onConsumeInitialIntent?.();
  }, [
    initialFocusUserId,
    initialAction,
    loading,
    memberByUserId,
    walletByUserId,
    openAdjustModal,
    openLedgerForUser,
    onConsumeInitialIntent,
  ]);

  // 实时变动预览计算
  const adjustPreview = useMemo(() => {
    const currentNano = adjustTargetWallet?.balance_nano_usd ?? 0;
    const deltaNano = usdInputToNanoUsd(adjustUsdInput);
    if (deltaNano === null) {
      return { validNumber: false, currentNano, deltaNano: 0, afterNano: currentNano };
    }
    return {
      validNumber: true,
      currentNano,
      deltaNano,
      afterNano: currentNano + deltaNano,
    };
  }, [adjustTargetWallet, adjustUsdInput]);

  const handleQuickCreateDefaultGroup = async () => {
    setCreatingDefaultGroup(true);
    setAdjustError(null);
    setLoadError(null);
    try {
      const created = await createBillingGroup({
        code: "default",
        name: t("admin.billing.group_option_default"),
        group_ratio: 1.0,
        pre_consume_multiplier: 1.0,
        is_default: true,
      });
      setAdjustGroupCode(created.code);
      const msg = t("admin.billing.default_group_created");
      onSuccess(msg);
      toast.success(msg);
      await loadBillingData();
    } catch (err: unknown) {
      const errText = safeErrorText(err, t);
      if (adjustModalOpen) {
        setAdjustError(errText);
      } else {
        setLoadError(errText);
      }
      toast.error(errText);
    } finally {
      setCreatingDefaultGroup(false);
    }
  };

  const handleSubmitAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustUserId) {
      setAdjustError(t("admin.billing.err_wallet_user_required"));
      return;
    }
    const deltaNanoUsd = usdInputToNanoUsd(adjustUsdInput);
    if (deltaNanoUsd === null) {
      setAdjustError(t("admin.billing.err_wallet_amount_invalid"));
      return;
    }
    if (adjustTxKind === "recharge" && deltaNanoUsd <= 0) {
      setAdjustError(t("admin.billing.err_recharge_positive"));
      return;
    }
    if (adjustNote.trim().length > MAX_WALLET_NOTE_LEN) {
      setAdjustError(t("admin.billing.err_note_too_long"));
      return;
    }
    const currentNano = adjustTargetWallet?.balance_nano_usd ?? 0;
    if (currentNano + deltaNanoUsd < 0) {
      setAdjustError(t("admin.billing.err_balance_negative"));
      return;
    }
    const hasDefaultGroup = groups.some((g) => g.is_default);
    if (!adjustTargetWallet && groups.length > 0 && !adjustGroupCode && !hasDefaultGroup) {
      setAdjustError(t("admin.billing.warn_no_default_group"));
      return;
    }

    setAdjustSaving(true);
    setAdjustError(null);
    try {
      let effectiveGroupCode = adjustGroupCode;
      if (!adjustTargetWallet && groups.length === 0 && !effectiveGroupCode) {
        try {
          const created = await createBillingGroup({
            code: "default",
            name: t("admin.billing.group_option_default"),
            group_ratio: 1.0,
            pre_consume_multiplier: 1.0,
            is_default: true,
          });
          effectiveGroupCode = created.code;
        } catch {
          // 若后端已自动建组或并发已创建，忽略冲突继续执行 adjustWallet
        }
      }

      await adjustWallet(adjustUserId, {
        delta_nano_usd: deltaNanoUsd,
        tx_kind: adjustTxKind,
        ...(effectiveGroupCode ? { group_code: effectiveGroupCode } : {}),
        status: adjustStatus,
        note: adjustNote.trim(),
        ...(adjustTargetWallet
          ? { expected_revision: adjustTargetWallet.revision }
          : {}),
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

  // 快捷冻结 / 解冻确认执行
  const handleConfirmFreezeToggle = async () => {
    if (!freezeConfirmRow || !freezeConfirmRow.wallet) return;
    const targetStatus: "active" | "frozen" =
      freezeConfirmRow.wallet.status === "active" ? "frozen" : "active";
    setFreezing(true);
    try {
      await adjustWallet(freezeConfirmRow.userId, {
        delta_nano_usd: 0,
        tx_kind: "admin_adjust",
        status: targetStatus,
        note:
          targetStatus === "frozen"
            ? t("admin.billing.quick_freeze_note")
            : t("admin.billing.quick_unfreeze_note"),
        expected_revision: freezeConfirmRow.wallet.revision,
      });
      setFreezeConfirmRow(null);
      const msg = t("common.success");
      onSuccess(msg);
      toast.success(msg);
      await loadBillingData();
    } catch (err: unknown) {
      toast.error(safeErrorText(err, t));
    } finally {
      setFreezing(false);
    }
  };

  const resetAllFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setStatusFilter("all");
    setGroupFilter("all");
    setSortBy("balance_desc");
    setPage(1);
  };

  const hasActiveFilters =
    Boolean(debouncedSearch) ||
    statusFilter !== "all" ||
    groupFilter !== "all";

  // 计费分组区（卡片网格）
  const billingGroupsSection = (
    <div className="admin-glass-surface rounded-2xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
          <Users className="w-4 h-4 text-[var(--action-primary)]" />
          <span>{t("admin.billing.groups_title")}</span>
          <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
            {groups.length}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          {!usesExternalData && (
            <Button
              size="sm"
              variant="outline"
              icon={
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
                />
              }
              onClick={() => void loadBillingData()}
            >
              {t("common.refresh")}
            </Button>
          )}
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

      <div className="p-4 sm:p-5">
        {groups.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)] space-y-3">
            <p>{loading ? t("common.loading") : t("admin.billing.groups_empty")}</p>
            {!loading && (
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Sparkles className="w-3.5 h-3.5" />}
                  loading={creatingDefaultGroup}
                  onClick={() => void handleQuickCreateDefaultGroup()}
                >
                  {t("admin.billing.quick_create_default_group")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={openCreateGroupModal}
                >
                  {t("admin.billing.add_group_btn")}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 tabular-nums">
            {groups.map((g) => {
              const isSelected = groupFilter === g.code;
              const memberCount = groupMemberCounts.get(g.code) || 0;
              return (
                <div
                  key={g.id}
                  onClick={() => {
                    setGroupFilter((prev) => (prev === g.code ? "all" : g.code));
                    setPage(1);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setGroupFilter((prev) => (prev === g.code ? "all" : g.code));
                      setPage(1);
                    }
                  }}
                  className={`p-4 rounded-xl border text-left transition-all duration-150 cursor-pointer flex flex-col justify-between gap-3 ${
                    isSelected
                      ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/45 shadow-[var(--accent-glow)]"
                      : "bg-[var(--bg-paper)] border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]/60"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-xs font-bold text-[var(--text-primary)]">
                          {g.code}
                        </span>
                        {g.is_default && (
                          <Badge variant="success" size="sm">
                            {t("admin.billing.default_badge")}
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                        {g.name}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 shrink-0"
                      icon={<Edit3 className="w-3.5 h-3.5" />}
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditGroupModal(g);
                      }}
                    >
                      {t("common.edit")}
                    </Button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-subtle)] text-[11px]">
                    <div>
                      <span className="text-[var(--text-muted)] block">
                        {t("admin.billing.group_ratio")}
                      </span>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {g.group_ratio.toFixed(4)}x
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--text-muted)] block">
                        {t("admin.billing.pre_consume_multiplier")}
                      </span>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {g.pre_consume_multiplier.toFixed(2)}x
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono">
                    <span>{t("admin.billing.group_members_count", memberCount)}</span>
                    {isSelected && (
                      <span className="text-[var(--action-primary)] font-sans font-medium">
                        {t("admin.components.reset_filters")}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  // 用户钱包配额列表区
  const walletsSection = (
    <div className="admin-glass-surface rounded-2xl overflow-hidden">
      {/* 标题栏 */}
      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-2.5">
        <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
          <Wallet className="w-4 h-4 text-[var(--status-success)]" />
          <span>{t("admin.billing.wallets_title")}</span>
          <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
            {filteredRows.length}/{mergedRows.length}
          </Badge>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {!isStandalone && onOpenStandalonePage && (
            <Button
              size="sm"
              variant="outline"
              icon={<ArrowUpRight className="w-3.5 h-3.5" />}
              onClick={onOpenStandalonePage}
            >
              {t("admin.billing.open_quotas_page")}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            icon={<CreditCard className="w-3.5 h-3.5" />}
            onClick={() => openAdjustModal(null)}
          >
            {t("admin.billing.wallet_adjust_btn")}
          </Button>
        </div>
      </div>

      {/* 筛选与排序工具栏 */}
      <div className="px-5 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">
          {/* 300ms 防抖搜索框 */}
          <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || isImeComposing(e)) return;
                if (e.key === "Enter") {
                  if (debounceTimerRef.current) {
                    clearTimeout(debounceTimerRef.current);
                  }
                  setDebouncedSearch(searchInput.trim());
                  setPage(1);
                }
              }}
              placeholder={t("admin.billing.search_placeholder")}
              aria-label={t("admin.billing.search_placeholder")}
              className="w-full h-9 pl-8 pr-8 rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-canvas))] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--action-primary)]"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput("");
                  setDebouncedSearch("");
                  setPage(1);
                }}
                aria-label={t("ui.clearAll")}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* 状态分段胶囊 */}
          <SegmentedControl<WalletStatusFilter>
            size="sm"
            value={statusFilter}
            onChange={(val) => {
              setStatusFilter(val);
              setPage(1);
            }}
            ariaLabel={t("admin.users.col_status")}
            options={[
              { value: "all", label: t("admin.billing.status_all") },
              { value: "active", label: t("admin.billing.status_active") },
              { value: "frozen", label: t("admin.billing.status_frozen") },
              { value: "uninitialized", label: t("admin.billing.status_uninitialized") },
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* 计费分组下拉筛选 */}
          <select
            value={groupFilter}
            onChange={(e) => {
              setGroupFilter(e.target.value);
              setPage(1);
            }}
            aria-label={t("admin.billing.group_code")}
            className={TOOLBAR_SELECT_CLASS}
          >
            <option value="all">{t("admin.billing.filter_group_all")}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.code}>
                {g.name} ({g.code} · {groupMemberCounts.get(g.code) || 0})
              </option>
            ))}
          </select>

          {/* 排序 */}
          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value as WalletSortKey);
              setPage(1);
            }}
            aria-label={t("admin.billing.sort_label")}
            className={TOOLBAR_SELECT_CLASS}
          >
            <option value="balance_desc">{t("admin.billing.sort_balance_desc")}</option>
            <option value="balance_asc">{t("admin.billing.sort_balance_asc")}</option>
            <option value="consumed_desc">{t("admin.billing.sort_consumed_desc")}</option>
            <option value="updated_desc">{t("admin.billing.sort_updated_desc")}</option>
            <option value="name_asc">{t("admin.billing.sort_name_asc")}</option>
          </select>

          {hasActiveFilters && (
            <Button size="sm" variant="ghost" onClick={resetAllFilters}>
              {t("admin.components.reset_filters")}
            </Button>
          )}
        </div>
      </div>

      {/* 移动端卡片视图 (< 640px) */}
      <div className="sm:hidden p-4 space-y-3">
        {loading && mergedRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            {t("common.loading")}
          </div>
        ) : paginatedRows.length === 0 ? (
          <EmptyState
            icon={<Wallet className="w-5 h-5 text-[var(--action-primary)]" />}
            title={t("admin.components.empty_title")}
            description={t("admin.components.empty_desc")}
          />
        ) : (
          paginatedRows.map((row) => {
            const isUninitialized = row.walletStatus === "uninitialized";
            const isFrozen = row.walletStatus === "frozen";
            const isLowBalance =
              !isUninitialized &&
              !isFrozen &&
              row.balanceNanoUsd < LOW_BALANCE_THRESHOLD_NANO_USD;
            const cnyApprox = !isUninitialized
              ? formatNanoUsdCnyApprox(row.balanceNanoUsd, usdToCnyRate)
              : null;

            return (
              <div
                key={row.userId}
                className="p-4 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] space-y-3 tabular-nums"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isStandalone && (
                      <input
                        type="checkbox"
                        checked={selectedSet.has(row.userId)}
                        onChange={() => toggleSelectRow(row.userId)}
                        aria-label={row.displayName}
                        className="rounded accent-[var(--action-primary)] h-4 w-4 shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-[var(--text-primary)] truncate">
                        {row.displayName}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                        {row.email || row.userId}
                      </div>
                    </div>
                  </div>
                  <StatusBadge
                    status={
                      isUninitialized
                        ? "disabled"
                        : isFrozen
                        ? "open"
                        : "active"
                    }
                    label={
                      isUninitialized
                        ? t("admin.billing.status_uninitialized")
                        : isFrozen
                        ? t("admin.billing.status_frozen")
                        : t("admin.billing.status_active")
                    }
                  />
                </div>

                {isUninitialized ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    {t("admin.billing.uninitialized_hint")}
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2 text-xs pt-1">
                    <div>
                      <span className="text-[10px] text-[var(--text-muted)] block">
                        {t("admin.billing.wallet_balance_usd")}
                      </span>
                      <span
                        className={`font-mono font-bold ${
                          isLowBalance
                            ? "text-[var(--status-warning)]"
                            : "text-[var(--status-success)]"
                        }`}
                      >
                        {formatNanoUsd(row.balanceNanoUsd)}
                      </span>
                      {cnyApprox && (
                        <span className="block text-[10px] font-mono text-[var(--text-muted)]">
                          {cnyApprox}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-[10px] text-[var(--text-muted)] block">
                        {t("admin.billing.wallet_recharged_usd")}
                      </span>
                      <span className="font-mono text-[var(--text-primary)]">
                        {formatNanoUsd(row.totalRechargedNanoUsd)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[var(--text-muted)] block">
                        {t("admin.billing.wallet_consumed_usd")}
                      </span>
                      <span className="font-mono text-[var(--text-secondary)]">
                        {formatNanoUsd(row.totalConsumedNanoUsd)}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  {row.groupCode ? (
                    <Badge variant="secondary" size="sm" className="font-mono">
                      {row.groupCode}
                    </Badge>
                  ) : (
                    <span className="text-[11px] text-[var(--text-muted)]">-</span>
                  )}
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant={isUninitialized ? "primary" : "outline"}
                      icon={<CreditCard className="w-3.5 h-3.5" />}
                      onClick={() =>
                        openAdjustModal(row.wallet || null, row.userId)
                      }
                    >
                      {isUninitialized
                        ? t("admin.billing.action_init_topup")
                        : t("admin.billing.wallet_adjust_action")}
                    </Button>
                    {!isUninitialized && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<History className="w-3.5 h-3.5" />}
                        onClick={() => openLedgerForUser(row.userId)}
                      >
                        {t("admin.billing.wallet_ledger_action")}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 桌面端高密度数据表格 (>= 640px) */}
      <div className="hidden sm:block overflow-x-auto">
        <table className="admin-table w-full min-w-[920px] text-xs text-left">
          <thead>
            <tr>
              {isStandalone && (
                <th scope="col" className="w-10 p-3.5">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleSelectPage}
                    aria-label={t("admin.billing.select_all_page")}
                    className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 cursor-pointer"
                  />
                </th>
              )}
              <th scope="col" className="p-3.5">{t("admin.users.col_user")}</th>
              <th scope="col" className="p-3.5">{t("admin.billing.group_code")}</th>
              <th scope="col" className="p-3.5">{t("admin.billing.wallet_balance_usd")}</th>
              <th scope="col" className="p-3.5">{t("admin.billing.wallet_recharged_usd")}</th>
              <th scope="col" className="p-3.5">{t("admin.billing.wallet_consumed_usd")}</th>
              <th scope="col" className="p-3.5">{t("admin.users.col_status")}</th>
              <th scope="col" className="p-3.5 !text-right">{t("admin.users.col_actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
            {loading && mergedRows.length === 0 ? (
              <SkeletonTableRows rows={5} columns={isStandalone ? 8 : 7} />
            ) : paginatedRows.length === 0 ? (
              <tr>
                <td
                  colSpan={isStandalone ? 8 : 7}
                  className="p-10 text-center text-[var(--text-muted)]"
                >
                  {t("admin.billing.wallets_empty")}
                </td>
              </tr>
            ) : (
              paginatedRows.map((row) => {
                const isUninitialized = row.walletStatus === "uninitialized";
                const isFrozen = row.walletStatus === "frozen";
                const isLowBalance =
                  !isUninitialized &&
                  !isFrozen &&
                  row.balanceNanoUsd < LOW_BALANCE_THRESHOLD_NANO_USD;
                const grp = row.groupCode
                  ? groupByCode.get(row.groupCode)
                  : undefined;
                const cnyApprox = !isUninitialized
                  ? formatNanoUsdCnyApprox(row.balanceNanoUsd, usdToCnyRate)
                  : null;
                const totalFlow =
                  row.balanceNanoUsd + row.totalConsumedNanoUsd;
                const remainingRatio =
                  totalFlow > 0
                    ? Math.max(
                        4,
                        Math.min(100, Math.round((row.balanceNanoUsd / totalFlow) * 100))
                      )
                    : 0;

                return (
                  <tr key={row.userId}>
                    {isStandalone && (
                      <td className="p-3.5">
                        <input
                          type="checkbox"
                          checked={selectedSet.has(row.userId)}
                          onChange={() => toggleSelectRow(row.userId)}
                          aria-label={row.displayName}
                          className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 cursor-pointer"
                        />
                      </td>
                    )}
                    <td className="p-3.5">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-[var(--action-primary)]/12 border border-[var(--action-primary)]/20 text-[var(--action-primary)] font-bold text-xs flex items-center justify-center shrink-0">
                          {row.displayName.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5 flex-wrap">
                            <span className="truncate max-w-[180px]">
                              {row.displayName}
                            </span>
                            {row.roles.includes("creator") && (
                              <Badge variant="info" size="sm" className="text-[10px] py-0 px-1.5">
                                {t("admin.users.role_creator")}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-1 text-[10px] font-mono text-[var(--text-muted)]">
                            <span className="truncate max-w-[210px]">
                              {row.email
                                ? `${row.email} · ${row.userId}`
                                : row.userId}
                            </span>
                            <CopyButton
                              text={row.userId}
                              size="icon"
                              variant="ghost"
                              className="h-5 w-5"
                            />
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="p-3.5 font-mono">
                      {row.groupCode ? (
                        <div className="flex flex-col items-start gap-0.5">
                          <Badge variant="secondary" size="sm">
                            {row.groupCode}
                          </Badge>
                          {grp && (
                            <span className="text-[10px] text-[var(--text-muted)]">
                              {grp.name} · {grp.group_ratio.toFixed(2)}x
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[var(--text-muted)]">-</span>
                      )}
                    </td>
                    <td className="p-3.5 font-mono">
                      {isUninitialized ? (
                        <span className="text-[var(--text-muted)] font-sans text-[11px]">
                          -
                        </span>
                      ) : (
                        <div className="space-y-1 min-w-[115px]">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-semibold ${
                                isFrozen
                                  ? "text-[var(--text-muted)]"
                                  : isLowBalance
                                  ? "text-[var(--status-warning)]"
                                  : "text-[var(--status-success)]"
                              }`}
                            >
                              {formatNanoUsd(row.balanceNanoUsd)}
                            </span>
                            {isLowBalance && (
                              <Badge variant="warning" size="sm" className="text-[10px] py-0 px-1">
                                {t("admin.billing.low_balance_badge")}
                              </Badge>
                            )}
                          </div>
                          {cnyApprox && (
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {cnyApprox}
                            </div>
                          )}
                          {totalFlow > 0 && (
                            <div className="w-24 h-1 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  isLowBalance
                                    ? "bg-[var(--status-warning)]"
                                    : "bg-[var(--status-success)]"
                                }`}
                                style={{ width: `${remainingRatio}%` }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="p-3.5 font-mono text-[var(--text-primary)]">
                      {isUninitialized
                        ? "-"
                        : formatNanoUsd(row.totalRechargedNanoUsd)}
                    </td>
                    <td className="p-3.5 font-mono text-[var(--text-secondary)]">
                      {isUninitialized
                        ? "-"
                        : formatNanoUsd(row.totalConsumedNanoUsd)}
                    </td>
                    <td className="p-3.5">
                      <div className="flex flex-col items-start gap-0.5">
                        <StatusBadge
                          status={
                            isUninitialized
                              ? "disabled"
                              : isFrozen
                              ? "open"
                              : "active"
                          }
                          label={
                            isUninitialized
                              ? t("admin.billing.status_uninitialized")
                              : isFrozen
                              ? t("admin.billing.status_frozen")
                              : t("admin.billing.status_active")
                          }
                        />
                        {row.updatedAt && (
                          <span className="text-[10px] font-mono text-[var(--text-muted)]">
                            {formatWalletDateTime(row.updatedAt)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3.5 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant={isUninitialized ? "primary" : "outline"}
                          icon={<CreditCard className="w-3.5 h-3.5" />}
                          onClick={() =>
                            openAdjustModal(row.wallet || null, row.userId)
                          }
                        >
                          {isUninitialized
                            ? t("admin.billing.action_init_topup")
                            : t("admin.billing.wallet_adjust_action")}
                        </Button>
                        {!isUninitialized && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={
                                isFrozen ? (
                                  <Unlock className="w-3.5 h-3.5 text-[var(--status-success)]" />
                                ) : (
                                  <Lock className="w-3.5 h-3.5 text-[var(--status-warning)]" />
                                )
                              }
                              onClick={() => setFreezeConfirmRow(row)}
                              title={
                                isFrozen
                                  ? t("admin.billing.action_unfreeze")
                                  : t("admin.billing.action_freeze")
                              }
                            >
                              {isFrozen
                                ? t("admin.billing.action_unfreeze")
                                : t("admin.billing.action_freeze")}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<History className="w-3.5 h-3.5" />}
                              onClick={() => openLedgerForUser(row.userId)}
                            >
                              {t("admin.billing.wallet_ledger_action")}
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* 统一分页器 */}
      {filteredRows.length > 0 && (
        <UnifiedPagination
          total={filteredRows.length}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(newSize) => {
            setPageSize(newSize);
            setPage(1);
          }}
          pageSizeOptions={[10, 20, 50, 100]}
          className="px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--table-head-bg)]"
        />
      )}
    </div>
  );

  const selectedMemberPreview = adjustUserId
    ? memberByUserId.get(adjustUserId)
    : undefined;
  const adjustCurrentCny = adjustTargetWallet
    ? formatNanoUsdCnyApprox(adjustTargetWallet.balance_nano_usd, usdToCnyRate)
    : null;
  const adjustAfterCny = adjustPreview.validNumber
    ? formatNanoUsdCnyApprox(adjustPreview.afterNano, usdToCnyRate)
    : null;
  const editingGroupUsedCount = editingGroup
    ? groupMemberCounts.get(editingGroup.code) || 0
    : 0;
  const groupCodeLocked = Boolean(editingGroup && editingGroupUsedCount > 0);
  const parsedGroupRatioPreview = Number(groupRatio);
  const parsedPreConsumePreview = Number(groupPreConsume);
  const groupFormulaValid =
    Number.isFinite(parsedGroupRatioPreview) &&
    parsedGroupRatioPreview >= 0 &&
    Number.isFinite(parsedPreConsumePreview) &&
    parsedPreConsumePreview >= 1;

  return (
    <div className="space-y-5">
      {loadError && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium"
        >
          {loadError}
        </div>
      )}

      {sectionOrder === "wallets-first" ? (
        <>
          {walletsSection}
          {billingGroupsSection}
        </>
      ) : (
        <>
          {billingGroupsSection}
          {walletsSection}
        </>
      )}

      {/* 底部居中悬浮批量操作胶囊 (standalone 模式) */}
      {isStandalone && selectedUserIds.length > 0 && (
        <div className="sticky bottom-4 z-30 flex justify-center pointer-events-none">
          <div className="admin-floating-pill pointer-events-auto px-4 py-2 flex items-center gap-2.5 flex-wrap text-xs">
            <span className="font-semibold text-[var(--text-primary)] px-1 tabular-nums">
              {t("admin.billing.batch_selected_count", selectedUserIds.length)}
            </span>
            <span className="h-4 w-px bg-[var(--border-decorative)]" />
            <Button
              size="sm"
              variant="primary"
              icon={<Sparkles className="w-3.5 h-3.5" />}
              onClick={() => setBatchModalMode("topup")}
            >
              {t("admin.billing.batch_topup_btn")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={<Users className="w-3.5 h-3.5" />}
              onClick={() => setBatchModalMode("group")}
            >
              {t("admin.billing.batch_group_btn")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelectedUserIds([])}
            >
              {t("admin.billing.batch_clear_btn")}
            </Button>
          </div>
        </div>
      )}

      {/* Billing Group Create/Edit Modal (严格保留 CI 定位器) */}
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

      {/* Wallet Adjust Modal (严格保留 select 顺序 & 唯一 number input 以兼容 CI) */}
      <Modal
        open={adjustModalOpen}
        onClose={() => !adjustSaving && setAdjustModalOpen(false)}
        title={t("admin.billing.wallet_adjust_title")}
        maxWidth="md"
      >
        <form onSubmit={handleSubmitAdjust} className="space-y-3.5 text-xs">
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
                  onClick={() => void handleQuickCreateDefaultGroup()}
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
              onChange={(e) => applyTargetUserToModal(e.target.value)}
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
              onClick={() => setAdjustModalOpen(false)}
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

      {/* 快捷冻结 / 解冻确认对话框 */}
      {freezeConfirmRow && (
        <ConfirmDialog
          open={Boolean(freezeConfirmRow)}
          onClose={() => !freezing && setFreezeConfirmRow(null)}
          onConfirm={() => void handleConfirmFreezeToggle()}
          loading={freezing}
          variant={
            freezeConfirmRow.walletStatus === "active" ? "danger" : "primary"
          }
          icon={<ShieldAlert className="w-5 h-5" />}
          title={
            freezeConfirmRow.walletStatus === "active"
              ? t("admin.billing.confirm_freeze_title")
              : t("admin.billing.confirm_unfreeze_title")
          }
          description={
            freezeConfirmRow.walletStatus === "active"
              ? t(
                  "admin.billing.confirm_freeze_desc",
                  freezeConfirmRow.displayName
                )
              : t(
                  "admin.billing.confirm_unfreeze_desc",
                  freezeConfirmRow.displayName
                )
          }
          confirmText={
            freezeConfirmRow.walletStatus === "active"
              ? t("admin.billing.action_freeze")
              : t("admin.billing.action_unfreeze")
          }
          cancelText={t("common.cancel")}
        />
      )}

      {/* 批量充值 / 分配分组弹窗 */}
      <WalletBatchModal
        open={Boolean(batchModalMode)}
        mode={batchModalMode || "topup"}
        targets={batchTargets}
        groups={groups}
        onClose={() => setBatchModalMode(null)}
        onSuccess={onSuccess}
        onCompleted={loadBillingData}
      />

      {/* 右侧滑出流水账本抽屉 */}
      <WalletLedgerDrawer
        open={ledgerOpen}
        userId={ledgerUserId}
        member={ledgerUserId ? memberByUserId.get(ledgerUserId) : undefined}
        wallet={ledgerUserId ? walletByUserId.get(ledgerUserId) : undefined}
        usdToCnyRate={usdToCnyRate}
        onClose={() => setLedgerOpen(false)}
        onRequestAdjust={(uid) => {
          const w = walletByUserId.get(uid) || null;
          openAdjustModal(w, uid);
        }}
      />
    </div>
  );
}
