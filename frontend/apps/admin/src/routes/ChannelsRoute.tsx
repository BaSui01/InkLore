/**
 * @inklore/admin-console - 渠道治理路由组件 (Channels & Keys)
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩主题
 * 接入真实后端 /v1/llm/channels 与 /v1/llm/keys 接口
 */

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Layers,
  Plus,
  RefreshCw,
  Trash2,
  Edit3,
  KeyRound,
  LayoutGrid,
  List,
  Loader2,
  Zap,
} from "lucide-react";
import {
  Button,
  ConfirmDialog,
  CopyButton,
  FilterToolbar,
  ModelBrandIcon,
  SegmentedControl,
  SkeletonCard,
  UnifiedPagination,
  useToast,
} from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { AdminNotice } from "../components/AdminNotice";
import { AdminHeader } from "../components/AdminHeader";
import { useAdminSession } from "../context/AdminSessionContext";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState } from "../components/EmptyState";
import { ChannelModal } from "./ChannelModal";
import { normalizeProtocolId } from "../utils/protocolPresets";
import { parseExplicitModelType } from "../utils/modelCapabilities";
import { useLlmProtocols } from "../hooks/useLlmProtocols";
import {
  LlmChannel,
  LlmKey,
  LlmModel,
  LlmPricing,
  LlmProvider,
  UpdateChannelPayload,
  fetchLlmChannels,
  fetchLlmKeys,
  fetchLlmModels,
  fetchLlmPricings,
  fetchLlmProviders,
  deleteLlmChannel,
  testLlmChannel,
  updateLlmChannel,
} from "../api/adminApi";

