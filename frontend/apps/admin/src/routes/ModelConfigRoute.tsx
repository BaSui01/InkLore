/**
 * @inklore/admin-console - 模型配置、能力治理与定价面板 (ModelConfigRoute)
 * 参考 New-API 模型目录架构：按模型品牌 (Vendor) 组织，独立于渠道协议，
 * 展示完整元数据 (Vendor / Description / Tags / Thinking / Service Tiers)、接入渠道数与最新 CNY/1M 计费定价。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Coins,
  Cpu,
  Edit3,
  Eye,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  FilterToolbar,
  Input,
  Modal,
  ModelBrandIcon,
  UnifiedPagination,
} from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { AdminNotice } from "../components/AdminNotice";
import { AdminHeader } from "../components/AdminHeader";
import { EmptyState } from "../components/EmptyState";
import { ModelStatsOverview } from "../components/ModelStatsOverview";
import { ModelTokenFields } from "../components/ModelTokenFields";
import { StatusBadge } from "../components/StatusBadge";
import {
  LlmChannel,
  LlmModel,
  LlmProvider,
  createLlmModel,
  createLlmPricing,
  deleteLlmModel,
  fetchLlmChannels,
  fetchLlmModels,
  fetchLlmProviders,
  updateLlmModel,
} from "../api/adminApi";
import { useAdminSession } from "../context/AdminSessionContext";
import { navigateAdmin } from "../navigation";
import {
  FLAGSHIP_MODEL_PRESETS_2026,
  MODEL_TYPE_OPTIONS,
  ModelType,
  SERVICE_TIER_OPTIONS,
  ServiceTier,
  THINKING_EFFORT_OPTIONS,
  ThinkingEffort,
  composeModelCapabilities,
  resolveModelClassification,
  toBackendModelType,
} from "../utils/modelCapabilities";
import {
  PRESET_VENDORS,
  ensureVendorProvider,
  inferVendorFromModelName,
} from "../utils/protocolPresets";

function resolveModelVendorCode(m: LlmModel, prov?: LlmProvider): string {
  if (m.vendor && m.vendor.trim()) return m.vendor.trim().toLowerCase();
  const code = (prov?.code || "").trim().toLowerCase();
  if (code) {
    if (code === "gemini" || code.startsWith("gemini_") || code === "google") return "google";
    if (code.startsWith("openai")) return "openai";
    if (code === "anthropic" || code === "claude") return "anthropic";
    if (code === "typesafe") return "typesafe";
    if (code === "deepseek") return "deepseek";
    if (code === "qwen") return "qwen";
  }
  return inferVendorFromModelName(m.upstream_name);
}

function formatVendorDisplay(vendorCode: string): string {
  const preset = PRESET_VENDORS.find((v) => v.code === vendorCode);
  if (preset) return preset.name;
  return vendorCode ? vendorCode.charAt(0).toUpperCase() + vendorCode.slice(1) : "Custom";
}

function formatMicrosYuan(micros?: number | null): string {
  if (micros == null) return "-";
  const yuan = micros / 1_000_000;
  return yuan >= 1 ? yuan.toFixed(2) : yuan.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

export function ModelConfigRoute() {
  const { t } = useTranslation();
  const { isAuthenticated } = useAdminSession();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [noticeSuccess, setNoticeSuccess] = useState<string | null>(null);
  const dismissNotice = useCallback(() => {
    setLoadError(null);
    setActionError(null);
    setNoticeSuccess(null);
  }, []);
  const [submitting, setSubmitting] = useState(false);

  const [models, setModels] = useState<LlmModel[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [channels, setChannels] = useState<LlmChannel[]>([]);

  // 搜索与筛选
  const [modelSearchQuery, setModelSearchQuery] = useState("");
  const [selectedVendorFilter, setSelectedVendorFilter] = useState("all");
  const [selectedTypeFilter, setSelectedTypeFilter] = useState("all");
  const [selectedVisionFilter, setSelectedVisionFilter] = useState("all");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState("all");
  const [selectedChannelFilter, setSelectedChannelFilter] = useState("all");

  // 默认表格视图（高信息密度，可切换卡片视图）
  const [viewModel, setViewModel] = useState<"grid" | "table">(() => {
    return (localStorage.getItem("inklore_admin_models_view") as "grid" | "table") || "table";
  });

  const handleToggleViewModel = (mode: "grid" | "table") => {
    setViewModel(mode);
    localStorage.setItem("inklore_admin_models_view", mode);
  };

  // 分页
  const [modelPage, setModelPage] = useState(1);
  const [modelPageSize, setModelPageSize] = useState(12);

  // 编辑/创建模态框状态
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<LlmModel | null>(null);
  const [formVendor, setFormVendor] = useState<string>("openai");
  const [vendorManuallyChanged, setVendorManuallyChanged] = useState(false);
  const [formModelUpstreamName, setFormModelUpstreamName] = useState("");
  const [formModelTitle, setFormModelTitle] = useState("");
  const [titleManuallyChanged, setTitleManuallyChanged] = useState(false);
  const [formModelDescription, setFormModelDescription] = useState("");
  const [formModelTagsInput, setFormModelTagsInput] = useState("");

  // 类型与能力参数
  const [formModelPrimaryType, setFormModelPrimaryType] = useState<ModelType>("text");
  const [formModelSupportsVision, setFormModelSupportsVision] = useState(false);
  const [formThinkingEfforts, setFormThinkingEfforts] = useState<ThinkingEffort[]>(["off", "low", "medium", "high"]);
  const [formDefaultThinking, setFormDefaultThinking] = useState<ThinkingEffort>("medium");
  const [formServiceTiers, setFormServiceTiers] = useState<ServiceTier[]>(["standard", "fast"]);
  const [formDefaultTier, setFormDefaultTier] = useState<ServiceTier>("standard");

  const [formModelContextWindow, setFormModelContextWindow] = useState("1000000");
  const [formModelMaxOutput, setFormModelMaxOutput] = useState("128000");
  const [formModelEnabled, setFormModelEnabled] = useState(true);

  // 计费定价修订（CNY / 1M Tokens，保存时同步发布定价规则以免运行期 ErrPricing）
  const [formPriceInput, setFormPriceInput] = useState("");
  const [formPriceOutput, setFormPriceOutput] = useState("");
  const [formPriceCache, setFormPriceCache] = useState("");
  const [modelFormError, setModelFormError] = useState<string | null>(null);

  // 删除模型确认
  const [deleteModelConfirmOpen, setDeleteModelConfirmOpen] = useState(false);
  const [modelToDelete, setModelToDelete] = useState<LlmModel | null>(null);
  const [deletingModel, setDeletingModel] = useState(false);
  const [deleteModelError, setDeleteModelError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [m, p, c] = await Promise.all([fetchLlmModels(), fetchLlmProviders(), fetchLlmChannels()]);
      setModels(m);
      setProviders(p);
      setChannels(c);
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
      void loadData();
    }
  }, [loadData, isAuthenticated]);

  const providerMap = useMemo(() => {
    const map = new Map<string, LlmProvider>();
    providers.forEach((p) => map.set(p.id, p));
    return map;
  }, [providers]);

  const modelChannelsMap = useMemo(() => {
    const map = new Map<string, LlmChannel[]>();
    channels.forEach((ch) => {
      const targetModelIds = new Set<string>();
      if (ch.model_id) targetModelIds.add(ch.model_id);
      if (ch.model_ids) ch.model_ids.forEach((id) => targetModelIds.add(id));
      if (ch.models) ch.models.forEach((bm) => targetModelIds.add(bm.model_id));

      targetModelIds.forEach((mid) => {
        const list = map.get(mid) || [];
        list.push(ch);
        map.set(mid, list);
      });
    });
    return map;
  }, [channels]);

  const modelStats = useMemo(() => {
    const total = models.length;
    let llmCount = 0;
    let visionCount = 0;
    let specializedCount = 0;
    let unboundCount = 0;

    models.forEach((m) => {
      const parsed = resolveModelClassification(m.capabilities, m.upstream_name, m.model_type);
      if (parsed.primaryType === "text") {
        llmCount++;
        if (parsed.supportsVision) visionCount++;
      } else {
        specializedCount++;
      }
      const chCount = m.channel_count ?? (modelChannelsMap.get(m.id)?.length || 0);
      if (chCount === 0) unboundCount++;
    });

    return { total, llmCount, visionCount, specializedCount, unboundCount };
  }, [models, modelChannelsMap]);

  const handleOpenCreateModelModal = () => {
    setEditingModel(null);
    setModelFormError(null);
    setFormVendor("openai");
    setVendorManuallyChanged(false);
    setFormModelUpstreamName("");
    setFormModelTitle("");
    setTitleManuallyChanged(false);
    setFormModelDescription("");
    setFormModelTagsInput("");
    setFormModelPrimaryType("text");
    setFormModelSupportsVision(true);
    setFormThinkingEfforts(["off", "low", "medium", "high"]);
    setFormDefaultThinking("medium");
    setFormServiceTiers(["standard", "fast"]);
    setFormDefaultTier("standard");
    setFormModelContextWindow("1000000");
    setFormModelMaxOutput("128000");
    setFormModelEnabled(true);
    setFormPriceInput("");
    setFormPriceOutput("");
    setFormPriceCache("");
    setModelModalOpen(true);
  };

  const handleOpenEditModelModal = (m: LlmModel) => {
    const prov = providerMap.get(m.provider_id);
    setEditingModel(m);
    setModelFormError(null);
    setFormVendor(resolveModelVendorCode(m, prov));
    setVendorManuallyChanged(true);
    setFormModelUpstreamName(m.upstream_name);
    setFormModelTitle(m.title);
    setTitleManuallyChanged(true);
    setFormModelDescription(m.description || "");
    setFormModelTagsInput((m.tags || []).join(", "));

    const parsed = resolveModelClassification(m.capabilities, m.upstream_name, m.model_type);
    setFormModelPrimaryType(parsed.primaryType);
    setFormModelSupportsVision(parsed.supportsVision);
    const effs = (m.supported_thinking_efforts?.length ? m.supported_thinking_efforts : ["off"]) as ThinkingEffort[];
    const tiers = (m.supported_service_tiers?.length ? m.supported_service_tiers : ["standard"]) as ServiceTier[];
    setFormThinkingEfforts(effs);
    setFormDefaultThinking((m.default_thinking_effort as ThinkingEffort) || effs[0] || "off");
    setFormServiceTiers(tiers);
    setFormDefaultTier((m.default_service_tier as ServiceTier) || tiers[0] || "standard");

    setFormModelContextWindow(String(m.context_window || 128000));
    setFormModelMaxOutput(String(m.max_output_tokens || 8192));
    setFormModelEnabled(m.enabled);
    setFormPriceInput("");
    setFormPriceOutput("");
    setFormPriceCache("");
    setModelModalOpen(true);
  };

  const handleUpstreamNameChange = (val: string) => {
    setFormModelUpstreamName(val);
    if (!editingModel && !titleManuallyChanged) {
      setFormModelTitle(val);
    }
    if (!editingModel && !vendorManuallyChanged && val.trim()) {
      setFormVendor(inferVendorFromModelName(val));
    }
  };

  const handleSubmitModel = async () => {
    if (!formModelUpstreamName.trim()) {
      setModelFormError(t("admin.models.err_upstream_required"));
      return;
    }
    if (!formModelTitle.trim()) {
      setModelFormError(t("admin.models.err_title_required"));
      return;
    }

    const windowNum = parseInt(formModelContextWindow, 10);
    const maxOutputNum = parseInt(formModelMaxOutput, 10);
    if (!windowNum || windowNum < 1 || windowNum > 2000000) {
      setModelFormError(t("admin.models.err_context_window_range") || "上下文窗口需在 1 ~ 2,000,000 Tokens 之间");
      return;
    }
    if (!maxOutputNum || maxOutputNum < 1 || maxOutputNum > 400000) {
      setModelFormError("单次最大输出需在 1 ~ 400,000 Tokens 之间");
      return;
    }
    if (maxOutputNum > windowNum) {
      setModelFormError("单次最大输出不能大于上下文窗口大小");
      return;
    }

    const hasPricingDraft =
      formPriceInput.trim() !== "" || formPriceOutput.trim() !== "" || formPriceCache.trim() !== "";
    const parsedInputYuan = Number(formPriceInput || "0");
    const parsedOutputYuan = Number(formPriceOutput || "0");
    const parsedCacheYuan = Number(formPriceCache || "0");
    if (
      hasPricingDraft &&
      (Number.isNaN(parsedInputYuan) ||
        parsedInputYuan < 0 ||
        Number.isNaN(parsedOutputYuan) ||
        parsedOutputYuan < 0 ||
        Number.isNaN(parsedCacheYuan) ||
        parsedCacheYuan < 0)
    ) {
      setModelFormError("定价单价必须为非负数字");
      return;
    }

    setModelFormError(null);
    setActionError(null);
    setNoticeSuccess(null);
    setSubmitting(true);

    try {
      const vendorProv = await ensureVendorProvider(formVendor || "openai", providers);
      const targetProviderId = editingModel?.provider_id || vendorProv.id;

      const hasReasoning = formThinkingEfforts.some((e) => e !== "off");
      const capabilities = composeModelCapabilities(
        formModelPrimaryType,
        formModelSupportsVision,
        hasReasoning
      );
      const isEmbedding = formModelPrimaryType === "embedding";
      const effs = formThinkingEfforts.length > 0 ? formThinkingEfforts : (["off"] as ThinkingEffort[]);
      const tiers = formServiceTiers.length > 0 ? formServiceTiers : (["standard"] as ServiceTier[]);
      const tags = formModelTagsInput
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const basePayload = {
        provider_id: editingModel ? vendorProv.id || targetProviderId : vendorProv.id,
        vendor: formVendor || "openai",
        upstream_name: formModelUpstreamName.trim(),
        title: formModelTitle.trim(),
        description: formModelDescription.trim(),
        tags,
        model_type: toBackendModelType(formModelPrimaryType),
        capabilities,
        supported_thinking_efforts: effs,
        supported_service_tiers: tiers,
        default_thinking_effort: effs.includes(formDefaultThinking) ? formDefaultThinking : effs[0],
        default_service_tier: tiers.includes(formDefaultTier) ? formDefaultTier : tiers[0],
        context_window: windowNum,
        max_output_tokens: maxOutputNum,
        enabled: formModelEnabled,
        embedding_dimensions: isEmbedding ? 1536 : null,
      };

      let savedModel: LlmModel;
      if (editingModel) {
        savedModel = await updateLlmModel(editingModel.id, {
          expected_revision: editingModel.revision,
          ...basePayload,
        });
      } else {
        savedModel = await createLlmModel(basePayload);
      }

      if (hasPricingDraft) {
        await createLlmPricing({
          model_id: savedModel.id,
          currency: "CNY",
          input_micros_per_million: Math.round(parsedInputYuan * 1_000_000),
          output_micros_per_million: Math.round(parsedOutputYuan * 1_000_000),
          cache_micros_per_million: Math.round(parsedCacheYuan * 1_000_000),
          effective_at: new Date().toISOString(),
        });
      }

      setModelModalOpen(false);
      setNoticeSuccess(t("common.success"));
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await loadData();
    } catch (err: unknown) {
      setModelFormError(safeErrorText(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteModelClick = (m: LlmModel) => {
    setModelToDelete(m);
    setDeleteModelError(null);
    setDeleteModelConfirmOpen(true);
  };

  const handleConfirmDeleteModel = async () => {
    if (!modelToDelete) return;
    setDeletingModel(true);
    setDeleteModelError(null);
    try {
      await deleteLlmModel(modelToDelete.id, modelToDelete.revision);
      setDeleteModelConfirmOpen(false);
      setModelToDelete(null);
      setNoticeSuccess(t("common.success"));
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await loadData();
    } catch (err: unknown) {
      setDeleteModelError(safeErrorText(err, t));
    } finally {
      setDeletingModel(false);
    }
  };

  // 按 Vendor 去重后的筛选与展示列表
  const filteredModels = useMemo(() => {
    return models.filter((m) => {
      const prov = providerMap.get(m.provider_id);
      const vendorCode = resolveModelVendorCode(m, prov);
      const channelTitles = (modelChannelsMap.get(m.id) || []).map((c) => c.title.toLowerCase());
      const parsed = resolveModelClassification(m.capabilities, m.upstream_name, m.model_type);

      if (modelSearchQuery.trim()) {
        const q = modelSearchQuery.toLowerCase();
        const matches =
          m.title.toLowerCase().includes(q) ||
          m.upstream_name.toLowerCase().includes(q) ||
          vendorCode.includes(q) ||
          (m.description || "").toLowerCase().includes(q) ||
          (m.tags || []).some((tag) => tag.toLowerCase().includes(q)) ||
          channelTitles.some((title) => title.includes(q));
        if (!matches) return false;
      }

      if (selectedVendorFilter !== "all" && vendorCode !== selectedVendorFilter) {
        return false;
      }
      if (selectedTypeFilter !== "all" && parsed.primaryType !== selectedTypeFilter) {
        return false;
      }
      if (selectedVisionFilter !== "all") {
        if (selectedVisionFilter === "vision" && !parsed.supportsVision) return false;
        if (selectedVisionFilter === "text_only" && (parsed.primaryType !== "text" || parsed.supportsVision)) {
          return false;
        }
      }
      if (selectedStatusFilter !== "all") {
        if (selectedStatusFilter === "enabled" && !m.enabled) return false;
        if (selectedStatusFilter === "disabled" && m.enabled) return false;
      }
      if (selectedChannelFilter !== "all") {
        const count = m.channel_count ?? (modelChannelsMap.get(m.id)?.length || 0);
        if (selectedChannelFilter === "bound" && count === 0) return false;
        if (selectedChannelFilter === "unbound" && count > 0) return false;
      }
      return true;
    });
  }, [
    models,
    modelSearchQuery,
    selectedVendorFilter,
    selectedTypeFilter,
    selectedVisionFilter,
    selectedStatusFilter,
    selectedChannelFilter,
    providerMap,
    modelChannelsMap,
  ]);

  const paginatedModels = useMemo(() => {
    const start = (modelPage - 1) * modelPageSize;
    return filteredModels.slice(start, start + modelPageSize);
  }, [filteredModels, modelPage, modelPageSize]);

  const vendorFilterOptions = useMemo(() => {
    const opts = [{ label: t("admin.components.filter_provider"), value: "all" }];
    PRESET_VENDORS.forEach((v) => {
      opts.push({ label: v.name, value: v.code });
    });
    return opts;
  }, [t]);

  const typeFilterOptions = useMemo(() => {
    const opts = [{ label: t("admin.models.filter_type"), value: "all" }];
    MODEL_TYPE_OPTIONS.forEach((tp) => {
      opts.push({ label: t(tp.labelKey), value: tp.id });
    });
    return opts;
  }, [t]);

  const visionFilterOptions = useMemo(
    () => [
      { label: t("admin.models.filter_vision_all"), value: "all" },
      { label: t("admin.models.filter_vision_yes"), value: "vision" },
      { label: t("admin.models.filter_vision_no"), value: "text_only" },
    ],
    [t]
  );

  const statusFilterOptions = useMemo(
    () => [
      { label: t("admin.components.filter_status"), value: "all" },
      { label: t("admin.components.status_enabled"), value: "enabled" },
      { label: t("admin.components.status_disabled"), value: "disabled" },
    ],
    [t]
  );

  const channelFilterOptions = useMemo(
    () => [
      { label: t("admin.models.filter_channels_all"), value: "all" },
      { label: t("admin.models.filter_channels_bound"), value: "bound" },
      { label: t("admin.models.filter_channels_unbound"), value: "unbound" },
    ],
    [t]
  );

  const hasModelFilters =
    modelSearchQuery !== "" ||
    selectedVendorFilter !== "all" ||
    selectedTypeFilter !== "all" ||
    selectedVisionFilter !== "all" ||
    selectedStatusFilter !== "all" ||
    selectedChannelFilter !== "all";

  const handleResetModelFilters = () => {
    setModelSearchQuery("");
    setSelectedVendorFilter("all");
    setSelectedTypeFilter("all");
    setSelectedVisionFilter("all");
    setSelectedStatusFilter("all");
    setSelectedChannelFilter("all");
    setModelPage(1);
  };

  return (
    <div className="flex-1 flex flex-col h-full min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={actionError ?? loadError}
        success={noticeSuccess}
        onRetry={actionError == null && loadError != null ? () => void loadData() : undefined}
        onDismiss={dismissNotice}
      />

      <AdminHeader
        title={t("admin.models.title")}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)]">
              <button
                type="button"
                onClick={() => handleToggleViewModel("table")}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  viewModel === "table"
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs font-semibold"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title={t("admin.models.view_table")}
                aria-label={t("admin.models.view_table")}
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleToggleViewModel("grid")}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  viewModel === "grid"
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs font-semibold"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title={t("admin.models.view_grid")}
                aria-label={t("admin.models.view_grid")}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>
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
            <Button
              size="sm"
              variant="primary"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={handleOpenCreateModelModal}
            >
              {t("admin.models.add_model_btn")}
            </Button>
          </div>
        }
      />

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-4">
          <ModelStatsOverview stats={modelStats} />

          <FilterToolbar
            searchQuery={modelSearchQuery}
            onSearchChange={(val) => {
              setModelSearchQuery(val);
              setModelPage(1);
            }}
            filters={[
              {
                id: "vendor",
                value: selectedVendorFilter,
                options: vendorFilterOptions,
                onChange: (val) => {
                  setSelectedVendorFilter(val);
                  setModelPage(1);
                },
              },
              {
                id: "type",
                value: selectedTypeFilter,
                options: typeFilterOptions,
                onChange: (val) => {
                  setSelectedTypeFilter(val);
                  setModelPage(1);
                },
              },
              {
                id: "vision",
                value: selectedVisionFilter,
                options: visionFilterOptions,
                onChange: (val) => {
                  setSelectedVisionFilter(val);
                  setModelPage(1);
                },
              },
              {
                id: "status",
                value: selectedStatusFilter,
                options: statusFilterOptions,
                onChange: (val) => {
                  setSelectedStatusFilter(val);
                  setModelPage(1);
                },
              },
              {
                id: "channels",
                value: selectedChannelFilter,
                options: channelFilterOptions,
                onChange: (val) => {
                  setSelectedChannelFilter(val);
                  setModelPage(1);
                },
              },
            ]}
            showReset={hasModelFilters}
            onReset={handleResetModelFilters}
            className="p-3 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl shadow-[0_1px_2px_rgba(24,32,26,0.03)]"
          />

          {paginatedModels.length === 0 ? (
            <div className="py-10">
              <EmptyState
                icon={<Cpu className="w-5 h-5 text-[var(--action-primary)]" />}
                action={
                  hasModelFilters ? (
                    <Button size="sm" variant="outline" onClick={handleResetModelFilters}>
                      {t("common.reset_filters")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Plus className="w-3.5 h-3.5" />}
                      onClick={handleOpenCreateModelModal}
                    >
                      {t("admin.models.add_model_btn")}
                    </Button>
                  )
                }
              />
            </div>
          ) : viewModel === "grid" ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {paginatedModels.map((m) => {
                const prov = providerMap.get(m.provider_id);
                const vendorCode = resolveModelVendorCode(m, prov);
                const boundChannels = modelChannelsMap.get(m.id) || [];
                const chCount = m.channel_count ?? boundChannels.length;
                const parsed = resolveModelClassification(m.capabilities, m.upstream_name, m.model_type);
                const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === parsed.primaryType);
                const pricing = m.latest_pricing;

                return (
                  <div
                    key={m.id}
                    className="group rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] hover:border-[var(--action-primary)]/50 shadow-[0_1px_2px_rgba(24,32,26,0.03)] hover:shadow-md transition-all duration-150 flex flex-col justify-between overflow-hidden"
                  >
                    <div className="p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <ModelBrandIcon
                          name={m.upstream_name}
                          provider={vendorCode}
                          size={18}
                          withTile
                        />
                        <div className="min-w-0">
                          <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate" title={m.title}>
                            {m.title}
                          </h3>
                          <p className="text-[11px] font-mono text-[var(--text-muted)] truncate mt-0.5" title={m.upstream_name}>
                            {m.upstream_name}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        <StatusBadge status={m.enabled ? "enabled" : "disabled"} />
                        <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                          {formatVendorDisplay(vendorCode)}
                        </span>
                      </div>
                    </div>

                    <div className="p-4 space-y-3 flex-1 text-xs">
                      {m.description && (
                        <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">{m.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="default" size="sm" className="font-medium">
                          {typeOpt ? t(typeOpt.labelKey) : parsed.primaryType}
                        </Badge>
                        {parsed.primaryType === "text" && (
                          <Badge
                            variant={parsed.supportsVision ? "success" : "secondary"}
                            size="sm"
                            className="gap-1 font-semibold"
                          >
                            {parsed.supportsVision && <Eye className="w-3 h-3" />}
                            <span>
                              {parsed.supportsVision
                                ? t("admin.models.vision_supported")
                                : t("admin.models.vision_unsupported")}
                            </span>
                          </Badge>
                        )}
                        {(m.tags || []).slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-muted)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-subtle)] tabular-nums">
                        <div className="p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                          <span className="text-[10px] text-[var(--text-muted)] block">
                            {t("admin.models.col_context_window")}
                          </span>
                          <span className="font-mono font-semibold text-xs text-[var(--text-primary)]">
                            {m.context_window >= 1_000_000
                              ? `${(m.context_window / 1_000_000).toFixed(m.context_window % 1_000_000 === 0 ? 0 : 1)}M`
                              : `${Math.round(m.context_window / 1024)}K`}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                          <span className="text-[10px] text-[var(--text-muted)] block">
                            {t("admin.models.col_max_output")}
                          </span>
                          <span className="font-mono font-semibold text-xs text-[var(--text-primary)]">
                            {m.max_output_tokens >= 1_000_000
                              ? `${(m.max_output_tokens / 1_000_000).toFixed(m.max_output_tokens % 1_000_000 === 0 ? 0 : 1)}M`
                              : `${Math.round(m.max_output_tokens / 1024)}K`}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                          <span className="text-[10px] text-[var(--text-muted)] block">
                            {t("admin.models.col_pricing")}
                          </span>
                          {pricing ? (
                            <span className="font-mono font-semibold text-[11px] text-[var(--text-primary)]">
                              ¥{formatMicrosYuan(pricing.input_micros_per_million)}/{formatMicrosYuan(pricing.output_micros_per_million)}
                            </span>
                          ) : (
                            <span className="text-[10px] font-medium text-[var(--status-warning)]">
                              {t("admin.models.pricing_unset")}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-[var(--text-muted)] font-medium">
                          {t("admin.models.col_channels")}
                        </span>
                        {chCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => navigateAdmin("channels")}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--action-primary)]/10 text-[var(--action-primary)] border border-[var(--action-primary)]/20 hover:bg-[var(--action-primary)]/20 transition-colors cursor-pointer"
                            title={boundChannels.map((c) => c.title).join(", ")}
                          >
                            <span>{t("admin.models.channels_count", String(chCount))}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => navigateAdmin("channels")}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--status-warning)]/10 text-[var(--status-warning)] border border-[var(--status-warning)]/30 hover:bg-[var(--status-warning)]/20 transition-colors cursor-pointer"
                          >
                            <span>{t("admin.models.no_channels")}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="px-4 py-3 bg-[var(--bg-paper)] border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        icon={<Edit3 className="w-3.5 h-3.5" />}
                        onClick={() => handleOpenEditModelModal(m)}
                      >
                        {t("common.edit")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />}
                        onClick={() => handleDeleteModelClick(m)}
                        className="hover:bg-[var(--status-danger)]/10 text-[var(--status-danger)]"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-[var(--bg-subtle)]/80 border-b border-[var(--border-decorative)] text-[var(--text-secondary)] font-semibold z-10 font-mono">
                    <tr>
                      <th className="p-3.5 whitespace-nowrap min-w-[190px]">{t("admin.models.col_title")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[110px]">{t("admin.models.col_provider")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[110px]">{t("admin.models.col_type")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[130px]">{t("admin.models.col_pricing")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[110px]">{t("admin.models.col_channels")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[95px]">
                        {t("admin.models.col_context_window")}
                      </th>
                      <th className="p-3.5 whitespace-nowrap min-w-[95px]">{t("admin.models.col_readiness")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[80px]">{t("admin.models.col_status")}</th>
                      <th className="p-3.5 text-right whitespace-nowrap min-w-[90px]">{t("admin.models.col_actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {paginatedModels.map((m) => {
                      const prov = providerMap.get(m.provider_id);
                      const vendorCode = resolveModelVendorCode(m, prov);
                      const boundChannels = modelChannelsMap.get(m.id) || [];
                      const chCount = m.channel_count ?? boundChannels.length;
                      const parsed = resolveModelClassification(m.capabilities, m.upstream_name, m.model_type);
                      const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === parsed.primaryType);
                      const pricing = m.latest_pricing;
                      const isReady = chCount > 0 && Boolean(pricing) && m.enabled;

                      return (
                        <tr
                          key={m.id}
                          className="hover:bg-[var(--bg-subtle)]/50 transition-colors group"
                        >
                          <td className="p-3.5">
                            <div className="flex items-start gap-2.5">
                              <ModelBrandIcon
                                name={m.upstream_name}
                                provider={vendorCode}
                                size={18}
                                className="mt-0.5 shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-[var(--text-primary)] truncate">
                                  {m.title}
                                </div>
                                <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">
                                  {m.upstream_name}
                                </div>
                                {(m.tags || []).length > 0 && (
                                  <div className="flex flex-wrap gap-1 mt-1">
                                    {(m.tags || []).slice(0, 3).map((tag) => (
                                      <span
                                        key={tag}
                                        className="px-1.5 py-0.2 rounded text-[10px] bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-muted)]"
                                      >
                                        {tag}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            <span className="font-medium text-[var(--text-primary)]">
                              {formatVendorDisplay(vendorCode)}
                            </span>
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="default" size="sm">
                                {typeOpt ? t(typeOpt.labelKey) : parsed.primaryType}
                              </Badge>
                              {parsed.primaryType === "text" && parsed.supportsVision && (
                                <Badge variant="success" size="sm" className="gap-1">
                                  <Eye className="w-3 h-3" />
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="p-3.5 font-mono tabular-nums whitespace-nowrap">
                            {pricing ? (
                              <span className="text-[var(--text-primary)]">
                                ¥{formatMicrosYuan(pricing.input_micros_per_million)} / ¥
                                {formatMicrosYuan(pricing.output_micros_per_million)}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleOpenEditModelModal(m)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-sans font-medium bg-[var(--status-warning)]/12 text-[var(--status-warning)] border border-[var(--status-warning)]/30 hover:bg-[var(--status-warning)]/20 cursor-pointer"
                              >
                                <AlertTriangle className="w-3 h-3" />
                                <span>{t("admin.models.pricing_unset")}</span>
                              </button>
                            )}
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            {chCount > 0 ? (
                              <button
                                type="button"
                                onClick={() => navigateAdmin("channels")}
                                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--action-primary)]/10 text-[var(--action-primary)] border border-[var(--action-primary)]/20 hover:bg-[var(--action-primary)]/20 transition-colors cursor-pointer"
                                title={boundChannels.map((c) => c.title).join(", ")}
                              >
                                <span>{t("admin.models.channels_count", String(chCount))}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => navigateAdmin("channels")}
                                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--status-warning)]/10 text-[var(--status-warning)] border border-[var(--status-warning)]/30 hover:bg-[var(--status-warning)]/20 transition-colors cursor-pointer"
                              >
                                <span>{t("admin.models.no_channels")}</span>
                              </button>
                            )}
                          </td>
                          <td className="p-3.5 font-mono tabular-nums whitespace-nowrap">
                            {Math.round((m.context_window || 0) / 1024)}K / {Math.round((m.max_output_tokens || 0) / 1024)}K
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            {isReady ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--status-success)]/12 text-[var(--status-success)]">
                                {t("admin.models.readiness_ready")}
                              </span>
                            ) : (
                              <span className="text-[10px] text-[var(--text-muted)]">
                                {!pricing ? t("admin.models.pricing_unset") : chCount === 0 ? t("admin.models.no_channels") : t("admin.components.status_disabled")}
                              </span>
                            )}
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            <StatusBadge status={m.enabled ? "enabled" : "disabled"} />
                          </td>
                          <td className="p-3.5 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={() => handleOpenEditModelModal(m)}
                                title={t("common.edit")}
                                aria-label={t("common.edit")}
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={() => handleDeleteModelClick(m)}
                                title={t("common.delete")}
                                aria-label={t("common.delete")}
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
          )}
        </div>

        <UnifiedPagination
          page={modelPage}
          pageSize={modelPageSize}
          total={filteredModels.length}
          onPageChange={setModelPage}
          onPageSizeChange={(size) => {
            setModelPageSize(size);
            setModelPage(1);
          }}
          className="px-4 sm:px-6 border-t border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 shrink-0 mt-auto transition-colors"
        />
      </div>

      {/* Model Create/Edit Modal (Centered, No Drawer) */}
      <Modal
        open={modelModalOpen}
        onClose={() => !submitting && setModelModalOpen(false)}
        title={editingModel ? t("admin.models.modal_edit_title") : t("admin.models.modal_create_title")}
        maxWidth="2xl"
      >
        <div className="space-y-4 text-xs text-[var(--text-primary)]">
          {modelFormError && (
            <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium">
              {modelFormError}
            </div>
          )}

          {/* 旗舰模型一键预设 */}
          <div className="space-y-1.5">
            <label className="font-semibold text-[var(--text-secondary)]">
              2026.12 官方旗舰快捷预设（点击填充，各项参数均可自由调整）
            </label>
            <div className="flex flex-wrap gap-1.5">
              {FLAGSHIP_MODEL_PRESETS_2026.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setFormModelUpstreamName(preset.upstreamName);
                    setFormModelTitle(preset.title);
                    setTitleManuallyChanged(true);
                    setFormVendor(inferVendorFromModelName(preset.upstreamName));
                    setVendorManuallyChanged(false);
                    setFormModelPrimaryType(preset.primaryType);
                    setFormModelSupportsVision(preset.supportsVision);
                    setFormModelContextWindow(String(preset.contextWindow));
                    setFormModelMaxOutput(String(preset.maxOutputTokens));
                    setFormThinkingEfforts(preset.thinkingEfforts);
                    setFormDefaultThinking(preset.defaultThinking);
                    setFormServiceTiers(preset.serviceTiers);
                    setFormDefaultTier(preset.defaultTier);
                  }}
                  className="rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--action-primary)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                >
                  {preset.title}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.vendor_label")}
              </label>
              <select
                value={formVendor}
                onChange={(e) => {
                  setFormVendor(e.target.value);
                  setVendorManuallyChanged(true);
                }}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] transition-colors cursor-pointer text-xs"
              >
                {PRESET_VENDORS.map((v) => (
                  <option key={v.code} value={v.code}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.modal_upstream_name")}
              </label>
              <Input
                value={formModelUpstreamName}
                onChange={(e) => handleUpstreamNameChange(e.target.value)}
                placeholder={t("admin.models.modal_upstream_name_ph")}
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.modal_title_label")}
              </label>
              <Input
                value={formModelTitle}
                onChange={(e) => {
                  setFormModelTitle(e.target.value);
                  setTitleManuallyChanged(true);
                }}
                placeholder={t("admin.models.modal_title_ph")}
              />
            </div>
          </div>

          {/* 简介与标签元数据 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.tags_label")}
              </label>
              <Input
                value={formModelTagsInput}
                onChange={(e) => setFormModelTagsInput(e.target.value)}
                placeholder={t("admin.models.tags_ph")}
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.description_label")}
              </label>
              <Input
                value={formModelDescription}
                onChange={(e) => setFormModelDescription(e.target.value)}
                placeholder={t("admin.models.description_ph")}
              />
            </div>
          </div>

          {/* 模型类型 */}
          <div className="space-y-1.5">
            <label className="font-semibold text-[var(--text-secondary)]">
              {t("admin.models.section_type")}
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {MODEL_TYPE_OPTIONS.map((tp) => {
                const isSelected = formModelPrimaryType === tp.id;
                return (
                  <button
                    key={tp.id}
                    type="button"
                    onClick={() => {
                      setFormModelPrimaryType(tp.id);
                      if (tp.id === "embedding") {
                        setFormModelContextWindow("8192");
                        setFormModelMaxOutput("2048");
                      }
                    }}
                    className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)] text-[var(--action-primary)] shadow-xs"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[11px] truncate">{t(tp.labelKey)}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--action-primary)]" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {formModelPrimaryType === "text" && (
            <div className="space-y-1.5">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.section_core_capabilities")}
              </label>
              <div
                onClick={() => setFormModelSupportsVision(!formModelSupportsVision)}
                className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${
                  formModelSupportsVision
                    ? "bg-[var(--status-success)]/10 border-[var(--status-success)]/40 shadow-xs"
                    : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className={`w-6 h-6 rounded-lg flex items-center justify-center ${
                      formModelSupportsVision
                        ? "bg-[var(--status-success)]/20 text-[var(--status-success)]"
                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </div>
                  <span
                    className={`font-semibold text-xs ${
                      formModelSupportsVision ? "text-[var(--status-success)]" : "text-[var(--text-primary)]"
                    }`}
                  >
                    {t("admin.models.vision_toggle_label")}
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={formModelSupportsVision}
                  onChange={() => {}}
                  className="rounded accent-[var(--action-primary)] cursor-pointer h-4 w-4 pointer-events-none"
                />
              </div>
            </div>
          )}

          <ModelTokenFields
            formModelContextWindow={formModelContextWindow}
            formModelMaxOutput={formModelMaxOutput}
            setFormModelContextWindow={setFormModelContextWindow}
            setFormModelMaxOutput={setFormModelMaxOutput}
          />

          {(formModelPrimaryType === "text" || formModelPrimaryType === "decision") && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text-secondary)]">支持的思考强度档位</span>
                  <select
                    value={formDefaultThinking}
                    onChange={(e) => setFormDefaultThinking(e.target.value as ThinkingEffort)}
                    className="rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] px-1.5 py-0.5 text-[11px]"
                    title="默认思考档位"
                  >
                    {formThinkingEfforts.map((eff) => (
                      <option key={eff} value={eff}>
                        默认：{THINKING_EFFORT_OPTIONS.find((x) => x.id === eff)?.label ?? eff}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {THINKING_EFFORT_OPTIONS.map((opt) => {
                    const active = formThinkingEfforts.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          const next = active
                            ? formThinkingEfforts.filter((x) => x !== opt.id)
                            : [...formThinkingEfforts, opt.id];
                          if (next.length === 0) return;
                          setFormThinkingEfforts(next);
                          if (!next.includes(formDefaultThinking)) setFormDefaultThinking(next[0]);
                        }}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold cursor-pointer transition-colors ${
                          active
                            ? "border-[var(--accent-gold)] bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)]"
                            : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text-secondary)]">支持的服务速度档位</span>
                  <select
                    value={formDefaultTier}
                    onChange={(e) => setFormDefaultTier(e.target.value as ServiceTier)}
                    className="rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] px-1.5 py-0.5 text-[11px]"
                    title="默认速度档位"
                  >
                    {formServiceTiers.map((tier) => (
                      <option key={tier} value={tier}>
                        默认：{SERVICE_TIER_OPTIONS.find((x) => x.id === tier)?.label ?? tier}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SERVICE_TIER_OPTIONS.map((opt) => {
                    const active = formServiceTiers.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          const next = active
                            ? formServiceTiers.filter((x) => x !== opt.id)
                            : [...formServiceTiers, opt.id];
                          if (next.length === 0) return;
                          setFormServiceTiers(next);
                          if (!next.includes(formDefaultTier)) setFormDefaultTier(next[0]);
                        }}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold cursor-pointer transition-colors ${
                          active
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                            : "border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 计费定价版本发布区（打通预算扣费死锁） */}
          <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Coins className="w-3.5 h-3.5 text-[var(--status-warning)]" />
                <span>{t("admin.models.pricing_section_title")}</span>
              </div>
              {editingModel?.latest_pricing ? (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--status-success)]/12 text-[var(--status-success)]">
                  {t(
                    "admin.models.pricing_current_badge",
                    formatMicrosYuan(editingModel.latest_pricing.input_micros_per_million),
                    formatMicrosYuan(editingModel.latest_pricing.output_micros_per_million)
                  )}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--status-warning)]/12 text-[var(--status-warning)]">
                  {t("admin.models.pricing_missing_warn")}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>{t("admin.models.pricing_input_label")}</span>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={formPriceInput}
                  onChange={(e) => setFormPriceInput(e.target.value)}
                  placeholder={
                    editingModel?.latest_pricing
                      ? formatMicrosYuan(editingModel.latest_pricing.input_micros_per_million)
                      : "e.g. 10.00"
                  }
                  className="font-mono h-8"
                />
              </label>
              <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>{t("admin.models.pricing_output_label")}</span>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={formPriceOutput}
                  onChange={(e) => setFormPriceOutput(e.target.value)}
                  placeholder={
                    editingModel?.latest_pricing
                      ? formatMicrosYuan(editingModel.latest_pricing.output_micros_per_million)
                      : "e.g. 30.00"
                  }
                  className="font-mono h-8"
                />
              </label>
              <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>{t("admin.models.pricing_cache_label")}</span>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={formPriceCache}
                  onChange={(e) => setFormPriceCache(e.target.value)}
                  placeholder={
                    editingModel?.latest_pricing
                      ? formatMicrosYuan(editingModel.latest_pricing.cache_micros_per_million)
                      : "e.g. 2.50"
                  }
                  className="font-mono h-8"
                />
              </label>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">{t("admin.models.pricing_publish_hint")}</p>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              id="model_enabled"
              checked={formModelEnabled}
              onChange={(e) => setFormModelEnabled(e.target.checked)}
              className="rounded accent-[var(--action-primary)] cursor-pointer h-3.5 w-3.5"
            />
            <label htmlFor="model_enabled" className="cursor-pointer font-medium text-xs">
              {t("admin.models.modal_enabled")}
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--border-decorative)]">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setModelModalOpen(false)}
              disabled={submitting}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleSubmitModel}
              disabled={submitting}
            >
              {submitting ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteModelConfirmOpen}
        title={t("admin.models.modal_edit_title")}
        description={
          <div className="space-y-2">
            <p>{t("admin.models.confirm_delete", modelToDelete?.title || "")}</p>
            <p className="text-xs text-[var(--status-danger)]">
              {t("admin.models.confirm_delete_cascade")}
            </p>
            {deleteModelError && (
              <p className="text-xs text-[var(--status-danger)] font-medium">
                {deleteModelError}
              </p>
            )}
          </div>
        }
        confirmText={t("common.delete")}
        cancelText={t("common.cancel")}
        variant="danger"
        loading={deletingModel}
        onConfirm={handleConfirmDeleteModel}
        onClose={() => !deletingModel && setDeleteModelConfirmOpen(false)}
      />
    </div>
  );
}
