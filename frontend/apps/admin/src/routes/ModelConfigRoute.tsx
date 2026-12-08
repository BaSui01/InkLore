/**
 * @inklore/admin-console - 模型配置、能力治理与定价面板 (ModelConfigRoute)
 * 严格遵循单标准架构：显式指定 provider_id、vendor、model_type、capabilities、metadata 与三元 Token 约束，
 * 零名称子串猜测、零静默供应商创建、零隐式默认值回退。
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
import {
  ModelTokenFields,
  validateModelTokenTernary,
} from "../components/ModelTokenFields";
import { StatusBadge } from "../components/StatusBadge";
import {
  LlmChannel,
  LlmModel,
  LlmProvider,
  ProviderProtocol,
  createLlmModel,
  createLlmPricing,
  createLlmProvider,
  deleteLlmModel,
  fetchLlmChannels,
  fetchLlmModels,
  fetchLlmProviders,
  updateLlmModel,
} from "../api/adminApi";
import { useAdminSession } from "../context/AdminSessionContext";
import { navigateAdmin } from "../navigation";
import {
  EMBEDDING_DIMENSION_PRESETS,
  GeminiThinkingMode,
  IMAGE_API_MODES,
  ImageApiMode,
  MODEL_TYPE_OPTIONS,
  ModelType,
  RERANK_WIRE_FORMATS,
  RerankWireFormat,
  SERVICE_TIER_OPTIONS,
  ServiceTier,
  THINKING_EFFORT_OPTIONS,
  ThinkingEffort,
  composeModelCapabilities,
  hasCapability,
  hasVisionCapability,
  isProviderCompatibleWithModelType,
  parseExplicitModelType,
  readMetadataBoolean,
  readMetadataString,
  requiresZeroOutputTokens,
  supportsVisionForModelType,
} from "../utils/modelCapabilities";
import {
  PRESET_VENDORS,
  PROVIDER_PROTOCOLS,
} from "../utils/protocolPresets";

function formatVendorDisplay(vendorCode: string): string {
  const lower = vendorCode.trim().toLowerCase();
  const preset = PRESET_VENDORS.find((v) => v.code === lower);
  if (preset) return preset.name;
  return vendorCode
    ? vendorCode.charAt(0).toUpperCase() + vendorCode.slice(1)
    : "-";
}

function formatTokenShort(tokens: number): string {
  if (!Number.isFinite(tokens)) return "-";
  if (tokens === 0) return "0";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (tokens >= 1024) {
    return `${Math.round(tokens / 1024)}K`;
  }
  return String(tokens);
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

  // 视图切换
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

  // 编辑/创建模型模态框状态
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<LlmModel | null>(null);
  const [formProviderId, setFormProviderId] = useState("");
  const [formVendor, setFormVendor] = useState("");
  const [formModelUpstreamName, setFormModelUpstreamName] = useState("");
  const [formModelTitle, setFormModelTitle] = useState("");
  const [titleManuallyChanged, setTitleManuallyChanged] = useState(false);
  const [formModelDescription, setFormModelDescription] = useState("");
  const [formModelTagsInput, setFormModelTagsInput] = useState("");

  // 显式类型与能力参数
  const [formModelPrimaryType, setFormModelPrimaryType] = useState<ModelType>("llm");
  const [formModelSupportsVision, setFormModelSupportsVision] = useState(false);
  const [formCapTools, setFormCapTools] = useState(false);
  const [formCapStructured, setFormCapStructured] = useState(false);
  const [formCapReasoning, setFormCapReasoning] = useState(false);

  const [formThinkingEfforts, setFormThinkingEfforts] = useState<ThinkingEffort[]>(["off"]);
  const [formDefaultThinking, setFormDefaultThinking] = useState<ThinkingEffort>("off");
  const [formServiceTiers, setFormServiceTiers] = useState<ServiceTier[]>(["standard"]);
  const [formDefaultTier, setFormDefaultTier] = useState<ServiceTier>("standard");

  // 三元 Token 参数
  const [formModelContextWindow, setFormModelContextWindow] = useState("");
  const [formModelMaxOutput, setFormModelMaxOutput] = useState("");
  const [formModelEnabled, setFormModelEnabled] = useState(true);

  // 类型专有元数据与嵌入维度
  const [formImageApiMode, setFormImageApiMode] = useState<ImageApiMode>("openai_images");
  const [formEmbeddingDims, setFormEmbeddingDims] = useState("1536");
  const [formSupportsTaskType, setFormSupportsTaskType] = useState(false);
  const [formRequiresL2Norm, setFormRequiresL2Norm] = useState(false);
  const [formRerankWireFormat, setFormRerankWireFormat] = useState<RerankWireFormat>("cohere_v2");
  const [formGeminiThinkingMode, setFormGeminiThinkingMode] = useState<"" | GeminiThinkingMode>("");

  // billingexpr v1 定价
  const [formPricingCurrency, setFormPricingCurrency] = useState<"USD" | "CNY">("USD");
  const [formPricingExpr, setFormPricingExpr] = useState("");
  const [modelFormError, setModelFormError] = useState<string | null>(null);

  // 快速创建 Provider 子模态框（显式创建，零静默后台创建）
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [newProvCode, setNewProvCode] = useState("");
  const [newProvTitle, setNewProvTitle] = useState("");
  const [newProvProtocol, setNewProvProtocol] = useState<ProviderProtocol>("openai");
  const [newProvEnabled, setNewProvEnabled] = useState(true);
  const [creatingProvider, setCreatingProvider] = useState(false);
  const [providerFormError, setProviderFormError] = useState<string | null>(null);

  // 删除模型确认
  const [deleteModelConfirmOpen, setDeleteModelConfirmOpen] = useState(false);
  const [modelToDelete, setModelToDelete] = useState<LlmModel | null>(null);
  const [deletingModel, setDeletingModel] = useState(false);
  const [deleteModelError, setDeleteModelError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [m, p, c] = await Promise.all([
        fetchLlmModels(),
        fetchLlmProviders(),
        fetchLlmChannels(),
      ]);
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

  const selectedProvider = useMemo(
    () => providerMap.get(formProviderId),
    [providerMap, formProviderId]
  );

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
    let unboundCount = 0;

    models.forEach((m) => {
      const mt = parseExplicitModelType(m.model_type);
      if (mt === "llm") llmCount++;
      if (hasVisionCapability(m.capabilities)) visionCount++;
      const chCount = m.channel_count ?? (modelChannelsMap.get(m.id)?.length || 0);
      if (chCount === 0) unboundCount++;
    });

    return { total, llmCount, visionCount, unboundCount };
  }, [models, modelChannelsMap]);

  const handleOpenCreateModelModal = () => {
    setEditingModel(null);
    setModelFormError(null);
    const firstProv = providers[0];
    setFormProviderId(firstProv?.id || "");
    setFormVendor(firstProv?.code || "");
    setFormModelUpstreamName("");
    setFormModelTitle("");
    setTitleManuallyChanged(false);
    setFormModelDescription("");
    setFormModelTagsInput("");
    setFormModelPrimaryType("llm");
    setFormModelSupportsVision(false);
    setFormCapTools(false);
    setFormCapStructured(false);
    setFormCapReasoning(false);
    setFormThinkingEfforts(["off"]);
    setFormDefaultThinking("off");
    setFormServiceTiers(["standard"]);
    setFormDefaultTier("standard");
    setFormModelContextWindow("");
    setFormModelMaxOutput("");
    setFormModelEnabled(true);
    setFormImageApiMode("openai_images");
    setFormEmbeddingDims("1536");
    setFormSupportsTaskType(false);
    setFormRequiresL2Norm(false);
    setFormRerankWireFormat("cohere_v2");
    setFormGeminiThinkingMode("");
    setFormPricingCurrency("USD");
    setFormPricingExpr("");
    setModelModalOpen(true);
  };

  const handleOpenEditModelModal = (m: LlmModel) => {
    const mt = parseExplicitModelType(m.model_type) || "llm";
    setEditingModel(m);
    setModelFormError(null);
    setFormProviderId(m.provider_id);
    setFormVendor(m.vendor || "");
    setFormModelUpstreamName(m.upstream_name);
    setFormModelTitle(m.title);
    setTitleManuallyChanged(true);
    setFormModelDescription(m.description || "");
    setFormModelTagsInput((m.tags || []).join(", "));

    setFormModelPrimaryType(mt);
    setFormModelSupportsVision(hasVisionCapability(m.capabilities));
    setFormCapTools(hasCapability(m.capabilities, "tools"));
    setFormCapStructured(hasCapability(m.capabilities, "structured"));
    setFormCapReasoning(hasCapability(m.capabilities, "reasoning"));

    const effs = (
      m.supported_thinking_efforts?.length ? m.supported_thinking_efforts : ["off"]
    ) as ThinkingEffort[];
    const tiers = (
      m.supported_service_tiers?.length ? m.supported_service_tiers : ["standard"]
    ) as ServiceTier[];
    setFormThinkingEfforts(effs);
    setFormDefaultThinking((m.default_thinking_effort as ThinkingEffort) || effs[0]);
    setFormServiceTiers(tiers);
    setFormDefaultTier((m.default_service_tier as ServiceTier) || tiers[0]);

    setFormModelContextWindow(String(m.context_window));
    setFormModelMaxOutput(String(m.max_output_tokens));
    setFormModelEnabled(m.enabled);

    const imgMode = readMetadataString(m.metadata, "image_api_mode");
    setFormImageApiMode(
      (IMAGE_API_MODES as readonly string[]).includes(imgMode)
        ? (imgMode as ImageApiMode)
        : "openai_images"
    );
    setFormEmbeddingDims(
      m.embedding_dimensions != null ? String(m.embedding_dimensions) : ""
    );
    setFormSupportsTaskType(readMetadataBoolean(m.metadata, "supports_task_type"));
    setFormRequiresL2Norm(readMetadataBoolean(m.metadata, "requires_l2_norm"));

    const rerankFmt = readMetadataString(m.metadata, "rerank_wire_format");
    setFormRerankWireFormat(
      (RERANK_WIRE_FORMATS as readonly string[]).includes(rerankFmt)
        ? (rerankFmt as RerankWireFormat)
        : "cohere_v2"
    );

    const gMode = readMetadataString(m.metadata, "gemini_thinking_mode");
    setFormGeminiThinkingMode(
      gMode === "level" || gMode === "budget" ? gMode : ""
    );

    setFormPricingCurrency(m.latest_pricing?.currency || "USD");
    setFormPricingExpr("");
    setModelModalOpen(true);
  };

  const handleSelectModelType = (nextType: ModelType) => {
    setFormModelPrimaryType(nextType);
    if (!supportsVisionForModelType(nextType)) {
      setFormModelSupportsVision(false);
    }
    if (requiresZeroOutputTokens(nextType)) {
      setFormModelMaxOutput("0");
    } else if (nextType === "llm" && formModelMaxOutput === "0") {
      setFormModelMaxOutput("");
    }
    if (nextType !== "llm") {
      setFormCapTools(false);
      setFormCapStructured(false);
      setFormCapReasoning(false);
      setFormThinkingEfforts(["off"]);
      setFormDefaultThinking("off");
    }
  };

  const handleCreateProviderSubmit = async () => {
    const code = newProvCode.trim();
    const title = newProvTitle.trim();
    if (!code || !title) {
      setProviderFormError(t("admin.models.err_provider_fields"));
      return;
    }
    setProviderFormError(null);
    setCreatingProvider(true);
    try {
      const created = await createLlmProvider({
        code,
        title,
        protocol: newProvProtocol,
        enabled: newProvEnabled,
      });
      setProviders((prev) => [created, ...prev]);
      setFormProviderId(created.id);
      if (!formVendor.trim()) {
        setFormVendor(created.code);
      }
      setProviderModalOpen(false);
      setNewProvCode("");
      setNewProvTitle("");
    } catch (err: unknown) {
      setProviderFormError(safeErrorText(err, t));
    } finally {
      setCreatingProvider(false);
    }
  };

  const handleSubmitModel = async () => {
    if (!formProviderId) {
      setModelFormError(t("admin.models.err_provider_required"));
      return;
    }
    const prov = providerMap.get(formProviderId);
    if (!prov) {
      setModelFormError(t("admin.models.err_provider_required"));
      return;
    }
    if (!isProviderCompatibleWithModelType(prov.protocol, formModelPrimaryType)) {
      setModelFormError(
        t("admin.models.err_provider_type_incompatible", prov.protocol, formModelPrimaryType)
      );
      return;
    }
    if (!formVendor.trim()) {
      setModelFormError(t("admin.models.err_vendor_required"));
      return;
    }
    if (!formModelUpstreamName.trim()) {
      setModelFormError(t("admin.models.err_upstream_required"));
      return;
    }
    if (!formModelTitle.trim()) {
      setModelFormError(t("admin.models.err_title_required"));
      return;
    }

    const tokenCheck = validateModelTokenTernary(
      formModelPrimaryType,
      formModelContextWindow,
      formModelMaxOutput
    );
    if (tokenCheck.errorKey) {
      setModelFormError(t(tokenCheck.errorKey));
      return;
    }

    if (formModelPrimaryType === "llm") {
      if (formThinkingEfforts.length === 0 || !formThinkingEfforts.includes(formDefaultThinking)) {
        setModelFormError(t("admin.models.err_thinking_required"));
        return;
      }
    }
    if (formServiceTiers.length === 0 || !formServiceTiers.includes(formDefaultTier)) {
      setModelFormError(t("admin.models.err_service_tier_required"));
      return;
    }

    let embeddingDimensions: number | null = null;
    if (formModelPrimaryType === "embedding") {
      const dim = Number(formEmbeddingDims.trim());
      if (!Number.isInteger(dim) || dim < 64 || dim > 8192) {
        setModelFormError(t("admin.models.err_embedding_dims_range"));
        return;
      }
      embeddingDimensions = dim;
    }

    const exprSource = formPricingExpr.trim();
    if (exprSource && !exprSource.startsWith("v1:")) {
      setModelFormError(t("admin.models.err_pricing_expr_v1"));
      return;
    }

    const metadata: Record<string, unknown> = { ...(editingModel?.metadata || {}) };
    delete metadata.image_api_mode;
    delete metadata.supports_task_type;
    delete metadata.requires_l2_norm;
    delete metadata.rerank_wire_format;
    delete metadata.gemini_thinking_mode;

    if (formModelPrimaryType === "image") {
      metadata.image_api_mode = formImageApiMode;
    } else if (formModelPrimaryType === "embedding") {
      metadata.supports_task_type = formSupportsTaskType;
      metadata.requires_l2_norm = formRequiresL2Norm;
    } else if (formModelPrimaryType === "rerank") {
      metadata.rerank_wire_format = formRerankWireFormat;
    } else if (formModelPrimaryType === "llm" && prov.protocol === "gemini" && formGeminiThinkingMode) {
      metadata.gemini_thinking_mode = formGeminiThinkingMode;
    }

    const capabilities = composeModelCapabilities({
      modelType: formModelPrimaryType,
      vision: supportsVisionForModelType(formModelPrimaryType) && formModelSupportsVision,
      tools: formModelPrimaryType === "llm" && formCapTools,
      structured: formModelPrimaryType === "llm" && formCapStructured,
      reasoning:
        formModelPrimaryType === "llm" &&
        (formCapReasoning || formThinkingEfforts.some((e) => e !== "off")),
    });

    const tags = formModelTagsInput
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload = {
      provider_id: formProviderId,
      vendor: formVendor.trim(),
      upstream_name: formModelUpstreamName.trim(),
      title: formModelTitle.trim(),
      description: formModelDescription.trim(),
      tags,
      metadata,
      model_type: formModelPrimaryType,
      capabilities,
      supported_thinking_efforts:
        formModelPrimaryType === "llm" ? formThinkingEfforts : ["off"],
      default_thinking_effort:
        formModelPrimaryType === "llm" ? formDefaultThinking : "off",
      supported_service_tiers: formServiceTiers,
      default_service_tier: formDefaultTier,
      context_window: tokenCheck.contextWindow,
      max_output_tokens: tokenCheck.maxOutputTokens,
      embedding_dimensions: embeddingDimensions,
      enabled: formModelEnabled,
    };

    setModelFormError(null);
    setActionError(null);
    setNoticeSuccess(null);
    setSubmitting(true);

    try {
      let savedModel: LlmModel;
      if (editingModel) {
        savedModel = await updateLlmModel(editingModel.id, {
          expected_revision: editingModel.revision,
          ...payload,
        });
      } else {
        savedModel = await createLlmModel(payload);
      }

      if (exprSource) {
        await createLlmPricing({
          model_id: savedModel.id,
          currency: formPricingCurrency,
          expr_source: exprSource,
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

  const availableVendors = useMemo(() => {
    const map = new Map<string, string>();
    PRESET_VENDORS.forEach((v) => map.set(v.code, v.name));
    models.forEach((m) => {
      const code = (m.vendor || "").trim().toLowerCase();
      if (code && !map.has(code)) {
        map.set(code, formatVendorDisplay(code));
      }
    });
    return Array.from(map.entries()).map(([code, name]) => ({ code, name }));
  }, [models]);

  const filteredModels = useMemo(() => {
    return models.filter((m) => {
      const vendorCode = (m.vendor || "").trim().toLowerCase();
      const channelTitles = (modelChannelsMap.get(m.id) || []).map((c) => c.title.toLowerCase());
      const modelType = parseExplicitModelType(m.model_type);
      const supportsVision = hasVisionCapability(m.capabilities);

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
      if (selectedTypeFilter !== "all" && modelType !== selectedTypeFilter) {
        return false;
      }
      if (selectedVisionFilter !== "all") {
        if (selectedVisionFilter === "vision" && !supportsVision) return false;
        if (selectedVisionFilter === "no_vision" && supportsVision) return false;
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
    modelChannelsMap,
  ]);

  const paginatedModels = useMemo(() => {
    const start = (modelPage - 1) * modelPageSize;
    return filteredModels.slice(start, start + modelPageSize);
  }, [filteredModels, modelPage, modelPageSize]);

  const vendorFilterOptions = useMemo(() => {
    const opts = [{ label: t("admin.components.filter_provider"), value: "all" }];
    availableVendors.forEach((v) => opts.push({ label: v.name, value: v.code }));
    return opts;
  }, [availableVendors, t]);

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
      { label: t("admin.models.filter_vision_no"), value: "no_vision" },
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

  const visionAllowed = supportsVisionForModelType(formModelPrimaryType);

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
              variant="outline"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={() => {
                setProviderFormError(null);
                setProviderModalOpen(true);
              }}
            >
              {t("admin.models.add_provider_btn")}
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
                      {t("admin.components.reset_filters")}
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
                const vendorCode = m.vendor || prov?.code || "";
                const boundChannels = modelChannelsMap.get(m.id) || [];
                const chCount = m.channel_count ?? boundChannels.length;
                const modelType = parseExplicitModelType(m.model_type);
                const supportsVision = hasVisionCapability(m.capabilities);
                const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === modelType);
                const pricing = m.latest_pricing;
                const maxInput = m.max_input_tokens ?? m.context_window - m.max_output_tokens;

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
                          {formatVendorDisplay(vendorCode)} · {prov?.protocol || "-"}
                        </span>
                      </div>
                    </div>

                    <div className="p-4 space-y-3 flex-1 text-xs">
                      {m.description && (
                        <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">{m.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="default" size="sm" className="font-medium">
                          {typeOpt ? t(typeOpt.labelKey) : m.model_type || "-"}
                        </Badge>
                        {supportsVisionForModelType(modelType) && (
                          <Badge
                            variant={supportsVision ? "success" : "secondary"}
                            size="sm"
                            className="gap-1 font-semibold"
                          >
                            {supportsVision && <Eye className="w-3 h-3" />}
                            <span>
                              {supportsVision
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
                            {formatTokenShort(m.context_window)}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                          <span className="text-[10px] text-[var(--text-muted)] block">
                            {t("admin.models.col_in_out")}
                          </span>
                          <span className="font-mono font-semibold text-xs text-[var(--text-primary)]">
                            {formatTokenShort(maxInput)} / {formatTokenShort(m.max_output_tokens)}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                          <span className="text-[10px] text-[var(--text-muted)] block">
                            {t("admin.models.col_pricing")}
                          </span>
                          {pricing ? (
                            <span
                              className="font-mono font-semibold text-[11px] text-[var(--text-primary)] truncate block"
                              title={pricing.expr_source}
                            >
                              {pricing.currency} v{pricing.version}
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
                      <th className="p-3.5 whitespace-nowrap min-w-[120px]">{t("admin.models.col_provider")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[120px]">{t("admin.models.col_type")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[170px]">{t("admin.models.col_pricing")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[110px]">{t("admin.models.col_channels")}</th>
                      <th className="p-3.5 whitespace-nowrap min-w-[130px]">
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
                      const vendorCode = m.vendor || prov?.code || "";
                      const boundChannels = modelChannelsMap.get(m.id) || [];
                      const chCount = m.channel_count ?? boundChannels.length;
                      const modelType = parseExplicitModelType(m.model_type);
                      const supportsVision = hasVisionCapability(m.capabilities);
                      const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === modelType);
                      const pricing = m.latest_pricing;
                      const maxInput = m.max_input_tokens ?? m.context_window - m.max_output_tokens;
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
                            <div className="font-medium text-[var(--text-primary)]">
                              {formatVendorDisplay(vendorCode)}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--text-muted)]">
                              {prov?.title || m.provider_id} ({prov?.protocol || "-"})
                            </div>
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="default" size="sm">
                                {typeOpt ? t(typeOpt.labelKey) : m.model_type || "-"}
                              </Badge>
                              {supportsVision && (
                                <Badge variant="success" size="sm" className="gap-1">
                                  <Eye className="w-3 h-3" />
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="p-3.5 font-mono tabular-nums whitespace-nowrap">
                            {pricing ? (
                              <span
                                className="text-[11px] text-[var(--text-primary)] block max-w-[200px] truncate"
                                title={pricing.expr_source}
                              >
                                {pricing.currency} · {pricing.expr_source}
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
                            {formatTokenShort(m.context_window)} ({formatTokenShort(maxInput)} / {formatTokenShort(m.max_output_tokens)})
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

      {/* Model Create/Edit Modal */}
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

          {/* 显式 Provider 与 Vendor 与标识 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="font-semibold text-[var(--text-secondary)]">
                  {t("admin.models.modal_provider")}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setProviderFormError(null);
                    setProviderModalOpen(true);
                  }}
                  className="text-[11px] font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
                >
                  + {t("admin.models.add_provider_btn")}
                </button>
              </div>
              <select
                value={formProviderId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setFormProviderId(nextId);
                  const p = providerMap.get(nextId);
                  if (p && !formVendor.trim()) {
                    setFormVendor(p.code);
                  }
                }}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] transition-colors cursor-pointer text-xs"
              >
                <option value="">{t("admin.models.modal_provider_ph")}</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.code} · {p.protocol})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.vendor_label")}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  value={formVendor}
                  onChange={(e) => setFormVendor(e.target.value)}
                  placeholder="openai / anthropic / google / deepseek / typesafe"
                  className="font-mono flex-1"
                />
                <select
                  value={
                    PRESET_VENDORS.some((v) => v.code === formVendor.trim().toLowerCase())
                      ? formVendor.trim().toLowerCase()
                      : ""
                  }
                  onChange={(e) => {
                    if (e.target.value) setFormVendor(e.target.value);
                  }}
                  aria-label={t("admin.models.vendor_label")}
                  className="h-9 px-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] text-xs cursor-pointer"
                >
                  <option value="">--</option>
                  {PRESET_VENDORS.map((v) => (
                    <option key={v.code} value={v.code}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.modal_upstream_name")}
              </label>
              <Input
                value={formModelUpstreamName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormModelUpstreamName(val);
                  if (!editingModel && !titleManuallyChanged) {
                    setFormModelTitle(val);
                  }
                }}
                placeholder={t("admin.models.modal_upstream_name_ph")}
                className="font-mono"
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

          {/* 简介与标签 */}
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

          {/* 显式模型类型 (5 类) */}
          <div className="space-y-1.5">
            <label className="font-semibold text-[var(--text-secondary)]">
              {t("admin.models.section_type")}
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {MODEL_TYPE_OPTIONS.map((tp) => {
                const isSelected = formModelPrimaryType === tp.id;
                const incompatible =
                  selectedProvider != null &&
                  !isProviderCompatibleWithModelType(selectedProvider.protocol, tp.id);
                return (
                  <button
                    key={tp.id}
                    type="button"
                    onClick={() => handleSelectModelType(tp.id)}
                    className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? incompatible
                          ? "bg-[var(--status-danger)]/10 border-[var(--status-danger)] text-[var(--status-danger)] shadow-xs"
                          : "bg-[var(--action-primary)]/10 border-[var(--action-primary)] text-[var(--action-primary)] shadow-xs"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[11px] truncate">{t(tp.labelKey)}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </div>
                  </button>
                );
              })}
            </div>
            {selectedProvider &&
              !isProviderCompatibleWithModelType(selectedProvider.protocol, formModelPrimaryType) && (
                <p className="text-[11px] text-[var(--status-danger)] font-medium">
                  {t(
                    "admin.models.err_provider_type_incompatible",
                    selectedProvider.protocol,
                    formModelPrimaryType
                  )}
                </p>
              )}
          </div>

          {/* 显式独立 Vision 开关与 LLM 扩展能力 */}
          <div className="space-y-2">
            <label className="font-semibold text-[var(--text-secondary)]">
              {t("admin.models.section_core_capabilities")}
            </label>
            <div
              onClick={() => visionAllowed && setFormModelSupportsVision(!formModelSupportsVision)}
              className={`p-3 rounded-xl border transition-all flex items-center justify-between ${
                !visionAllowed
                  ? "bg-[var(--bg-subtle)]/40 border-[var(--border-decorative)] opacity-60 cursor-not-allowed"
                  : formModelSupportsVision
                  ? "bg-[var(--status-success)]/10 border-[var(--status-success)]/40 shadow-xs cursor-pointer"
                  : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40 cursor-pointer"
              }`}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-6 h-6 rounded-lg flex items-center justify-center ${
                    formModelSupportsVision && visionAllowed
                      ? "bg-[var(--status-success)]/20 text-[var(--status-success)]"
                      : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                </div>
                <div>
                  <span
                    className={`font-semibold text-xs block ${
                      formModelSupportsVision && visionAllowed
                        ? "text-[var(--status-success)]"
                        : "text-[var(--text-primary)]"
                    }`}
                  >
                    {t("admin.models.vision_toggle_label")}
                  </span>
                  {!visionAllowed && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {t("admin.models.vision_disabled_rerank")}
                    </span>
                  )}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!visionAllowed}
                checked={visionAllowed && formModelSupportsVision}
                onChange={() => {}}
                className="rounded accent-[var(--action-primary)] h-4 w-4 pointer-events-none"
              />
            </div>

            {formModelPrimaryType === "llm" && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formCapTools}
                    onChange={(e) => setFormCapTools(e.target.checked)}
                    className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                  />
                  <span className="font-medium">{t("admin.models.cap_tools")}</span>
                </label>
                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formCapStructured}
                    onChange={(e) => setFormCapStructured(e.target.checked)}
                    className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                  />
                  <span className="font-medium">{t("admin.models.cap_structured")}</span>
                </label>
                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formCapReasoning}
                    onChange={(e) => setFormCapReasoning(e.target.checked)}
                    className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                  />
                  <span className="font-medium">{t("admin.models.cap_reasoning")}</span>
                </label>
              </div>
            )}
          </div>

          {/* 三元 Token 约束 */}
          <ModelTokenFields
            modelType={formModelPrimaryType}
            formModelContextWindow={formModelContextWindow}
            formModelMaxOutput={formModelMaxOutput}
            setFormModelContextWindow={setFormModelContextWindow}
            setFormModelMaxOutput={setFormModelMaxOutput}
          />

          {/* 按 model_type 动态渲染专有配置面板 */}
          {formModelPrimaryType === "image" && (
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
              <label className="font-semibold text-[var(--text-secondary)] block">
                {t("admin.models.image_api_mode_label")}
              </label>
              <select
                value={formImageApiMode}
                onChange={(e) => setFormImageApiMode(e.target.value as ImageApiMode)}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs font-mono"
              >
                {IMAGE_API_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode}
                  </option>
                ))}
              </select>
            </div>
          )}

          {formModelPrimaryType === "decision" && (
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-1.5">
              <div className="font-semibold text-[var(--text-primary)]">
                {t("admin.models.decision_spec_title")}
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {t("admin.models.decision_spec_hint")}
              </p>
              {selectedProvider && selectedProvider.protocol === "anthropic" && (
                <p className="text-[11px] font-medium text-[var(--status-danger)]">
                  {t("admin.models.decision_protocol_error")}
                </p>
              )}
            </div>
          )}

          {formModelPrimaryType === "embedding" && (
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-3">
              <div className="space-y-1.5">
                <label className="font-semibold text-[var(--text-secondary)] block">
                  {t("admin.models.embedding_dims_label")}
                </label>
                <Input
                  type="number"
                  min={64}
                  max={8192}
                  value={formEmbeddingDims}
                  onChange={(e) => setFormEmbeddingDims(e.target.value)}
                  className="font-mono"
                />
                <div className="flex flex-wrap gap-1.5">
                  {EMBEDDING_DIMENSION_PRESETS.map((dim) => (
                    <button
                      key={dim}
                      type="button"
                      onClick={() => setFormEmbeddingDims(String(dim))}
                      className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] border border-[var(--border-decorative)] cursor-pointer"
                    >
                      {dim}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formSupportsTaskType}
                    onChange={(e) => setFormSupportsTaskType(e.target.checked)}
                    className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                  />
                  <span>{t("admin.models.supports_task_type_label")}</span>
                </label>
                <label className="flex items-center gap-2 p-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formRequiresL2Norm}
                    onChange={(e) => setFormRequiresL2Norm(e.target.checked)}
                    className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                  />
                  <span>{t("admin.models.requires_l2_norm_label")}</span>
                </label>
              </div>
            </div>
          )}

          {formModelPrimaryType === "rerank" && (
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
              <label className="font-semibold text-[var(--text-secondary)] block">
                {t("admin.models.rerank_wire_format_label")}
              </label>
              <select
                value={formRerankWireFormat}
                onChange={(e) => setFormRerankWireFormat(e.target.value as RerankWireFormat)}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs font-mono"
              >
                {RERANK_WIRE_FORMATS.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {fmt}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* 显式思考档位与服务速度档位 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-secondary)]">
                  {t("admin.models.thinking_efforts_label")}
                </span>
                {formModelPrimaryType === "llm" ? (
                  <select
                    value={formDefaultThinking}
                    onChange={(e) => setFormDefaultThinking(e.target.value as ThinkingEffort)}
                    className="rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] px-1.5 py-0.5 text-[11px]"
                  >
                    {formThinkingEfforts.map((eff) => {
                      const opt = THINKING_EFFORT_OPTIONS.find((x) => x.id === eff);
                      return (
                        <option key={eff} value={eff}>
                          {t("admin.models.default_prefix")}: {opt ? t(opt.labelKey) : eff}
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">off</span>
                )}
              </div>
              {formModelPrimaryType === "llm" ? (
                <>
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
                          {t(opt.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                  {selectedProvider?.protocol === "gemini" && (
                    <div className="pt-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--text-muted)]">
                        metadata.gemini_thinking_mode
                      </span>
                      <select
                        value={formGeminiThinkingMode}
                        onChange={(e) =>
                          setFormGeminiThinkingMode(e.target.value as "" | GeminiThinkingMode)
                        }
                        className="rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] px-2 py-0.5 text-[11px] font-mono"
                      >
                        <option value="">(unset)</option>
                        <option value="level">level</option>
                        <option value="budget">budget</option>
                      </select>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-[11px] text-[var(--text-muted)]">
                  {t("admin.models.thinking_locked_off_hint")}
                </p>
              )}
            </div>

            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-secondary)]">
                  {t("admin.models.service_tiers_label")}
                </span>
                <select
                  value={formDefaultTier}
                  onChange={(e) => setFormDefaultTier(e.target.value as ServiceTier)}
                  className="rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] px-1.5 py-0.5 text-[11px]"
                >
                  {formServiceTiers.map((tier) => {
                    const opt = SERVICE_TIER_OPTIONS.find((x) => x.id === tier);
                    return (
                      <option key={tier} value={tier}>
                        {t("admin.models.default_prefix")}: {opt ? t(opt.labelKey) : tier}
                      </option>
                    );
                  })}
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
                      {t(opt.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* billingexpr v1 定价发布区 */}
          <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Coins className="w-3.5 h-3.5 text-[var(--status-warning)]" />
                <span>{t("admin.models.pricing_expr_section_title")}</span>
              </div>
              {editingModel?.latest_pricing ? (
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--status-success)]/12 text-[var(--status-success)] max-w-xs truncate"
                  title={editingModel.latest_pricing.expr_source}
                >
                  {editingModel.latest_pricing.currency} v{editingModel.latest_pricing.version}:{" "}
                  {editingModel.latest_pricing.expr_source}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--status-warning)]/12 text-[var(--status-warning)]">
                  {t("admin.models.pricing_missing_warn")}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>{t("admin.users.pricing_currency")}</span>
                <select
                  value={formPricingCurrency}
                  onChange={(e) => setFormPricingCurrency(e.target.value as "USD" | "CNY")}
                  className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs font-mono"
                >
                  <option value="USD">USD</option>
                  <option value="CNY">CNY</option>
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-[var(--text-secondary)] sm:col-span-3">
                <span>{t("admin.models.pricing_expr_label")}</span>
                <Input
                  value={formPricingExpr}
                  onChange={(e) => setFormPricingExpr(e.target.value)}
                  placeholder='v1:tier("default", p*2.5 + cr*0.25 + c*10)'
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

      {/* 显式创建 Provider 模态框 */}
      <Modal
        open={providerModalOpen}
        onClose={() => !creatingProvider && setProviderModalOpen(false)}
        title={t("admin.providers.modal_create_title")}
        maxWidth="md"
      >
        <div className="space-y-4 text-xs">
          {providerFormError && (
            <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium">
              {providerFormError}
            </div>
          )}
          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.providers.modal_code")}
            </span>
            <Input
              value={newProvCode}
              onChange={(e) => setNewProvCode(e.target.value)}
              placeholder={t("admin.providers.modal_code_ph")}
              className="font-mono"
            />
          </label>
          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.providers.modal_title")}
            </span>
            <Input
              value={newProvTitle}
              onChange={(e) => setNewProvTitle(e.target.value)}
              placeholder={t("admin.providers.modal_title_ph")}
            />
          </label>
          <label className="space-y-1 block">
            <span className="font-semibold text-[var(--text-secondary)]">
              {t("admin.providers.modal_protocol")}
            </span>
            <select
              value={newProvProtocol}
              onChange={(e) => setNewProvProtocol(e.target.value as ProviderProtocol)}
              className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-xs"
            >
              {PROVIDER_PROTOCOLS.map((proto) => (
                <option key={proto} value={proto}>
                  {proto}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={newProvEnabled}
              onChange={(e) => setNewProvEnabled(e.target.checked)}
              className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
            />
            <span>{t("admin.providers.modal_enabled")}</span>
          </label>
          <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-decorative)]">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setProviderModalOpen(false)}
              disabled={creatingProvider}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={creatingProvider}
              onClick={handleCreateProviderSubmit}
            >
              {t("common.save")}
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