export function ChannelsRoute() {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated } = useAdminSession();
  const {
    channelProtocols,
    formatProtocolLabel,
    getEndpointPath,
    resolveChannelEndpoint,
    getProviderCode,
  } = useLlmProtocols();

  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [noticeSuccess, setNoticeSuccess] = useState<string | null>(null);
  const dismissNotice = useCallback(() => {
    setLoadError(null);
    setActionError(null);
    setNoticeSuccess(null);
  }, []);
  const [channels, setChannels] = useState<LlmChannel[]>([]);
  const [keys, setKeys] = useState<LlmKey[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [pricings, setPricings] = useState<LlmPricing[]>([]);

  // Search & Filters state
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProviderFilter, setSelectedProviderFilter] = useState("all");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState("all");

  // 视图模式与交互状态
  const [viewMode, setViewMode] = useState<"grid" | "table">(() => {
    return (localStorage.getItem("inklore_admin_channels_view") as "grid" | "table") || "grid";
  });

  const handleToggleViewMode = (mode: "grid" | "table") => {
    setViewMode(mode);
    localStorage.setItem("inklore_admin_channels_view", mode);
  };

  // Pagination state
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);

  // Modal State (Create / Edit via ChannelModal)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<LlmChannel | null>(null);

  // Delete Confirm Dialog State
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [channelToDelete, setChannelToDelete] = useState<LlmChannel | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [probeLatencyMap, setProbeLatencyMap] = useState<Record<string, { ok: boolean; ms: number; message?: string }>>({});

  const handleToggleChannelEnabled = async (ch: LlmChannel) => {
    if (togglingId === ch.id) return;
    setActionError(null);
    setNoticeSuccess(null);
    setTogglingId(ch.id);

    const prov = providerMap.get(ch.provider_id);
    const protocol = normalizeProtocolId(ch.protocol || prov?.protocol) || "openai";
    const nextEnabled = !ch.enabled;

    const payload: UpdateChannelPayload = {
      expected_revision: ch.revision,
      provider_id: ch.provider_id,
      protocol,
      title: ch.title,
      base_url: ch.base_url,
      priority: Math.max(0, Math.min(100, Number(ch.priority ?? 0))),
      weight: Math.max(1, Math.min(1000, Number(ch.weight ?? 50))),
      rpm: Math.max(1, Math.min(100000, Number(ch.rpm ?? 600))),
      concurrency: Math.max(1, Math.min(1000, Number(ch.concurrency ?? 20))),
      enabled: nextEnabled,
    };

    payload.models = (ch.models || []).map((bm) => ({
      model_id: bm.model_id,
      protocol: normalizeProtocolId(bm.protocol) || protocol,
      upstream_model: bm.upstream_model || undefined,
      priority: Math.max(0, Math.min(100, Number(bm.priority ?? ch.priority ?? 0))),
      weight: Math.max(1, Math.min(1000, Number(bm.weight ?? ch.weight ?? 100))),
      enabled: bm.enabled,
    }));

    try {
      const updated = await updateLlmChannel(ch.id, payload);
      setChannels((prev) => prev.map((item) => (item.id === ch.id ? updated : item)));
      toast.success(
        t(
          updated.enabled ? "admin.channels.toast_enabled" : "admin.channels.toast_disabled",
          ch.title
        )
      );
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
    } catch (err) {
      const msg = safeErrorText(err, t);
      setActionError(err);
      toast.error(msg);
    } finally {
      setTogglingId(null);
    }
  };

  const handleQuickTestChannel = async (ch: LlmChannel) => {
    if (probingId) return;
    setProbingId(ch.id);
    try {
      const res = await testLlmChannel({ channel_id: ch.id });
      setProbeLatencyMap((prev) => ({
        ...prev,
        [ch.id]: { ok: res.ok, ms: res.latency_ms, message: res.message },
      }));
      if (res.ok) {
        toast.success(`${ch.title} · HTTP ${res.status_code} · ${res.latency_ms}ms`);
      } else {
        toast.error(`${ch.title} · HTTP ${res.status_code} · ${res.message}`);
      }
    } catch (err) {
      const msg = safeErrorText(err, t);
      setProbeLatencyMap((prev) => ({
        ...prev,
        [ch.id]: { ok: false, ms: 0, message: msg },
      }));
      toast.error(msg);
    } finally {
      setProbingId(null);
    }
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [c, k, p, m, pr] = await Promise.all([
        fetchLlmChannels(),
        fetchLlmKeys(),
        fetchLlmProviders(),
        fetchLlmModels(),
        fetchLlmPricings(200),
      ]);
      setChannels(c);
      setKeys(k);
      setProviders(p);
      setModels(m);
      setPricings(pr);
      setLoadedOnce(true);
      setLoadError(null);
    } catch (err) {
      setNoticeSuccess(null);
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

  useEffect(() => {
    const handleCatalogChanged = () => {
      void loadData();
    };
    window.addEventListener("inklore:llm_catalog_changed", handleCatalogChanged);
    return () => {
      window.removeEventListener("inklore:llm_catalog_changed", handleCatalogChanged);
    };
  }, [loadData]);

  const providerMap = useMemo(() => {
    const map = new Map<string, LlmProvider>();
    providers.forEach((p) => map.set(p.id, p));
    return map;
  }, [providers]);

  const modelMap = useMemo(() => {
    const map = new Map<string, LlmModel>();
    models.forEach((m) => map.set(m.id, m));
    return map;
  }, [models]);

  const keyMap = useMemo(() => {
    const map = new Map<string, LlmKey[]>();
    keys.forEach((k) => {
      const existing = map.get(k.channel_id) || [];
      existing.push(k);
      map.set(k.channel_id, existing);
    });
    return map;
  }, [keys]);

  const handleOpenCreateModal = () => {
    setEditingChannel(null);
    setModalOpen(true);
  };

  const handleOpenEditModal = (ch: LlmChannel) => {
    setEditingChannel(ch);
    setModalOpen(true);
  };

  const handleDeleteClick = (ch: LlmChannel) => {
    setChannelToDelete(ch);
    setDeleteError(null);
    setActionError(null);
    setNoticeSuccess(null);
    setDeleteConfirmOpen(true);
  };

  const handleExecuteDelete = async () => {
    if (!channelToDelete) return;
    setDeleteError(null);
    setActionError(null);
    setDeleting(true);
    try {
      await deleteLlmChannel(channelToDelete.id, channelToDelete.revision);
      setDeleteConfirmOpen(false);
      setChannelToDelete(null);
      toast.success(t("common.success"));
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await loadData();
    } catch (err: any) {
      setDeleteError(safeErrorText(err, t));
      setActionError(err ?? safeErrorText(err, t));
    } finally {
      setDeleting(false);
    }
  };

  const filteredChannels = useMemo(() => {
    return channels.filter((ch) => {
      const prov = providerMap.get(ch.provider_id);
      const defaultProto = normalizeProtocolId(ch.protocol || prov?.protocol);
      const boundModels = ch.models || [];
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matches =
          ch.title.toLowerCase().includes(q) ||
          ch.base_url.toLowerCase().includes(q) ||
          (prov ? prov.title.toLowerCase().includes(q) : false) ||
          boundModels.some((bm) => {
            const mdl = modelMap.get(bm.model_id);
            return (
              bm.upstream_model?.toLowerCase().includes(q) ||
              bm.protocol?.toLowerCase().includes(q) ||
              mdl?.title.toLowerCase().includes(q) ||
              mdl?.upstream_name.toLowerCase().includes(q)
            );
          });
        if (!matches) return false;
      }
      if (selectedProviderFilter !== "all") {
        const chProtocols = new Set<string>();
        boundModels.forEach((bm) => {
          const bp = normalizeProtocolId(bm.protocol) || defaultProto;
          if (bp) chProtocols.add(bp);
        });
        if (chProtocols.size === 0 && defaultProto) {
          chProtocols.add(defaultProto);
        }
        if (!chProtocols.has(selectedProviderFilter)) return false;
      }
      if (selectedStatusFilter !== "all") {
        if (selectedStatusFilter === "enabled" && !ch.enabled) return false;
        if (selectedStatusFilter === "disabled" && ch.enabled) return false;
        if (
          selectedStatusFilter === "cooling" &&
          ch.breaker_state !== "open" &&
          ch.breaker_state !== "cooling"
        ) {
          return false;
        }
      }
      return true;
    });
  }, [channels, searchQuery, selectedProviderFilter, selectedStatusFilter, providerMap, modelMap]);

  const paginatedChannels = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredChannels.slice(start, start + pageSize);
  }, [filteredChannels, page, pageSize]);

  const providerFilterOptions = useMemo(() => {
    const opts = [{ label: t("admin.channels.protocol_label"), value: "all" }];
    channelProtocols.forEach((opt) => {
      opts.push({ label: formatProtocolLabel(opt.id, t), value: opt.id });
    });
    return opts;
  }, [channelProtocols, formatProtocolLabel, t]);

  const statusFilterOptions = useMemo(
    () => [
      { label: t("admin.components.filter_status"), value: "all" },
      { label: t("admin.components.status_enabled"), value: "enabled" },
      { label: t("admin.components.status_cooling"), value: "cooling" },
      { label: t("admin.components.status_disabled"), value: "disabled" },
    ],
    [t]
  );

  const hasActiveFilters =
    searchQuery !== "" || selectedProviderFilter !== "all" || selectedStatusFilter !== "all";

  const handleResetFilters = () => {
    setSearchQuery("");
    setSelectedProviderFilter("all");
    setSelectedStatusFilter("all");
    setPage(1);
  };

  const renderEnabledSwitch = (ch: LlmChannel) => {
    const busy = togglingId === ch.id;
    const tip = ch.enabled
      ? t("admin.channels.toggle_disable_action")
      : t("admin.channels.toggle_enable_action");

    return (
      <button
        type="button"
        role="switch"
        aria-checked={ch.enabled}
        aria-label={tip}
        title={tip}
        disabled={busy}
        onClick={() => void handleToggleChannelEnabled(ch)}
        className={`inline-flex items-center gap-1.5 h-6 pl-1.5 pr-2.5 rounded-full border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
          ch.enabled
            ? "bg-[var(--status-success)]/12 text-[var(--status-success)] border-[var(--status-success)]/30 hover:bg-[var(--status-success)]/20"
            : "bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
        }`}
      >
        {busy ? (
          <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          <span
            aria-hidden="true"
            className={`relative inline-flex items-center w-6 h-3.5 rounded-full transition-colors shrink-0 ${
              ch.enabled ? "bg-[var(--status-success)]" : "bg-[var(--border-control)]"
            }`}
          >
            <span
              className={`inline-block w-2.5 h-2.5 rounded-full bg-white shadow-xs transition-transform ${
                ch.enabled ? "translate-x-3" : "translate-x-0.5"
              }`}
            />
          </span>
        )}
        <span>
          {t(ch.enabled ? "admin.components.status_enabled" : "admin.components.status_disabled")}
        </span>
      </button>
    );
  };

  const renderChannelCard = (ch: LlmChannel) => {
    const prov = providerMap.get(ch.provider_id);
    const protoId = normalizeProtocolId(ch.protocol || prov?.protocol);
    const boundKeys = keyMap.get(ch.id) || [];
    const probeStatus = probeLatencyMap[ch.id];

    const modelBadges: {
      id: string;
      name: string;
      upstream?: string;
      vendor?: string;
      protocol?: string;
      endpointPath?: string;
      resolvedUrl?: string;
    }[] = [];
    const activeProtoSet = new Set<string>();
    const activeEndpointSet = new Set<string>();
    const resolvedUrlSet = new Set<string>();

    (ch.models || []).forEach((bm) => {
      const m = modelMap.get(bm.model_id);
      const bmProto = normalizeProtocolId(bm.protocol) || protoId || undefined;
      const mt = parseExplicitModelType(m?.model_type);
      const epPath = getEndpointPath(bmProto, mt);
      const epUrl = bmProto ? resolveChannelEndpoint(ch.base_url, bmProto, mt) : ch.base_url;
      if (bmProto) activeProtoSet.add(bmProto);
      if (epPath) activeEndpointSet.add(epPath);
      if (epUrl) resolvedUrlSet.add(epUrl);
      modelBadges.push({
        id: bm.id || `${bm.model_id}:${bmProto || "default"}`,
        name: m?.title || bm.upstream_model || bm.model_id,
        upstream:
          bm.upstream_model && m && bm.upstream_model !== m.upstream_name
            ? `${m.upstream_name} -> ${bm.upstream_model}`
            : bm.upstream_model || m?.upstream_name,
        vendor: m?.vendor || prov?.code,
        protocol: bmProto,
        endpointPath: epPath || undefined,
        resolvedUrl: epUrl,
      });
    });

    const activeProtocols = Array.from(activeProtoSet);
    if (activeProtocols.length === 0 && protoId) {
      activeProtocols.push(protoId);
    }
    const activeEndpoints = Array.from(activeEndpointSet);
    if (activeEndpoints.length === 0 && protoId) {
      const fallbackPath = getEndpointPath(protoId);
      if (fallbackPath) activeEndpoints.push(fallbackPath);
    }
    const resolvedEndpointsTitle =
      Array.from(resolvedUrlSet).join(" | ") ||
      (protoId ? resolveChannelEndpoint(ch.base_url, protoId) : ch.base_url);
    const primaryProto = activeProtocols[0] || protoId || undefined;

    return (
      <div
        key={ch.id}
        className={`inklore-glass-card group rounded-2xl bg-[var(--bg-surface)] border transition-all duration-150 flex flex-col justify-between overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)] hover:shadow-[0_8px_24px_-8px_rgba(24,32,26,0.1)] ${
          ch.enabled
            ? "border-[var(--border-decorative)] hover:border-[var(--action-primary)]/45"
            : "border-[var(--border-decorative)]/80 hover:border-[var(--border-control)]"
        }`}
      >
        {/* 卡片头部 */}
        <div className="px-4 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <ModelBrandIcon
              name={ch.title}
              provider={getProviderCode(primaryProto) || prov?.code}
              protocol={primaryProto}
              size={18}
              withTile
            />
            <div className="min-w-0">
              <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate leading-snug" title={ch.title}>
                {ch.title}
              </h3>
              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                {activeProtocols.length > 0 ? (
                  activeProtocols.map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]"
                    >
                      {formatProtocolLabel(p, t)}
                    </span>
                  ))
                ) : (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                    {t("admin.dashboard.protocol_unknown")}
                  </span>
                )}
                {probeStatus && (
                  <span
                    title={probeStatus.message}
                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium ${
                      probeStatus.ok
                        ? "bg-[var(--status-success)]/12 text-[var(--status-success)]"
                        : "bg-[var(--status-danger)]/12 text-[var(--status-danger)]"
                    }`}
                  >
                    {probeStatus.ok ? `${probeStatus.ms}ms` : "ERR"}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            {renderEnabledSwitch(ch)}
          </div>
        </div>

        {/* 卡片主体 */}
        <div className={`p-4 space-y-3.5 flex-1 text-xs transition-opacity ${ch.enabled ? "" : "opacity-70"}`}>
          {/* 网关端点 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                {t("admin.channels.col_endpoint")}
              </span>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {activeEndpoints.length > 0 ? (
                  activeEndpoints.map((ep) => (
                    <span
                      key={ep}
                      className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]"
                    >
                      {ep}
                    </span>
                  ))
                ) : (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    -
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center justify-between gap-1.5 pl-2.5 pr-1 py-1 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-secondary)]">
              <span className="truncate" title={resolvedEndpointsTitle}>
                {ch.base_url}
              </span>
              <CopyButton
                text={ch.base_url}
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                onCopied={() => toast.success(t("ui.copied"))}
              />
            </div>
          </div>

          {/* 绑定模型 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-medium">
              <span>{t("admin.channels.col_model")}</span>
              <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                {t("admin.channels.models_bound_count", String(modelBadges.length))}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pr-1">
              {modelBadges.length === 0 ? (
                <span className="text-[11px] text-[var(--text-muted)] italic">
                  {t("admin.models.no_channels")}
                </span>
              ) : (
                modelBadges.slice(0, 4).map((b) => (
                  <span
                    key={b.id}
                    title={b.resolvedUrl ? `${b.upstream || b.name} · ${b.resolvedUrl}` : b.upstream || b.name}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[var(--action-primary)]/10 text-[var(--action-primary)] border border-[var(--action-primary)]/20"
                  >
                    <ModelBrandIcon
                      name={b.upstream || b.name}
                      provider={b.vendor || getProviderCode(b.protocol)}
                      protocol={b.protocol}
                      size={13}
                    />
                    <span>{b.name}</span>
                    {b.protocol && (
                      <span className="font-mono text-[10px] opacity-80">
                        {b.endpointPath ? `${b.protocol} · ${b.endpointPath}` : b.protocol}
                      </span>
                    )}
                  </span>
                ))
              )}
              {modelBadges.length > 4 && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-decorative)]">
                  +{modelBadges.length - 4}
                </span>
              )}
            </div>
          </div>

          {/* 调度指标条（单层分割容器，避免嵌套卡片） */}
          <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] rounded-xl bg-[var(--bg-canvas)]/75 border border-[var(--border-subtle)] text-center tabular-nums">
            <div className="py-2 px-2">
              <span className="text-[10px] text-[var(--text-muted)] block">
                {t("admin.channels.col_weight")}
              </span>
              <span className="font-mono font-semibold text-xs text-[var(--text-primary)] mt-0.5 block">
                {ch.weight}
              </span>
            </div>
            <div className="py-2 px-2">
              <span className="text-[10px] text-[var(--text-muted)] block">
                {t("admin.channels.col_rpm")}
              </span>
              <span className="font-mono font-semibold text-xs text-[var(--text-primary)] mt-0.5 block">
                {ch.rpm}
              </span>
            </div>
            <div className="py-2 px-2">
              <span className="text-[10px] text-[var(--text-muted)] block">
                {t("admin.channels.col_concurrency")}
              </span>
              <span className="font-mono font-semibold text-xs text-[var(--text-primary)] mt-0.5 block">
                {ch.concurrency}
              </span>
            </div>
          </div>
        </div>

        {/* 卡片底部操作栏 */}
        <div className="px-4 py-2.5 bg-[var(--bg-paper)] border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => handleOpenEditModal(ch)}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
              boundKeys.length > 0
                ? "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                : ch.enabled
                ? "text-[var(--status-warning)] bg-[var(--status-warning)]/10 hover:bg-[var(--status-warning)]/18"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
            }`}
            title={t("admin.channels.edit_btn")}
          >
            <KeyRound
              className={`w-3.5 h-3.5 ${
                boundKeys.length > 0
                  ? "text-[var(--action-primary)]"
                  : ch.enabled
                  ? "text-[var(--status-warning)]"
                  : "text-[var(--text-muted)]"
              }`}
            />
            <span className="tabular-nums">
              {boundKeys.length > 0
                ? t("admin.channels.keys_bound_short", String(boundKeys.length))
                : t("admin.channels.no_keys_short")}
            </span>
          </button>
          <div className="flex items-center gap-1.5">
            <Button
              size="icon"
              variant="outline"
              loading={probingId === ch.id}
              icon={<Zap className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              onClick={() => handleQuickTestChannel(ch)}
              title={t("admin.channels.test_channel_btn")}
              aria-label={t("admin.channels.test_channel_btn")}
              className="h-8 w-8"
            />
            <Button
              size="sm"
              variant="outline"
              icon={<Edit3 className="w-3.5 h-3.5" />}
              onClick={() => handleOpenEditModal(ch)}
              className="whitespace-nowrap shrink-0"
            >
              {t("admin.channels.edit_btn")}
            </Button>
            <Button
              size="icon"
              variant="outline"
              icon={<Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />}
              onClick={() => handleDeleteClick(ch)}
              title={t("admin.channels.delete_btn")}
              aria-label={t("admin.channels.delete_btn")}
              className="h-8 w-8 border-[var(--border-decorative)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger)]/10 text-[var(--status-danger)]"
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col min-h-0 w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={actionError ?? loadError}
        success={noticeSuccess}
        onRetry={actionError == null && loadError != null ? () => void loadData() : undefined}
        onDismiss={dismissNotice}
      />

      {/* 顶部标题栏与全局操作 */}
      <AdminHeader
        title={t("admin.channels.title")}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <SegmentedControl
              size="sm"
              value={viewMode}
              onChange={handleToggleViewMode}
              ariaLabel={t("admin.channels.title")}
              options={[
                {
                  value: "grid",
                  label: <span className="sr-only">{t("admin.channels.title")}</span>,
                  icon: <LayoutGrid className="w-3.5 h-3.5" />,
                },
                {
                  value: "table",
                  label: <span className="sr-only">{t("admin.channels.col_title")}</span>,
                  icon: <List className="w-3.5 h-3.5" />,
                },
              ]}
            />
            <Button
              size="sm"
              variant="outline"
              loading={loading}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={loadData}
              title={t("common.refresh")}
            >
              {t("common.refresh")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus className="w-3.5 h-3.5 text-[var(--action-on-primary)]" />}
              onClick={handleOpenCreateModal}
            >
              {t("admin.channels.add_btn")}
            </Button>
          </div>
        }
      />

      {/* 渠道工作区 */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 p-4 sm:p-6 space-y-4">
          {/* 搜索与筛选控制栏 */}
          <FilterToolbar
            searchQuery={searchQuery}
            onSearchChange={(val) => {
              setSearchQuery(val);
              setPage(1);
            }}
            filters={[
              {
                id: "provider",
                value: selectedProviderFilter,
                options: providerFilterOptions,
                onChange: (val) => {
                  setSelectedProviderFilter(val);
                  setPage(1);
                },
              },
              {
                id: "status",
                value: selectedStatusFilter,
                options: statusFilterOptions,
                onChange: (val) => {
                  setSelectedStatusFilter(val);
                  setPage(1);
                },
              },
            ]}
            showReset={hasActiveFilters}
            onReset={handleResetFilters}
            className="inklore-glass-card p-3 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl shadow-[0_1px_2px_rgba(24,32,26,0.03)]"
          />

          {!loadedOnce && loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {Array.from({ length: 6 }).map((_, idx) => (
                <SkeletonCard key={idx} lines={3} showFooter />
              ))}
            </div>
          ) : paginatedChannels.length === 0 ? (
            <div className="py-10">
              <EmptyState
                icon={<Layers className="w-5 h-5 text-[var(--action-primary)]" />}
                action={
                  hasActiveFilters ? (
                    <Button size="sm" variant="outline" onClick={handleResetFilters}>
                      {t("admin.components.reset_filters")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="primary" onClick={handleOpenCreateModal}>
                      {t("admin.channels.add_btn")}
                    </Button>
                  )
                }
              />
            </div>
          ) : viewMode === "grid" ? (
            /* 卡片网格视图 */
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {paginatedChannels.map(renderChannelCard)}
            </div>
          ) : (
            <>
              {/* Mobile Summary Cards (<640px) even in table mode */}
              <div className="sm:hidden grid grid-cols-1 gap-4">
                {paginatedChannels.map(renderChannelCard)}
              </div>

              {/* Desktop 表格视图 (>=640px) */}
              <div className="inklore-glass-card hidden sm:block rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1080px] text-xs text-left">
                    <thead className="bg-[var(--bg-subtle)]/80 text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider sticky top-0 z-10">
                      <tr>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_provider")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_title")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_model")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_endpoint")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_weight")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_rpm")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_concurrency")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_breaker")}
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap font-semibold">
                          {t("admin.channels.col_status")}
                        </th>
                        <th className="px-4 py-3 text-right whitespace-nowrap font-semibold">
                          {t("admin.channels.col_actions")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                      {paginatedChannels.map((ch) => {
                        const prov = providerMap.get(ch.provider_id);
                        const protoId = normalizeProtocolId(ch.protocol || prov?.protocol);
                        const boundKeys = keyMap.get(ch.id) || [];
                        const probeStatus = probeLatencyMap[ch.id];
                        const isCooling = ch.breaker_state === "open" || ch.breaker_state === "cooling";
                        const breakerKey = "admin.dashboard.breaker_" + (ch.breaker_state || "closed");

                        const rowModels = ch.models || [];
                        const rowProtoSet = new Set<string>();
                        rowModels.forEach((bm) => {
                          const bp = normalizeProtocolId(bm.protocol) || protoId;
                          if (bp) rowProtoSet.add(bp);
                        });
                        if (rowProtoSet.size === 0 && protoId) rowProtoSet.add(protoId);
                        const rowProtocols = Array.from(rowProtoSet);
                        const primaryProto = rowProtocols[0] || protoId || undefined;

                        return (
                          <tr key={ch.id} className="hover:bg-[var(--bg-subtle)]/50 transition-colors">
                            <td className="px-4 py-3.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <ModelBrandIcon
                                  name={ch.title}
                                  provider={getProviderCode(primaryProto) || prov?.code}
                                  protocol={primaryProto}
                                  size={16}
                                />
                                {rowProtocols.length > 0 ? (
                                  rowProtocols.map((rp) => (
                                    <span
                                      key={rp}
                                      className="px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-decorative)]"
                                    >
                                      {formatProtocolLabel(rp, t)}
                                    </span>
                                  ))
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-decorative)]">
                                    {t("admin.dashboard.protocol_unknown")}
                                  </span>
                                )}
                                {probeStatus && (
                                  <span
                                    title={probeStatus.message}
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-medium ${
                                      probeStatus.ok
                                        ? "bg-[var(--status-success)]/12 text-[var(--status-success)]"
                                        : "bg-[var(--status-danger)]/12 text-[var(--status-danger)]"
                                    }`}
                                  >
                                    {probeStatus.ok ? `${probeStatus.ms}ms` : "ERR"}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-[var(--text-primary)]">{ch.title}</span>
                                {boundKeys.length > 0 && (
                                  <span className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-muted)]">
                                    <KeyRound className="w-2.5 h-2.5 text-[var(--action-primary)]" />
                                    {boundKeys.length}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              {rowModels.length > 0 ? (
                                <div className="flex flex-wrap gap-1 max-w-xs">
                                  {rowModels.slice(0, 3).map((bm) => {
                                    const m = modelMap.get(bm.model_id);
                                    const bmProto = normalizeProtocolId(bm.protocol) || protoId || undefined;
                                    const mt = parseExplicitModelType(m?.model_type);
                                    const epPath = getEndpointPath(bmProto, mt);
                                    const resolvedUrl = bmProto ? resolveChannelEndpoint(ch.base_url, bmProto, mt) : ch.base_url;
                                    return (
                                      <span
                                        key={bm.id || `${bm.model_id}:${bmProto || "default"}`}
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-mono bg-[var(--action-primary)]/10 text-[var(--action-primary)] border border-[var(--action-primary)]/20"
                                        title={`${bm.upstream_model || m?.upstream_name || bm.model_id} · ${resolvedUrl}`}
                                      >
                                        <ModelBrandIcon
                                          name={bm.upstream_model || m?.upstream_name}
                                          provider={m?.vendor || getProviderCode(bmProto)}
                                          protocol={bmProto}
                                          size={12}
                                        />
                                        <span>{m?.title || bm.upstream_model || bm.model_id}</span>
                                        {epPath && (
                                          <span className="text-[10px] opacity-80">{epPath}</span>
                                        )}
                                      </span>
                                    );
                                  })}
                                  {rowModels.length > 3 && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-muted)]">
                                      +{rowModels.length - 3}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[var(--text-muted)]">-</span>
                              )}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-[var(--text-muted)] max-w-xs" title={ch.base_url}>
                              <div className="flex items-center gap-1.5">
                                <span className="truncate">{ch.base_url}</span>
                                <CopyButton
                                  text={ch.base_url}
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 shrink-0"
                                  onCopied={() => toast.success(t("ui.copied"))}
                                />
                              </div>
                            </td>
                            <td className="px-4 py-3.5 font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                              {ch.weight}
                            </td>
                            <td className="px-4 py-3.5 font-mono tabular-nums">{ch.rpm}</td>
                            <td className="px-4 py-3.5 font-mono tabular-nums">{ch.concurrency}</td>
                            <td className="px-4 py-3.5">
                              <StatusBadge status={isCooling ? "cooling" : "healthy"} label={t(breakerKey)} />
                            </td>
                            <td className="px-4 py-3.5">
                              {renderEnabledSwitch(ch)}
                            </td>
                            <td className="px-4 py-3.5 text-right">
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  loading={probingId === ch.id}
                                  onClick={() => handleQuickTestChannel(ch)}
                                  title={t("admin.channels.test_channel_btn")}
                                  aria-label={t("admin.channels.test_channel_btn")}
                                >
                                  <Zap className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => handleOpenEditModal(ch)}
                                  title={t("admin.channels.edit_btn")}
                                  aria-label={t("admin.channels.edit_btn")}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => handleDeleteClick(ch)}
                                  title={t("admin.channels.delete_btn")}
                                  aria-label={t("admin.channels.delete_btn")}
                                  className="hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        {/* 分页组件 */}
        <UnifiedPagination
          total={filteredChannels.length}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(newSize) => {
            setPageSize(newSize);
            setPage(1);
          }}
          pageSizeOptions={[12, 24, 48, 96]}
          className="px-4 sm:px-6 border-t border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 shrink-0 mt-auto transition-colors"
        />
      </div>

      {/* 现代模型渠道配置与批量注册模态框 */}
      <ChannelModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        editingChannel={
          editingChannel
            ? channels.find((c) => c.id === editingChannel.id) || editingChannel
            : null
        }
        providers={providers}
        models={models}
        keys={keys}
        pricings={pricings}
        onSuccess={loadData}
      />

      {/* 删除确认对话框 */}
      <ConfirmDialog
        open={deleteConfirmOpen}
        title={t("admin.channels.action_delete")}
        description={
          <div className="space-y-2">
            <p>{t("admin.channels.confirm_delete", channelToDelete?.title || "")}</p>
            {channelToDelete && (keyMap.get(channelToDelete.id)?.length || 0) > 0 && (
              <div
                role="alert"
                className="space-y-2 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning)]/10 p-3 text-left"
              >
                <p>
                  {t(
                    "admin.channels.keys_block_delete",
                    String(keyMap.get(channelToDelete.id)?.length || 0)
                  )}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDeleteConfirmOpen(false);
                    handleOpenEditModal(channelToDelete);
                  }}
                >
                  {t("admin.channels.edit_btn")}
                </Button>
              </div>
            )}
            {deleteError && (
              <p role="alert" className="text-[var(--status-danger)]">
                {deleteError}
              </p>
            )}
          </div>
        }
        confirmText={t("admin.channels.action_delete")}
        cancelText={t("admin.channels.modal_cancel")}
        variant="danger"
        onConfirm={handleExecuteDelete}
        onClose={() => {
          setDeleteConfirmOpen(false);
          setDeleteError(null);
        }}
        loading={deleting}
        confirmDisabled={channelToDelete !== null && (keyMap.get(channelToDelete.id)?.length || 0) > 0}
      />
    </div>
  );
}
