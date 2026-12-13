/**
 * @inklore/admin-console - 用户治理与计费规则管理路由 (UserManagementRoute)
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩主题
 * 涵盖租户成员 CRUD (增删改查/角色配置/状态切换/重置密码/会话吊销) 与大模型计费规则/日预算配额
 */

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Users,
  UserPlus,
  RefreshCw,
  KeyRound,
  Ban,
  CheckCircle2,
  Layers,
  Edit2,
  Shield,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  Button,
  Badge,
  Input,
  ConfirmDialog,
  CopyButton,
  SegmentedControl,
  SkeletonCard,
  SkeletonTableRows,
  UnifiedPagination,
  useToast,
} from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { useAdminSession } from "../context/AdminSessionContext";
import { AdminHeader } from "../components/AdminHeader";
import { StatusBadge } from "../components/StatusBadge";
import { AdminNotice } from "../components/AdminNotice";
import { EmptyState } from "../components/EmptyState";
import {
  BillingGroup,
  PlatformMember,
  LlmBudget,
  LlmPricing,
  LlmModel,
  UserWallet,
  fetchAllPlatformMembers,
  updatePlatformMember,
  deletePlatformMember,
  revokeMemberSessions,
  fetchLlmBudget,
  fetchLlmPricings,
  fetchLlmModels,
  listAllWallets,
  listAllBillingGroups,
} from "../api/adminApi";
import { navigateAdmin } from "../navigation";
import { formatNanoUsd } from "../utils/walletFormat";
import { CreateMemberModal, EditMemberModal, ResetPasswordModal } from "./UserManagementModals";
import { BillingRulesPanel } from "./BillingRulesPanel";

