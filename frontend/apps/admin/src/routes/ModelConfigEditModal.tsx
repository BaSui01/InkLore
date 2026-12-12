import { Coins, Eye } from "lucide-react";
import { Button, Input, Modal, ModelBrandIcon } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { LlmChannel, LlmKey, LlmModel, LlmPricing, ProviderProtocol } from "../api/adminApi";
import { ModelTokenFields } from "../components/ModelTokenFields";
import {
  EMBEDDING_DIMENSION_PRESETS,
  type GeminiThinkingMode,
  IMAGE_API_MODES,
  type ImageApiMode,
  MODEL_TYPE_OPTIONS,
  type ModelType,
  RERANK_WIRE_FORMATS,
  type RerankWireFormat,
  SERVICE_TIER_OPTIONS,
  type ServiceTier,
  THINKING_EFFORT_OPTIONS,
  type ThinkingEffort,
} from "../utils/modelCapabilities";
import { ModelChannelMappingsPanel } from "./ModelChannelMappingsPanel";
import { formatVendorDisplay, getVisionCapabilityKeys } from "./modelConfigHelpers";

export interface ModelConfigEditModalProps {
  open: boolean;
  submitting: boolean;
  onClose: () => void;
  editingModel: LlmModel | null;
  activeEditingModel: LlmModel | null;
  modelModalTab: "basic" | "channels" | "pricing";
  setModelModalTab: (tab: "basic" | "channels" | "pricing") => void;
  modelFormError: string | null;
  modelChannelsMap: Map<string, LlmChannel[]>;
  formModelPrimaryType: ModelType;
  currentTypeOption: (typeof MODEL_TYPE_OPTIONS)[number];
  onSelectModelType: (nextType: ModelType) => void;
  formModelUpstreamName: string;
  setFormModelUpstreamName: (value: string) => void;
  titleManuallyChanged: boolean;
  formModelTitle: string;
  setFormModelTitle: (value: string) => void;
  setTitleManuallyChanged: (value: boolean) => void;
  resolvedVendorPreview: string;
  resolvedAutoProtocol: ProviderProtocol;
  formModelTagsInput: string;
  setFormModelTagsInput: (value: string) => void;
  formModelDescription: string;
  setFormModelDescription: (value: string) => void;
  formModelSupportsVision: boolean;
  setFormModelSupportsVision: (value: boolean) => void;
  formCapTools: boolean;
  setFormCapTools: (value: boolean) => void;
  formCapStructured: boolean;
  setFormCapStructured: (value: boolean) => void;
  formCapReasoning: boolean;
  setFormCapReasoning: (value: boolean) => void;
  formSupportsTaskType: boolean;
  setFormSupportsTaskType: (value: boolean) => void;
  formRequiresL2Norm: boolean;
  setFormRequiresL2Norm: (value: boolean) => void;
  formImageApiMode: ImageApiMode;
  setFormImageApiMode: (value: ImageApiMode) => void;
  formEmbeddingDims: string;
  setFormEmbeddingDims: (value: string) => void;
  formRerankWireFormat: RerankWireFormat;
  setFormRerankWireFormat: (value: RerankWireFormat) => void;
  formModelContextWindow: string;
  setFormModelContextWindow: (value: string) => void;
  formModelMaxOutput: string;
  setFormModelMaxOutput: (value: string) => void;
  supportsServiceTiersSection: boolean;
  formThinkingEfforts: ThinkingEffort[];
  setFormThinkingEfforts: (efforts: ThinkingEffort[]) => void;
  formDefaultThinking: ThinkingEffort;
  setFormDefaultThinking: (effort: ThinkingEffort) => void;
  formGeminiThinkingMode: "" | GeminiThinkingMode;
  setFormGeminiThinkingMode: (mode: "" | GeminiThinkingMode) => void;
  formServiceTiers: ServiceTier[];
  setFormServiceTiers: (tiers: ServiceTier[]) => void;
  formDefaultTier: ServiceTier;
  setFormDefaultTier: (tier: ServiceTier) => void;
  formModelEnabled: boolean;
  setFormModelEnabled: (enabled: boolean) => void;
  channels: LlmChannel[];
  keys: LlmKey[];
  pricings: LlmPricing[];
  onRefreshData: () => Promise<void>;
  formPricingCurrency: "USD" | "CNY";
  setFormPricingCurrency: (currency: "USD" | "CNY") => void;
  formPricingExpr: string;
  setFormPricingExpr: (expr: string) => void;
  editingModelChannelOverrides: LlmPricing[];
  channelMap: Map<string, LlmChannel>;
  onSubmit: () => void;
}

export function ModelConfigEditModal(props: ModelConfigEditModalProps) {
  const { t } = useTranslation();
  const {
    open,
    submitting,
    onClose,
    editingModel,
    activeEditingModel,
    modelModalTab,
    setModelModalTab,
    modelFormError,
    modelChannelsMap,
    formModelPrimaryType,
    currentTypeOption,
    onSelectModelType,
    formModelUpstreamName,
    setFormModelUpstreamName,
    titleManuallyChanged,
    formModelTitle,
    setFormModelTitle,
    setTitleManuallyChanged,
    resolvedVendorPreview,
    resolvedAutoProtocol,
    formModelTagsInput,
    setFormModelTagsInput,
    formModelDescription,
    setFormModelDescription,
    formModelSupportsVision,
    setFormModelSupportsVision,
    formCapTools,
    setFormCapTools,
    formCapStructured,
    setFormCapStructured,
    formCapReasoning,
    setFormCapReasoning,
    formSupportsTaskType,
    setFormSupportsTaskType,
    formRequiresL2Norm,
    setFormRequiresL2Norm,
    formImageApiMode,
    setFormImageApiMode,
    formEmbeddingDims,
    setFormEmbeddingDims,
    formRerankWireFormat,
    setFormRerankWireFormat,
    formModelContextWindow,
    setFormModelContextWindow,
    formModelMaxOutput,
    setFormModelMaxOutput,
    supportsServiceTiersSection,
    formThinkingEfforts,
    setFormThinkingEfforts,
    formDefaultThinking,
    setFormDefaultThinking,
    formGeminiThinkingMode,
    setFormGeminiThinkingMode,
    formServiceTiers,
    setFormServiceTiers,
    formDefaultTier,
    setFormDefaultTier,
    formModelEnabled,
    setFormModelEnabled,
    channels,
    keys,
    pricings,
    onRefreshData,
    formPricingCurrency,
    setFormPricingCurrency,
    formPricingExpr,
    setFormPricingExpr,
    editingModelChannelOverrides,
    channelMap,
    onSubmit,
  } = props;

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={editingModel ? t("admin.models.modal_edit_title") : t("admin.models.modal_create_title")}
      maxWidth="4xl"
    >
      <div className="space-y-4 text-xs text-[var(--text-primary)]">
        {/* 多 Tab 导航：基础与能力 / 渠道映射 / 定价规则 */}
        <div className="flex items-center gap-1.5 border-b border-[var(--border-decorative)] pb-2.5">
          {(
            [
              { id: "basic", label: t("admin.models.tab_basic") },
              {
                id: "channels",
                label: t("admin.models.tab_channels"),
                count: editingModel ? modelChannelsMap.get(editingModel.id)?.length || 0 : undefined,
              },
              { id: "pricing", label: t("admin.models.tab_pricing") },
            ] as Array<{ id: "basic" | "channels" | "pricing"; label: string; count?: number }>
          ).map((tab) => {
            const active = modelModalTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setModelModalTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {modelFormError && modelModalTab !== "channels" && (
          <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium">
            {modelFormError}
          </div>
        )}

        {modelModalTab === "basic" && (
          <div className="space-y-4">
            {/* 模型类型与模型标识 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-semibold text-[var(--text-secondary)] block">
                  {t("admin.models.section_type")}
                </label>
                <select
                  value={formModelPrimaryType}
                  onChange={(e) => onSelectModelType(e.target.value as ModelType)}
                  className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] transition-colors cursor-pointer text-xs"
                >
                  {MODEL_TYPE_OPTIONS.map((tp) => (
                    <option key={tp.id} value={tp.id}>
                      {t(tp.labelKey)}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {t(currentTypeOption.descKey)}
                </p>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-[var(--text-secondary)]">
                    {t("admin.models.modal_upstream_name")}
                  </label>
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                    <ModelBrandIcon
                      name={formModelUpstreamName}
                      provider={resolvedVendorPreview}
                      protocol={resolvedAutoProtocol}
                      size={13}
                    />
                    <span>{formatVendorDisplay(resolvedVendorPreview)}</span>
                  </span>
                </div>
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

              <div className="space-y-1 sm:col-span-2">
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

            {/* 按模型类型区分的模型能力 */}
            {formModelPrimaryType === "llm" && (
              <div className="space-y-2">
                <label className="font-semibold text-[var(--text-secondary)] block">
                  {t("admin.models.section_core_capabilities")}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label
                    className={`flex items-start justify-between gap-2.5 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formModelSupportsVision
                        ? "bg-[var(--status-success)]/10 border-[var(--status-success)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-xs text-[var(--text-primary)] block">
                        {t("admin.models.cap_vision_llm")}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                        {t("admin.models.cap_vision_llm_desc")}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={formModelSupportsVision}
                      onChange={(e) => setFormModelSupportsVision(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>

                  <label
                    className={`flex items-start justify-between gap-2.5 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formCapTools
                        ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-xs text-[var(--text-primary)] block">
                        {t("admin.models.cap_tools")}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                        {t("admin.models.cap_tools_desc")}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={formCapTools}
                      onChange={(e) => setFormCapTools(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>

                  <label
                    className={`flex items-start justify-between gap-2.5 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formCapStructured
                        ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-xs text-[var(--text-primary)] block">
                        {t("admin.models.cap_structured")}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                        {t("admin.models.cap_structured_desc")}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={formCapStructured}
                      onChange={(e) => setFormCapStructured(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>

                  <label
                    className={`flex items-start justify-between gap-2.5 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formCapReasoning
                        ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-xs text-[var(--text-primary)] block">
                        {t("admin.models.cap_reasoning")}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                        {t("admin.models.cap_reasoning_desc")}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={formCapReasoning}
                      onChange={(e) => setFormCapReasoning(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>
                </div>
              </div>
            )}

            {(formModelPrimaryType === "image" || formModelPrimaryType === "decision") && (
              <div className="space-y-2">
                <label className="font-semibold text-[var(--text-secondary)] block">
                  {t("admin.models.section_core_capabilities")}
                </label>
                <label
                  className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition-colors cursor-pointer ${
                    formModelSupportsVision
                      ? "bg-[var(--status-success)]/10 border-[var(--status-success)]/40"
                      : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                        formModelSupportsVision
                          ? "bg-[var(--status-success)]/20 text-[var(--status-success)]"
                          : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <span className="font-semibold text-xs text-[var(--text-primary)] block">
                        {t(getVisionCapabilityKeys(formModelPrimaryType).labelKey)}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block">
                        {t(getVisionCapabilityKeys(formModelPrimaryType).descKey)}
                      </span>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={formModelSupportsVision}
                    onChange={(e) => setFormModelSupportsVision(e.target.checked)}
                    className="rounded accent-[var(--action-primary)] h-4 w-4 shrink-0"
                  />
                </label>
              </div>
            )}

            {formModelPrimaryType === "embedding" && (
              <div className="space-y-2">
                <label className="font-semibold text-[var(--text-secondary)] block">
                  {t("admin.models.section_core_capabilities")}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label
                    className={`flex items-start justify-between gap-2 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formModelSupportsVision
                        ? "bg-[var(--status-success)]/10 border-[var(--status-success)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-xs text-[var(--text-primary)] block">
                        {t("admin.models.cap_vision_embedding")}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                        {t("admin.models.cap_vision_embedding_desc")}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={formModelSupportsVision}
                      onChange={(e) => setFormModelSupportsVision(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>

                  <label
                    className={`flex items-start justify-between gap-2 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formSupportsTaskType
                        ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <span className="font-medium text-xs text-[var(--text-primary)]">
                      {t("admin.models.supports_task_type_label")}
                    </span>
                    <input
                      type="checkbox"
                      checked={formSupportsTaskType}
                      onChange={(e) => setFormSupportsTaskType(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>

                  <label
                    className={`flex items-start justify-between gap-2 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      formRequiresL2Norm
                        ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/40"
                        : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] hover:bg-[var(--bg-subtle)]/40"
                    }`}
                  >
                    <span className="font-medium text-xs text-[var(--text-primary)]">
                      {t("admin.models.requires_l2_norm_label")}
                    </span>
                    <input
                      type="checkbox"
                      checked={formRequiresL2Norm}
                      onChange={(e) => setFormRequiresL2Norm(e.target.checked)}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-0.5 shrink-0"
                    />
                  </label>
                </div>
              </div>
            )}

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

            {formModelPrimaryType === "decision" && resolvedAutoProtocol === "anthropic" && (
              <div className="rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 p-3 text-[11px] font-medium text-[var(--status-danger)]">
                {t("admin.models.decision_protocol_error")}
              </div>
            )}

            {formModelPrimaryType === "embedding" && (
              <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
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

            {/* Token 约束 */}
            <ModelTokenFields
              modelType={formModelPrimaryType}
              formModelContextWindow={formModelContextWindow}
              formModelMaxOutput={formModelMaxOutput}
              setFormModelContextWindow={setFormModelContextWindow}
              setFormModelMaxOutput={setFormModelMaxOutput}
            />

            {/* 思考强度（仅 LLM）与服务速度档位（仅 Responses 路由可用） */}
            {(formModelPrimaryType === "llm" || supportsServiceTiersSection) && (
              <div
                className={`grid grid-cols-1 ${
                  formModelPrimaryType === "llm" && supportsServiceTiersSection ? "sm:grid-cols-2" : ""
                } gap-3 pt-1`}
              >
                {formModelPrimaryType === "llm" && (
                  <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text-secondary)]">
                        {t("admin.models.thinking_efforts_label")}
                      </span>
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
                            {t(opt.labelKey)}
                          </button>
                        );
                      })}
                    </div>
                    {resolvedAutoProtocol === "gemini" && (
                      <div className="pt-2 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {t("admin.models.gemini_thinking_mode_label")}
                        </span>
                        <select
                          value={formGeminiThinkingMode}
                          onChange={(e) =>
                            setFormGeminiThinkingMode(e.target.value as "" | GeminiThinkingMode)
                          }
                          className="rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] px-2 py-0.5 text-[11px] font-mono"
                        >
                          <option value="">--</option>
                          <option value="level">level</option>
                          <option value="budget">budget</option>
                        </select>
                      </div>
                    )}
                  </div>
                )}

                {supportsServiceTiersSection && (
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
                )}
              </div>
            )}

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
          </div>
        )}

        {modelModalTab === "channels" && (
          activeEditingModel ? (
            <ModelChannelMappingsPanel
              model={activeEditingModel}
              channels={channels}
              keys={keys}
              pricings={pricings}
              onUpdated={onRefreshData}
            />
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-canvas)]/50 p-6 text-center text-xs text-[var(--text-muted)]">
              {t("admin.models.channels_save_first_hint")}
            </div>
          )
        )}

        {modelModalTab === "pricing" && (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <Coins className="w-3.5 h-3.5 text-[var(--status-warning)]" />
                  <span>{t("admin.models.pricing_default_section_title")}</span>
                </div>
                {activeEditingModel?.latest_pricing ? (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--status-success)]/12 text-[var(--status-success)] max-w-xs truncate"
                    title={activeEditingModel.latest_pricing.expr_source}
                  >
                    {activeEditingModel.latest_pricing.currency} v{activeEditingModel.latest_pricing.version}:{" "}
                    {activeEditingModel.latest_pricing.expr_source}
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

            {editingModel && (
              <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
                <div className="font-semibold text-xs text-[var(--text-primary)]">
                  {t("admin.models.pricing_channel_overrides_title")}
                </div>
                {editingModelChannelOverrides.length === 0 ? (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {t("admin.models.pricing_channel_overrides_empty")}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] overflow-hidden">
                    {editingModelChannelOverrides.map((ov) => {
                      const ch = ov.channel_id ? channelMap.get(ov.channel_id) : undefined;
                      return (
                        <div
                          key={ov.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold text-[var(--text-primary)] truncate">
                              {ch?.title || ov.channel_id}
                            </span>
                            {ov.protocol && (
                              <span className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-[var(--bg-subtle)] border border-[var(--border-decorative)] text-[var(--text-secondary)]">
                                {ov.protocol}
                              </span>
                            )}
                            <span className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                              {ov.currency} v{ov.version}
                            </span>
                          </div>
                          <span
                            className="font-mono text-[11px] text-[var(--text-muted)] max-w-md truncate"
                            title={ov.expr_source}
                          >
                            {ov.expr_source}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {modelModalTab === "channels" ? (
          <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--border-decorative)]">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
            >
              {t("common.close")}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--border-decorative)]">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={submitting}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={onSubmit}
              disabled={submitting}
            >
              {submitting ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