export function UserManagementRoute() {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated, snapshot } = useAdminSession();

  // 页面 Tab: users(租户成员) | billing(计费规则与配额)
  const [activeTab, setActiveTab] = useState<"users" | "billing">(() => {
    if (typeof window !== "undefined") {
      const tab = new URLSearchParams(window.location.search).get("tab");
      if (tab === "billing") return "billing";
    }
    return "users";
  });

  // 数据加载状态
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [members, setMembers] = useState<PlatformMember[]>([]);
  const [wallets, setWallets] = useState<UserWallet[]>([]);
  const [billingGroups, setBillingGroups] = useState<BillingGroup[]>([]);
  const [budget, setBudget] = useState<LlmBudget | null>(null);
  const [pricings, setPricings] = useState<LlmPricing[]>([]);
  const [models, setModels] = useState<LlmModel[]>([]);

  // 搜索与过滤
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  // 分页状态
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // 弹窗状态
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<PlatformMember | null>(null);
  const [resetPwdModalOpen, setResetPwdModalOpen] = useState(false);
  const [resetPwdMember, setResetPwdMember] = useState<PlatformMember | null>(null);

  // 确认对话框
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false);
  const [revokeMemberTarget, setRevokeMemberTarget] = useState<PlatformMember | null>(null);
  const [revoking, setRevoking] = useState(false);

  const [disableConfirmOpen, setDisableConfirmOpen] = useState(false);
  const [disableMemberTarget, setDisableMemberTarget] = useState<PlatformMember | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [togglingMemberId, setTogglingMemberId] = useState<string | null>(null);

  // 确认对话框：彻底删除
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteMemberTarget, setDeleteMemberTarget] = useState<PlatformMember | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteMemberError, setDeleteMemberError] = useState<string | null>(null);

  // 成功提示
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [memberList, b, pList, mList, wList, gList] = await Promise.all([
        fetchAllPlatformMembers(),
        fetchLlmBudget(),
        fetchLlmPricings(),
        fetchLlmModels(),
        listAllWallets(),
        listAllBillingGroups(),
      ]);
      setMembers(memberList || []);
      setBudget(b);
      setPricings(pList || []);
      setModels(mList || []);
      setWallets(wList || []);
      setBillingGroups(gList || []);
      setHasLoaded(true);
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      loadData();
    }
  }, [loadData, isAuthenticated]);

  const dismissNotice = useCallback(() => {
    setLoadError(null);
    setActionError(null);
    setActionSuccess(null);
  }, []);

  // 活跃系统管理员与总系统管理员列表（用于防御性编程：必须保留至少一个系统管理员）
  const activeOperators = useMemo(() => {
    return members.filter((m) => m.status === "active" && m.roles.includes("operator"));
  }, [members]);
  const totalOperators = useMemo(() => {
    return members.filter((m) => m.roles.includes("operator"));
  }, [members]);

  const isLastOperator = useCallback(
    (m: PlatformMember) => {
      return (
        m.roles.includes("operator") &&
        (activeOperators.length <= 1 || totalOperators.length <= 1)
      );
    },
    [activeOperators.length, totalOperators.length]
  );

  const walletByUserId = useMemo(() => {
    const map = new Map<string, UserWallet>();
    wallets.forEach((w) => map.set(w.user_id, w));
    return map;
  }, [wallets]);

  const billingGroupByCode = useMemo(() => {
    const map = new Map<string, BillingGroup>();
    billingGroups.forEach((g) => map.set(g.code, g));
    return map;
  }, [billingGroups]);

  // 过滤成员列表
  const filteredMembers = useMemo(() => {
    return members.filter((m) => {
      const q = searchQuery.toLowerCase().trim();
      const matchQuery =
        !q ||
        m.display_name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q);
      const matchRole = roleFilter === "all" || m.roles.includes(roleFilter);
      const matchStatus = statusFilter === "all" || m.status === statusFilter;
      return matchQuery && matchRole && matchStatus;
    });
  }, [members, searchQuery, roleFilter, statusFilter]);

  // 分页列表切片
  useEffect(() => {
    const totalPages = Math.max(1, Math.ceil(filteredMembers.length / pageSize));
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [filteredMembers.length, pageSize, page]);

  const paginatedMembers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredMembers.slice(start, start + pageSize);
  }, [filteredMembers, page, pageSize]);

  // 吊销会话处理
  const handleRevokeSessions = async () => {
    if (!revokeMemberTarget) return;
    setActionError(null);
    setRevoking(true);
    try {
      await revokeMemberSessions(revokeMemberTarget.id, {
        expected_revision: revokeMemberTarget.revision,
      });
      setRevokeConfirmOpen(false);
      setRevokeMemberTarget(null);
      const msg = t("admin.users.success_sessions_revoked");
      setActionSuccess(msg);
      toast.success(msg);
      await loadData();
    } catch (err: unknown) {
      setActionError(err);
    } finally {
      setRevoking(false);
    }
  };

  // 停用/启用状态处理（带全方位防御性校验）
  const handleToggleStatus = (m: PlatformMember) => {
    if (m.status === "active") {
      if (snapshot.principal?.user_id === m.user_id) {
        setActionError(new Error(t("admin.users.cannot_disable_self")));
        return;
      }
      if (isLastOperator(m)) {
        setActionError(new Error(t("admin.users.last_operator_disable_forbidden")));
        return;
      }
      setDisableMemberTarget(m);
      setDisableConfirmOpen(true);
    } else {
      void executeStatusChange(m, "active");
    }
  };

  const executeStatusChange = async (m: PlatformMember, targetStatus: "active" | "disabled") => {
    if (targetStatus === "disabled") {
      if (snapshot.principal?.user_id === m.user_id) {
        setActionError(new Error(t("admin.users.cannot_disable_self")));
        return;
      }
      if (isLastOperator(m)) {
        setActionError(new Error(t("admin.users.last_operator_disable_forbidden")));
        return;
      }
    }
    setActionError(null);
    setDisabling(true);
    setTogglingMemberId(m.id);
    try {
      await updatePlatformMember(m.id, {
        expected_revision: m.revision,
        roles: m.roles,
        status: targetStatus,
      });
      setDisableConfirmOpen(false);
      setDisableMemberTarget(null);
      const msg = t("admin.users.success_updated");
      setActionSuccess(msg);
      toast.success(msg);
      await loadData();
    } catch (err: unknown) {
      setActionError(err);
    } finally {
      setDisabling(false);
      setTogglingMemberId(null);
    }
  };

  // 彻底删除用户处理（带全方位防御性校验）
  const handleDeleteMember = async () => {
    if (!deleteMemberTarget) return;
    if (snapshot.principal?.user_id === deleteMemberTarget.user_id) {
      setActionError(new Error(t("admin.users.cannot_delete_self")));
      setDeleteConfirmOpen(false);
      return;
    }
    if (isLastOperator(deleteMemberTarget)) {
      setActionError(new Error(t("admin.users.last_operator_delete_forbidden")));
      setDeleteConfirmOpen(false);
      return;
    }
    setActionError(null);
    setDeleteMemberError(null);
    setDeleting(true);
    try {
      await deletePlatformMember(deleteMemberTarget.id);
      setDeleteConfirmOpen(false);
      setDeleteMemberTarget(null);
      setDeleteMemberError(null);
      const msg = t("admin.users.success_deleted");
      setActionSuccess(msg);
      toast.success(msg);
      await loadData();
    } catch (err: unknown) {
      setDeleteMemberError(safeErrorText(err, t));
      setActionError(err);
    } finally {
      setDeleting(false);
    }
  };

  // 多角色展示：一个用户可同时展示多个角色徽章
  const roleBadges = (roles: string[]) => {
    return (
      <div className="flex items-center gap-1.5 flex-wrap">
        {roles.includes("operator") && (
          <Badge variant="success" size="sm" className="font-mono flex items-center gap-1">
            <Shield className="w-3 h-3" />
            <span>{t("admin.users.role_operator")}</span>
          </Badge>
        )}
        {roles.includes("creator") && (
          <Badge variant="info" size="sm" className="font-mono flex items-center gap-1">
            <Layers className="w-3 h-3" />
            <span>{t("admin.users.role_creator")}</span>
          </Badge>
        )}
        {roles.includes("auditor") && (
          <Badge variant="secondary" size="sm" className="font-mono">
            <span>{t("admin.users.role_auditor")}</span>
          </Badge>
        )}
      </div>
    );
  };

  const formatDate = (isoStr: string) => {
    if (!isoStr) return "-";
    try {
      const d = new Date(isoStr);
      return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return isoStr;
    }
  };

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col h-full min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={actionError ?? loadError}
        success={actionSuccess}
        onRetry={actionError == null && loadError != null ? () => void loadData() : undefined}
        onDismiss={dismissNotice}
      />

      {/* 顶部 Header */}
      <AdminHeader
        title={t("admin.users.title")}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />}
              onClick={loadData}
              title={t("common.refresh")}
              aria-label={t("common.refresh")}
            >
              {t("common.refresh")}
            </Button>

            {activeTab === "users" && (
              <Button
                size="sm"
                variant="primary"
                icon={<UserPlus className="w-3.5 h-3.5" />}
                onClick={() => setCreateModalOpen(true)}
              >
                {t("admin.users.btn_create_user")}
              </Button>
            )}
          </div>
        }
      />

      {/* 子视图导航栏 */}
      <div className="shrink-0 px-5 sm:px-6 py-3 border-b border-[var(--border-subtle)] bg-[var(--glass-header-bg,var(--bg-surface))] backdrop-blur-md flex items-center justify-between gap-3">
        <SegmentedControl<"users" | "billing">
          size="sm"
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel={t("admin.users.title")}
          options={[
            { value: "users", label: t("admin.users.tab_users") },
            { value: "billing", label: t("admin.users.tab_billing") },
          ]}
        />
      </div>

      {/* Tab 1: 租户成员 CRUD 治理 */}
      {(loading || hasLoaded) && activeTab === "users" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-5">
            {/* 搜索与多维度筛选条 */}
            <div className="inklore-glass-card p-3.5 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex-1 min-w-[200px] max-w-md">
                <Input
                  placeholder={t("admin.users.search_placeholder")}
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  className="w-full text-xs"
                />
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={roleFilter}
                  onChange={(e) => {
                    setRoleFilter(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 text-xs rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-paper))] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                >
                  <option value="all">{t("admin.users.filter_role_all")}</option>
                  <option value="creator">{t("admin.users.role_creator")}</option>
                  <option value="operator">{t("admin.users.role_operator")}</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 text-xs rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-paper))] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                >
                  <option value="all">{t("admin.users.filter_status_all")}</option>
                  <option value="active">{t("admin.users.status_active")}</option>
                  <option value="disabled">{t("admin.users.status_disabled")}</option>
                </select>
              </div>
            </div>

            {/* 移动端结构化汇总卡片 (<640px) */}
            <div className="sm:hidden space-y-3" aria-busy={loading}>
              {!hasLoaded && loading ? (
                Array.from({ length: 3 }).map((_, idx) => (
                  <SkeletonCard key={idx} showAvatar showFooter lines={2} />
                ))
              ) : filteredMembers.length === 0 ? (
                <EmptyState
                  icon={<Users className="w-5 h-5 text-[var(--action-primary)]" />}
                  title={t("admin.users.empty")}
                  description={t("admin.components.empty_desc")}
                />
              ) : (
                paginatedMembers.map((m) => {
                  const isActive = m.status === "active";
                  const isSelf = snapshot.principal?.user_id === m.user_id;
                  const isLastOp = isLastOperator(m);

                  const cannotDelete = isSelf || isLastOp;
                  const deleteDisabledReason = isSelf
                    ? t("admin.users.cannot_delete_self")
                    : isLastOp
                    ? t("admin.users.last_operator_delete_forbidden")
                    : undefined;

                  const cannotDisable = isActive && (isSelf || isLastOp);
                  const disableDisabledReason = isSelf
                    ? t("admin.users.cannot_disable_self")
                    : isLastOp
                    ? t("admin.users.last_operator_disable_forbidden")
                    : undefined;

                  return (
                    <div
                      key={m.id}
                      className="inklore-glass-card rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-full bg-[var(--action-primary)]/12 border border-[var(--action-primary)]/20 text-[var(--action-primary)] font-bold text-xs flex items-center justify-center shrink-0">
                            {m.display_name.slice(0, 1).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-1.5 flex-wrap">
                              <span className="truncate">{m.display_name}</span>
                              {isSelf && (
                                <Badge variant="default" size="sm" className="text-[10px] py-0 px-1.5">
                                  当前会话
                                </Badge>
                              )}
                            </div>
                            <div className="text-xs font-mono text-[var(--text-secondary)] truncate mt-0.5">
                              {m.email}
                            </div>
                          </div>
                        </div>
                        <StatusBadge
                          status={isActive ? "active" : "disabled"}
                          label={isActive ? t("admin.users.status_active") : t("admin.users.status_disabled")}
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--input-bg,var(--bg-subtle))] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)]">
                        <span className="truncate tabular-nums">ID: {m.id}</span>
                        <CopyButton text={m.id} size="icon" variant="ghost" className="h-7 w-7 shrink-0" />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {roleBadges(m.roles)}
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          {formatDate(m.updated_at || m.created_at)}
                        </span>
                      </div>

                      {(() => {
                        const w = walletByUserId.get(m.user_id);
                        return (
                          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-subtle)] text-xs tabular-nums">
                            <span className="text-[var(--text-muted)] flex items-center gap-1.5">
                              <Wallet className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                              <span>{t("admin.billing.wallet_col_quota")}</span>
                            </span>
                            {w ? (
                              <span className="flex items-center gap-1.5 font-mono">
                                <span
                                  className={`font-semibold ${
                                    w.status === "frozen"
                                      ? "text-[var(--status-danger)]"
                                      : "text-[var(--status-success)]"
                                  }`}
                                >
                                  {formatNanoUsd(w.balance_nano_usd)}
                                </span>
                                <Badge variant="secondary" size="sm">
                                  {w.group_code}
                                </Badge>
                              </span>
                            ) : (
                              <Badge variant="secondary" size="sm">
                                {t("admin.billing.status_uninitialized")}
                              </Badge>
                            )}
                          </div>
                        );
                      })()}

                      <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-[var(--border-subtle)]">
                        <Button
                          size="sm"
                          variant="outline"
                          className="min-h-[44px]"
                          icon={<Wallet className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                          onClick={() =>
                            navigateAdmin(
                              `/quotas?user_id=${encodeURIComponent(m.user_id)}&action=adjust`
                            )
                          }
                        >
                          {t("admin.billing.action_configure_quota")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="min-h-[44px]"
                          icon={<Edit2 className="w-3.5 h-3.5" />}
                          onClick={() => {
                            setEditingMember(m);
                            setEditModalOpen(true);
                          }}
                        >
                          {t("admin.users.action_edit")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="min-h-[44px]"
                          icon={<KeyRound className="w-3.5 h-3.5 text-[var(--status-warning)]" />}
                          onClick={() => {
                            setResetPwdMember(m);
                            setResetPwdModalOpen(true);
                          }}
                        >
                          {t("admin.users.action_reset_pwd")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="min-h-[44px]"
                          icon={<RefreshCw className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                          onClick={() => {
                            setRevokeMemberTarget(m);
                            setRevokeConfirmOpen(true);
                          }}
                        >
                          {t("admin.users.action_revoke_sessions")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={disabling && togglingMemberId === m.id}
                          disabled={cannotDisable}
                          title={disableDisabledReason || (isActive ? t("admin.users.action_disable") : t("admin.users.action_enable"))}
                          icon={
                            isActive ? (
                              <Ban className={`w-3.5 h-3.5 ${cannotDisable ? "text-[var(--text-muted)] opacity-40" : "text-[var(--status-warning)]"}`} />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-success)]" />
                            )
                          }
                          onClick={() => !cannotDisable && handleToggleStatus(m)}
                          className={`min-h-[44px] ${
                            cannotDisable
                              ? "cursor-not-allowed opacity-40"
                              : isActive
                              ? "hover:text-[var(--status-warning)] hover:bg-[var(--status-warning)]/10"
                              : "hover:text-[var(--status-success)] hover:bg-[var(--status-success)]/10"
                          }`}
                        >
                          {isActive ? t("admin.users.action_disable") : t("admin.users.action_enable")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={cannotDelete}
                          title={deleteDisabledReason || t("admin.users.action_delete")}
                          icon={<Trash2 className={`w-3.5 h-3.5 ${cannotDelete ? "text-[var(--text-muted)] opacity-40" : "text-[var(--status-danger)]"}`} />}
                          onClick={() => {
                            if (cannotDelete) return;
                            setDeleteMemberTarget(m);
                            setDeleteConfirmOpen(true);
                          }}
                          className={`min-h-[44px] col-span-2 ${
                            cannotDelete
                              ? "cursor-not-allowed opacity-40"
                              : "hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 text-[var(--status-danger)]"
                          }`}
                        >
                          {t("admin.users.action_delete")}
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* 桌面端高密度数据列表表格 (>=640px) */}
            <div className="inklore-glass-card hidden sm:block rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden" aria-busy={loading}>
              <div className="overflow-x-auto">
                <table className="admin-table w-full min-w-[960px] text-xs text-left">
                  <thead className="sticky top-0 z-10 backdrop-blur-md">
                    <tr>
                      <th scope="col" className="p-3.5 min-w-[200px]">{t("admin.users.col_user")}</th>
                      <th scope="col" className="p-3.5 min-w-[180px]">{t("admin.users.col_email")}</th>
                      <th scope="col" className="p-3.5 min-w-[160px]">{t("admin.users.col_roles")}</th>
                      <th scope="col" className="p-3.5 min-w-[150px]">{t("admin.billing.wallet_col_quota")}</th>
                      <th scope="col" className="p-3.5 min-w-[100px]">{t("admin.users.col_status")}</th>
                      <th scope="col" className="p-3.5 min-w-[140px]">{t("admin.users.col_updated_at")}</th>
                      <th scope="col" className="p-3.5 min-w-[300px] !text-right">{t("admin.users.col_actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)] tabular-nums">
                    {!hasLoaded && loading ? (
                      <SkeletonTableRows rows={5} columns={7} />
                    ) : filteredMembers.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-16 text-center text-[var(--text-muted)] font-sans">
                          {loading ? t("common.loading") : t("admin.users.empty")}
                        </td>
                      </tr>
                    ) : (
                      paginatedMembers.map((m) => {
                        const isActive = m.status === "active";
                        const isSelf = snapshot.principal?.user_id === m.user_id;
                        const isLastOp = isLastOperator(m);

                        const cannotDelete = isSelf || isLastOp;
                        const deleteDisabledReason = isSelf
                          ? t("admin.users.cannot_delete_self")
                          : isLastOp
                          ? t("admin.users.last_operator_delete_forbidden")
                          : undefined;

                        const cannotDisable = isActive && (isSelf || isLastOp);
                        const disableDisabledReason = isSelf
                          ? t("admin.users.cannot_disable_self")
                          : isLastOp
                          ? t("admin.users.last_operator_disable_forbidden")
                          : undefined;

                        return (
                          <tr key={m.id} className="hover:bg-[var(--table-row-hover)] transition-colors duration-150">
                            <td className="p-3.5">
                              <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-[var(--action-primary)]/12 border border-[var(--action-primary)]/20 text-[var(--action-primary)] font-bold text-xs flex items-center justify-center shrink-0">
                                  {m.display_name.slice(0, 1).toUpperCase()}
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5 whitespace-nowrap">
                                    <span>{m.display_name}</span>
                                    {isSelf && (
                                      <Badge variant="default" size="sm" className="text-[10px] py-0 px-1.5">
                                        当前会话
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 text-[10px] font-mono text-[var(--text-muted)] max-w-xs mt-0.5">
                                    <span className="truncate">ID: {m.id}</span>
                                    <CopyButton text={m.id} size="icon" variant="ghost" className="h-5 w-5 shrink-0" />
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="p-3.5 font-mono text-[var(--text-primary)] font-medium whitespace-nowrap">
                              {m.email}
                            </td>
                            <td className="p-3.5 whitespace-nowrap">
                              {roleBadges(m.roles)}
                            </td>
                            <td className="p-3.5 whitespace-nowrap font-mono">
                              {(() => {
                                const w = walletByUserId.get(m.user_id);
                                if (!w) {
                                  return (
                                    <Badge variant="secondary" size="sm" className="font-sans">
                                      {t("admin.billing.status_uninitialized")}
                                    </Badge>
                                  );
                                }
                                const grp = billingGroupByCode.get(w.group_code);
                                return (
                                  <div className="flex flex-col items-start gap-0.5">
                                    <div className="flex items-center gap-1.5">
                                      <span
                                        className={`font-semibold ${
                                          w.status === "frozen"
                                            ? "text-[var(--status-danger)]"
                                            : "text-[var(--status-success)]"
                                        }`}
                                      >
                                        {formatNanoUsd(w.balance_nano_usd)}
                                      </span>
                                      {w.status === "frozen" && (
                                        <Badge variant="danger" size="sm" className="text-[10px] py-0 px-1 font-sans">
                                          {t("admin.billing.status_frozen")}
                                        </Badge>
                                      )}
                                    </div>
                                    <span className="text-[10px] text-[var(--text-muted)]">
                                      {w.group_code}
                                      {grp ? ` (${grp.group_ratio.toFixed(2)}x)` : ""}
                                    </span>
                                  </div>
                                );
                              })()}
                            </td>
                            <td className="p-3.5 whitespace-nowrap">
                              <StatusBadge
                                status={isActive ? "active" : "disabled"}
                                label={isActive ? t("admin.users.status_active") : t("admin.users.status_disabled")}
                              />
                            </td>
                            <td className="p-3.5 font-mono tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                              {formatDate(m.updated_at || m.created_at)}
                            </td>
                            <td className="p-3.5 text-right whitespace-nowrap">
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  icon={<Wallet className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                                  onClick={() =>
                                    navigateAdmin(
                                      `/quotas?user_id=${encodeURIComponent(m.user_id)}&action=adjust`
                                    )
                                  }
                                  title={t("admin.billing.action_configure_quota")}
                                >
                                  {t("admin.billing.action_configure_quota")}
                                </Button>

                                <Button
                                  size="sm"
                                  variant="outline"
                                  icon={<Edit2 className="w-3.5 h-3.5" />}
                                  onClick={() => {
                                    setEditingMember(m);
                                    setEditModalOpen(true);
                                  }}
                                  title={t("admin.users.action_edit")}
                                >
                                  {t("admin.users.action_edit")}
                                </Button>

                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon={<KeyRound className="w-3.5 h-3.5 text-[var(--status-warning)]" />}
                                  onClick={() => {
                                    setResetPwdMember(m);
                                    setResetPwdModalOpen(true);
                                  }}
                                  title={t("admin.users.action_reset_pwd")}
                                >
                                  {t("admin.users.action_reset_pwd")}
                                </Button>

                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon={<RefreshCw className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                                  onClick={() => {
                                    setRevokeMemberTarget(m);
                                    setRevokeConfirmOpen(true);
                                  }}
                                  title={t("admin.users.action_revoke_sessions")}
                                >
                                  {t("admin.users.action_revoke_sessions")}
                                </Button>

                                <Button
                                  size="sm"
                                  variant="ghost"
                                  loading={disabling && togglingMemberId === m.id}
                                  icon={
                                    isActive ? (
                                      <Ban className={`w-3.5 h-3.5 ${cannotDisable ? "text-[var(--text-muted)] opacity-40" : "text-[var(--status-warning)]"}`} />
                                    ) : (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-success)]" />
                                    )
                                  }
                                  onClick={() => !cannotDisable && handleToggleStatus(m)}
                                  disabled={cannotDisable}
                                  title={disableDisabledReason || (isActive ? t("admin.users.action_disable") : t("admin.users.action_enable"))}
                                  className={
                                    cannotDisable
                                      ? "cursor-not-allowed opacity-40 hover:bg-transparent"
                                      : isActive
                                      ? "hover:text-[var(--status-warning)] hover:bg-[var(--status-warning)]/10"
                                      : "hover:text-[var(--status-success)] hover:bg-[var(--status-success)]/10"
                                  }
                                >
                                  {isActive ? t("admin.users.action_disable") : t("admin.users.action_enable")}
                                </Button>

                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon={<Trash2 className={`w-3.5 h-3.5 ${cannotDelete ? "text-[var(--text-muted)] opacity-40" : "text-[var(--status-danger)]"}`} />}
                                  onClick={() => {
                                    if (cannotDelete) return;
                                    setDeleteMemberTarget(m);
                                    setDeleteConfirmOpen(true);
                                  }}
                                  disabled={cannotDelete}
                                  title={deleteDisabledReason || t("admin.users.action_delete")}
                                  className={
                                    cannotDelete
                                      ? "cursor-not-allowed opacity-40 hover:bg-transparent"
                                      : "hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 text-[var(--status-danger)]"
                                  }
                                >
                                  {t("admin.users.action_delete")}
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
          </div>

          {/* 统一底部分页组件 */}
          <UnifiedPagination
            total={filteredMembers.length}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(newSize) => {
              setPageSize(newSize);
              setPage(1);
            }}
            pageSizeOptions={[10, 20, 50, 100]}
            className="px-5 sm:px-6 border-t border-[var(--border-subtle)] bg-[var(--glass-header-bg,var(--bg-surface))] backdrop-blur-xl shrink-0 mt-auto transition-colors"
          />
        </div>
      )}

      {/* Tab 2: 计费规则与配额管理 */}
      {(loading || hasLoaded) && activeTab === "billing" && (
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6">
          {!hasLoaded && loading ? (
            <div className="max-w-6xl mx-auto space-y-4">
              <SkeletonCard lines={4} />
              <SkeletonCard lines={3} />
            </div>
          ) : (
            <BillingRulesPanel
              budget={budget}
              pricings={pricings}
              models={models}
              members={members}
              onBudgetUpdated={(updated) => setBudget(updated)}
              onPricingCreated={loadData}
              onSuccess={(msg) => {
                setActionError(null);
                setActionSuccess(msg);
                toast.success(msg);
              }}
            />
          )}
        </div>
      )}

      {/* 弹窗组件挂载 */}
      <CreateMemberModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onSuccess={(msg) => {
          setActionError(null);
          setActionSuccess(msg);
          toast.success(msg);
          void loadData();
        }}
      />

      <EditMemberModal
        open={editModalOpen}
        member={editingMember}
        isSelf={editingMember ? snapshot.principal?.user_id === editingMember.user_id : false}
        isLastOperator={editingMember ? isLastOperator(editingMember) : false}
        onClose={() => {
          setEditModalOpen(false);
          setEditingMember(null);
        }}
        onSuccess={(msg) => {
          setActionError(null);
          setActionSuccess(msg);
          toast.success(msg);
          void loadData();
        }}
      />

      <ResetPasswordModal
        open={resetPwdModalOpen}
        member={resetPwdMember}
        onClose={() => {
          setResetPwdModalOpen(false);
          setResetPwdMember(null);
        }}
        onSuccess={(msg) => {
          setActionError(null);
          setActionSuccess(msg);
          toast.success(msg);
          void loadData();
        }}
      />

      {/* 吊销会话确认对话框 */}
      {revokeConfirmOpen && revokeMemberTarget && (
        <ConfirmDialog
          open={revokeConfirmOpen}
          title={t("admin.users.confirm_revoke_sessions_title")}
          description={t("admin.users.confirm_revoke_sessions_desc")}
          confirmText={t("common.confirm")}
          cancelText={t("common.cancel")}
          variant="danger"
          onConfirm={handleRevokeSessions}
          onClose={() => setRevokeConfirmOpen(false)}
          loading={revoking}
        />
      )}

      {/* 停用账号确认对话框 */}
      {disableConfirmOpen && disableMemberTarget && (
        <ConfirmDialog
          open={disableConfirmOpen}
          title={t("admin.users.confirm_disable_title")}
          description={
            disableMemberTarget && (snapshot.principal?.user_id === disableMemberTarget.user_id || isLastOperator(disableMemberTarget))
              ? snapshot.principal?.user_id === disableMemberTarget.user_id
                ? t("admin.users.cannot_disable_self")
                : t("admin.users.last_operator_disable_forbidden")
              : t("admin.users.confirm_disable_desc")
          }
          confirmText={t("admin.users.action_disable")}
          cancelText={t("common.cancel")}
          variant="danger"
          onConfirm={() => disableMemberTarget && executeStatusChange(disableMemberTarget, "disabled")}
          onClose={() => setDisableConfirmOpen(false)}
          loading={disabling}
          confirmDisabled={disableMemberTarget ? snapshot.principal?.user_id === disableMemberTarget.user_id || isLastOperator(disableMemberTarget) : false}
        />
      )}

      {/* 彻底删除账号确认对话框 */}
      {deleteConfirmOpen && deleteMemberTarget && (
        <ConfirmDialog
          open={deleteConfirmOpen}
          title={t("admin.users.confirm_delete_title")}
          description={
            <div className="space-y-2">
              <p>
                {deleteMemberTarget && (snapshot.principal?.user_id === deleteMemberTarget.user_id || isLastOperator(deleteMemberTarget))
                  ? snapshot.principal?.user_id === deleteMemberTarget.user_id
                    ? t("admin.users.cannot_delete_self")
                    : t("admin.users.last_operator_delete_forbidden")
                  : t("admin.users.confirm_delete_desc")}
              </p>
              {deleteMemberError && (
                <div role="alert" className="p-3 rounded-lg bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium">
                  {deleteMemberError}
                </div>
              )}
            </div>
          }
          confirmText={t("admin.users.btn_confirm_delete")}
          cancelText={t("common.cancel")}
          variant="danger"
          onConfirm={handleDeleteMember}
          onClose={() => { setDeleteConfirmOpen(false); setDeleteMemberError(null); }}
          loading={deleting}
          confirmDisabled={deleteMemberTarget ? snapshot.principal?.user_id === deleteMemberTarget.user_id || isLastOperator(deleteMemberTarget) : false}
        />
      )}
    </div>
  );
}
