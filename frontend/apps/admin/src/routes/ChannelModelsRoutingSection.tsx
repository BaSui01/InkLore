import React from "react";
import {
  Check,
  ChevronDown,
  CloudDownload,
  Cpu,
  KeyRound,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Button, Input, ModelBrandIcon, isImeComposing } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type {
  ChannelProtocol,
  LlmChannel,
  LlmModel,
  LlmPricing,
  LlmProvider,
  ProtocolMeta,
  UpstreamModelItem,
} from "../api/adminApi";
import { IconSelect } from "../components/IconSelect";
import {
  MODEL_TYPE_OPTIONS,
  type ModelType,
  formatTokenShort,
  hasCapability,
  hasVisionCapability,
  parseExplicitModelType,
  resolveChannelRoutePricing,
} from "../utils/modelCapabilities";
import {
  findProviderForProtocol,
  normalizeProtocolId,
  providerProtocolForChannel,
} from "../utils/protocolPresets";
import { BatchModelImportTable } from "./BatchModelImportTable";
import { ChannelBindingSpecEditor } from "./ChannelBindingSpecEditor";
import { UpstreamModelPicker } from "./UpstreamModelPicker";
import { type SelectedBinding, bindingKey } from "./channelModalTypes";

export interface ChannelModelsRoutingSectionProps {
  hidden: boolean;
  selectedBindings: SelectedBinding[];
  currentProtocolOption: ProtocolMeta | undefined;
  fetchingUpstream: boolean;
  onFetchUpstreamModels: () => void;
  showUpstreamPanel: boolean;
  setShowUpstreamPanel: (open: boolean) => void;
  upstreamModels: UpstreamModelItem[];
  selectedUpstreamIds: string[];
  setSelectedUpstreamIds: (ids: string[]) => void;
  onImportSelectedUpstream: () => void;
  showBatchImportTable: boolean;
  setShowBatchImportTable: (open: boolean) => void;
  unregisteredUpstreamModels: UpstreamModelItem[];
  providers: LlmProvider[];
  formProtocol: ChannelProtocol;
  activeEditingChannel: LlmChannel | null;
  onBatchModelsImported: (created: LlmModel[]) => void;
  customModelInput: string;
  setCustomModelInput: (value: string) => void;
  onAddCustomModel: () => void;
  localModels: LlmModel[];
  setLocalModels: React.Dispatch<React.SetStateAction<LlmModel[]>>;
  catalogPickerRef: React.RefObject<HTMLDivElement | null>;
  catalogPickerOpen: boolean;
  setCatalogPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  modelSearchQuery: string;
  setModelSearchQuery: (value: string) => void;
  modelCapabilityFilter: string;
  setModelCapabilityFilter: (value: string) => void;
  filteredCatalogModels: LlmModel[];
  providerMap: Map<string, LlmProvider>;
  onSelectAllRegistered: () => void;
  onClearSelected: () => void;
  onToggleRegisteredModel: (model: LlmModel) => void;
  modelById: Map<string, LlmModel>;
  modelByUpstream: Map<string, LlmModel>;
  channelProtocols: ProtocolMeta[];
  getCompatibleChannelProtocols: (modelType: ModelType) => ChannelProtocol[];
  formBaseUrl: string;
  resolveChannelEndpoint: (baseUrl: string, protocol: ChannelProtocol, modelType?: ModelType | null) => string;
  editingAliasKey: string | null;
  setEditingAliasKey: (key: string | null) => void;
  pricings: LlmPricing[];
  expandedBindingKey: string | null;
  setExpandedBindingKey: (key: string | null) => void;
  countBindingMatchedKeys: (modelId: string, routeProto: ChannelProtocol) => number;
  onUpdateBindingProtocol: (modelId: string, oldProto: ChannelProtocol, nextProto: ChannelProtocol) => void;
  onAddRegisteredBinding: (model: LlmModel, proto: ChannelProtocol) => void;
  onUpdateUpstreamAlias: (modelId: string, proto: ChannelProtocol, alias: string) => void;
  onRemoveBinding: (modelId: string, proto: ChannelProtocol) => void;
  onSwitchToKeysTab: () => void;
  onUpdateBindingRoute: (
    modelId: string,
    proto: ChannelProtocol,
    patch: { priority?: string; weight?: string; enabled?: boolean }
  ) => void;
  onSuccess: () => Promise<void>;
}

export function ChannelModelsRoutingSection(props: ChannelModelsRoutingSectionProps) {
  const { t } = useTranslation();
  const {
    hidden,
    selectedBindings,
    currentProtocolOption,
    fetchingUpstream,
    onFetchUpstreamModels,
    showUpstreamPanel,
    setShowUpstreamPanel,
    upstreamModels,
    selectedUpstreamIds,
    setSelectedUpstreamIds,
    onImportSelectedUpstream,
    showBatchImportTable,
    setShowBatchImportTable,
    unregisteredUpstreamModels,
    providers,
    formProtocol,
    activeEditingChannel,
    onBatchModelsImported,
    customModelInput,
    setCustomModelInput,
    onAddCustomModel,
    localModels,
    setLocalModels,
    catalogPickerRef,
    catalogPickerOpen,
    setCatalogPickerOpen,
    modelSearchQuery,
    setModelSearchQuery,
    modelCapabilityFilter,
    setModelCapabilityFilter,
    filteredCatalogModels,
    providerMap,
    onSelectAllRegistered,
    onClearSelected,
    onToggleRegisteredModel,
    modelById,
    modelByUpstream,
    channelProtocols,
    getCompatibleChannelProtocols,
    formBaseUrl,
    resolveChannelEndpoint,
    editingAliasKey,
    setEditingAliasKey,
    pricings,
    expandedBindingKey,
    setExpandedBindingKey,
    countBindingMatchedKeys,
    onUpdateBindingProtocol,
    onAddRegisteredBinding,
    onUpdateUpstreamAlias,
    onRemoveBinding,
    onSwitchToKeysTab,
    onUpdateBindingRoute,
    onSuccess,
  } = props;

  return (
    <div
      className={`space-y-4 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs ${
        hidden ? "hidden" : ""
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[var(--border-decorative)] gap-2">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/10 flex items-center justify-center text-[var(--action-primary)]">
            <Cpu className="w-3.5 h-3.5" />
          </div>
          <span className="font-semibold text-xs text-[var(--text-primary)]">
            {t("admin.channels.section_models")}
          </span>
          <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--action-primary)]/10 text-[var(--action-primary)] tabular-nums">
            {t("admin.channels.models_selected", String(selectedBindings.length))}
          </span>
        </div>

        {currentProtocolOption?.supports_upstream_models && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={fetchingUpstream}
            icon={<CloudDownload className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
            onClick={onFetchUpstreamModels}
            className="shrink-0 whitespace-nowrap"
          >
            {t("admin.channels.fetch_upstream_models_btn")}
          </Button>
        )}
      </div>

      {/* 已在册上游模型快捷绑定面板 */}
      <UpstreamModelPicker
        open={showUpstreamPanel}
        upstreamModels={upstreamModels}
        selectedIds={selectedUpstreamIds}
        onToggleSelect={(id) => {
          if (selectedUpstreamIds.includes(id)) {
            setSelectedUpstreamIds(selectedUpstreamIds.filter((item) => item !== id));
          } else {
            setSelectedUpstreamIds([...selectedUpstreamIds, id]);
          }
        }}
        onSelectAll={() => setSelectedUpstreamIds(upstreamModels.map((m) => m.id))}
        onClearAll={() => setSelectedUpstreamIds([])}
        onImport={onImportSelectedUpstream}
        onClose={() => setShowUpstreamPanel(false)}
      />

      {/* 未注册上游模型显式批量导入确认表 */}
      <BatchModelImportTable
        open={showBatchImportTable}
        items={unregisteredUpstreamModels}
        providers={providers}
        defaultProtocol={providerProtocolForChannel(formProtocol)}
        defaultProviderId={
          findProviderForProtocol(
            providers,
            providerProtocolForChannel(formProtocol),
            activeEditingChannel?.provider_id
          )?.id || ""
        }
        onImported={onBatchModelsImported}
        onClose={() => setShowBatchImportTable(false)}
      />

      {/* 合并工具栏：输入模型名 + 弹出式在册模型目录选择器 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-[200px]">
          <Input
            value={customModelInput}
            onChange={(e) => setCustomModelInput(e.target.value)}
            onPressEnter={(e) => {
              e.preventDefault();
              onAddCustomModel();
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                onAddCustomModel();
              }
            }}
            placeholder={t("admin.channels.models_custom_input_ph")}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          icon={<Plus className="w-3.5 h-3.5" />}
          onClick={onAddCustomModel}
          className="h-9 px-3 shrink-0 whitespace-nowrap"
        >
          {t("admin.channels.models_add_btn")}
        </Button>

        {localModels.length > 0 && (
          <div ref={catalogPickerRef} className="relative">
            <button
              type="button"
              onClick={() => setCatalogPickerOpen((prev) => !prev)}
              aria-expanded={catalogPickerOpen}
              aria-haspopup="listbox"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)] transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5 text-[var(--action-primary)]" />
              <span>{t("admin.models.tab_models")}</span>
              <span className="px-1.5 py-0.2 rounded-full bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-mono text-[10px] tabular-nums">
                {localModels.length}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-150 ${
                  catalogPickerOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {catalogPickerOpen && (
              <div
                role="dialog"
                aria-label={t("admin.models.tab_models")}
                className="inklore-glass-popover inklore-sheet-enter absolute right-0 mt-2 w-[340px] sm:w-[400px] max-w-[90vw] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_24px_56px_-12px_rgba(15,22,18,0.28)] p-3 space-y-2.5 z-50"
              >
                <div className="flex items-center gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={modelSearchQuery}
                      onChange={(e) => setModelSearchQuery(e.target.value)}
                      placeholder={t("admin.components.search_ph")}
                      autoFocus
                      className="w-full h-8 pl-8 pr-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
                    />
                  </div>
                  <select
                    value={modelCapabilityFilter}
                    onChange={(e) => setModelCapabilityFilter(e.target.value)}
                    aria-label={t("admin.models.filter_type")}
                    className="h-8 px-2 text-[11px] rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer shrink-0"
                  >
                    <option value="all">{t("admin.models.filter_type")}</option>
                    <option value="llm">{t("admin.models.type_text")}</option>
                    <option value="llm_vision">
                      {t("admin.models.type_text")} - {t("admin.models.vision_supported")}
                    </option>
                    <option value="llm_no_vision">
                      {t("admin.models.type_text")} - {t("admin.models.vision_unsupported")}
                    </option>
                    <option value="image">{t("admin.models.type_image")}</option>
                    <option value="embedding">{t("admin.models.type_embedding")}</option>
                    <option value="rerank">{t("admin.models.type_rerank")}</option>
                    <option value="decision">{t("admin.models.type_decision")}</option>
                  </select>
                </div>

                <div className="flex items-center justify-between text-[11px] px-0.5">
                  <span className="text-[var(--text-muted)] tabular-nums">
                    {t("admin.models.tab_models")} ({filteredCatalogModels.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onSelectAllRegistered}
                      className="text-[var(--action-primary)] hover:underline cursor-pointer"
                    >
                      {t("admin.channels.models_select_all")}
                    </button>
                    <span className="text-[var(--border-decorative)]">|</span>
                    <button
                      type="button"
                      onClick={onClearSelected}
                      className="text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                    >
                      {t("admin.channels.models_clear_all")}
                    </button>
                  </div>
                </div>

                <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                  {filteredCatalogModels.length === 0 ? (
                    <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">
                      {t("admin.channels.models_empty_warning")}
                    </div>
                  ) : (
                    filteredCatalogModels.map((m) => {
                      const isChecked = selectedBindings.some(
                        (b) => b.modelId === m.id
                      );
                      const modelType = parseExplicitModelType(m.model_type);
                      const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === modelType);
                      const vendorCode = m.vendor || providerMap.get(m.provider_id)?.code;

                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => onToggleRegisteredModel(m)}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer gap-2 ${
                            isChecked
                              ? "bg-[var(--action-primary)]/10 text-[var(--text-primary)]"
                              : "hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                                isChecked
                                  ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)]"
                                  : "border-[var(--border-control)] bg-[var(--bg-paper)]"
                              }`}
                            >
                              {isChecked && <Check className="w-3 h-3" strokeWidth={2.5} />}
                            </span>
                            <ModelBrandIcon
                              name={m.upstream_name}
                              provider={vendorCode}
                              size={14}
                            />
                            <div className="min-w-0">
                              <div className="font-medium truncate leading-tight">{m.title}</div>
                              <div className="font-mono text-[10px] text-[var(--text-muted)] truncate">
                                {m.upstream_name}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="px-1.5 py-0.2 rounded text-[9px] font-mono bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                              {formatTokenShort(m.context_window)}/{formatTokenShort(m.max_output_tokens)}
                            </span>
                            {!m.latest_pricing && (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-medium bg-[var(--status-warning)]/12 text-[var(--status-warning)]">
                                {t("admin.models.pricing_unset")}
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--action-primary)]/10 text-[var(--action-primary)] whitespace-nowrap">
                              {typeOpt ? t(typeOpt.labelKey) : m.model_type}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 单一已绑定模型路由表（按需内联编辑上游别名） */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[var(--text-secondary)] font-medium tabular-nums">
            {t("admin.channels.modal_model")} ({selectedBindings.length}) · {t("admin.channels.upstream_alias_label")}
          </span>
          {selectedBindings.length > 0 && (
            <button
              type="button"
              onClick={onClearSelected}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer transition-colors"
            >
              {t("admin.channels.models_clear_all")}
            </button>
          )}
        </div>

        <div className="min-h-[48px] max-h-[340px] overflow-y-auto p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] space-y-2">
          {selectedBindings.length === 0 ? (
            <span className="text-[var(--text-muted)] text-[11px] px-1 py-2 block">
              {t("admin.channels.models_empty_warning")}
            </span>
          ) : (
            selectedBindings.map((b) => {
              const bKey = bindingKey(b.modelId, b.protocol);
              const regModel = modelById.get(b.modelId) || modelByUpstream.get(b.canonicalName);
              const regModelType = parseExplicitModelType(regModel?.model_type);
              const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === regModelType);
              const compatProtocols = regModelType
                ? getCompatibleChannelProtocols(regModelType)
                : channelProtocols.map((opt) => opt.id);
              const remainingProtos = compatProtocols.filter(
                (p) => !selectedBindings.some((other) => other.modelId === b.modelId && other.protocol === p)
              );
              const endpointTitle = resolveChannelEndpoint(formBaseUrl, b.protocol, regModelType);
              const showAliasInput = editingAliasKey === bKey || b.upstreamAlias.trim() !== "";
              const routePricing =
                activeEditingChannel && regModel
                  ? resolveChannelRoutePricing(pricings, regModel.id, activeEditingChannel.id, b.protocol)
                  : null;
              const effectivePrice = routePricing || regModel?.latest_pricing || null;
              const isExpanded = expandedBindingKey === bKey;
              const matchedKeyCount = activeEditingChannel
                ? countBindingMatchedKeys(b.modelId, b.protocol)
                : 0;

              return (
                <div
                  key={bKey}
                  className="px-2.5 py-2 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-decorative)] space-y-1.5"
                >
                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <ModelBrandIcon
                        name={b.canonicalName}
                        provider={b.vendor}
                        protocol={b.protocol}
                        size={15}
                      />
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span
                          className="font-mono font-medium text-xs text-[var(--text-primary)] truncate"
                          title={regModel?.title && regModel.title !== b.canonicalName ? `${regModel.title} (${b.canonicalName})` : b.canonicalName}
                        >
                          {b.canonicalName}
                        </span>
                        {typeOpt && (
                          <span className="hidden md:inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-muted)] whitespace-nowrap shrink-0">
                            {t(typeOpt.labelKey)}
                          </span>
                        )}
                        {!b.enabled && (
                          <span className="px-1.5 py-0.2 rounded text-[9px] font-medium bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-decorative)]">
                            {t("admin.components.status_disabled")}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-1 sm:flex-initial justify-end flex-wrap">
                      <div title={endpointTitle}>
                        <IconSelect
                          value={b.protocol}
                          ariaLabel={t("admin.channels.binding_protocol")}
                          size="xs"
                          onChange={(val) => {
                            const next = normalizeProtocolId(val);
                            if (next) onUpdateBindingProtocol(b.modelId, b.protocol, next);
                          }}
                          options={compatProtocols.map((p) => ({
                            value: p,
                            label: p,
                            icon: <ModelBrandIcon protocol={p} size={12} />,
                            disabled:
                              p !== b.protocol &&
                              selectedBindings.some(
                                (other) =>
                                  other.modelId === b.modelId && other.protocol === p
                              ),
                          }))}
                          className="min-w-[112px]"
                        />
                      </div>

                      {regModel && remainingProtos.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onAddRegisteredBinding(regModel, remainingProtos[0])}
                          title={t("admin.channels.add_protocol_variant")}
                          className="h-7 px-2 rounded-md border border-dashed border-[var(--border-decorative)] text-[10px] font-mono text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10 hover:border-[var(--action-primary)]/40 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                        >
                          +{remainingProtos[0]}
                        </button>
                      )}

                      {showAliasInput ? (
                        <input
                          type="text"
                          autoFocus={editingAliasKey === bKey}
                          value={b.upstreamAlias}
                          onChange={(e) =>
                            onUpdateUpstreamAlias(b.modelId, b.protocol, e.target.value)
                          }
                          onBlur={() => {
                            if (editingAliasKey === bKey && b.upstreamAlias.trim() === "") {
                              setEditingAliasKey(null);
                            }
                          }}
                          placeholder={b.canonicalName}
                          title={t("admin.channels.upstream_alias_hint")}
                          className="h-7 w-28 sm:w-36 px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-1 focus:ring-[var(--focus-ring)]/25"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => setEditingAliasKey(bKey)}
                          title={t("admin.channels.upstream_alias_hint")}
                          className="h-7 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-decorative)] inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>{t("admin.channels.upstream_alias_label")}</span>
                        </button>
                      )}

                      {regModel && (
                        <button
                          type="button"
                          onClick={() => setExpandedBindingKey(isExpanded ? null : bKey)}
                          title={t("admin.channels.binding_specs_title")}
                          className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[10px] font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                            isExpanded
                              ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                              : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--action-primary)]/40 hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                          <span>{t("admin.channels.binding_specs_btn")}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onRemoveBinding(b.modelId, b.protocol)}
                        aria-label={t("common.delete")}
                        className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 cursor-pointer shrink-0 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {regModel && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] pl-5">
                      <span className="px-1.5 py-0.2 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)] font-mono">
                        {formatTokenShort(regModel.context_window)} / {formatTokenShort(regModel.max_output_tokens)}
                      </span>
                      {hasVisionCapability(regModel.capabilities) && (
                        <span className="px-1.5 py-0.2 rounded bg-[var(--status-success)]/12 text-[var(--status-success)] font-medium">
                          {t("admin.models.cap_vision")}
                        </span>
                      )}
                      {regModelType === "llm" && hasCapability(regModel.capabilities, "tools") && (
                        <span className="px-1.5 py-0.2 rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                          {t("admin.models.cap_tools")}
                        </span>
                      )}
                      {regModelType === "llm" && hasCapability(regModel.capabilities, "structured") && (
                        <span className="px-1.5 py-0.2 rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                          {t("admin.models.cap_structured")}
                        </span>
                      )}
                      {regModelType === "llm" && hasCapability(regModel.capabilities, "reasoning") && (
                        <span className="px-1.5 py-0.2 rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                          {t("admin.models.cap_reasoning")}
                        </span>
                      )}
                      {activeEditingChannel && (
                        <button
                          type="button"
                          onClick={onSwitchToKeysTab}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-medium cursor-pointer transition-opacity hover:opacity-85 ${
                            matchedKeyCount > 0
                              ? "bg-[var(--status-success)]/12 text-[var(--status-success)]"
                              : "bg-[var(--status-warning)]/12 text-[var(--status-warning)]"
                          }`}
                        >
                          <KeyRound className="w-2.5 h-2.5" />
                          <span className="tabular-nums">
                            {matchedKeyCount > 0
                              ? t("admin.models.channels_matched_keys", String(matchedKeyCount))
                              : t("admin.models.channels_no_matched_keys")}
                          </span>
                        </button>
                      )}
                      {effectivePrice ? (
                        <span
                          className="px-1.5 py-0.2 rounded font-mono bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-secondary)] max-w-[260px] truncate"
                          title={effectivePrice.expr_source}
                        >
                          {routePricing ? "★ " : ""}
                          {effectivePrice.currency} v{effectivePrice.version} · {effectivePrice.expr_source}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setExpandedBindingKey(bKey)}
                          className="px-1.5 py-0.2 rounded bg-[var(--status-warning)]/12 text-[var(--status-warning)] font-medium hover:underline cursor-pointer"
                        >
                          {t("admin.models.pricing_unset")}
                        </button>
                      )}
                    </div>
                  )}

                  {isExpanded && regModel && (
                    <ChannelBindingSpecEditor
                      model={regModel}
                      channelId={activeEditingChannel?.id}
                      routeProtocol={b.protocol}
                      routePricing={routePricing}
                      priority={b.priority}
                      weight={b.weight}
                      enabled={b.enabled}
                      onChangeRoute={(patch) =>
                        onUpdateBindingRoute(b.modelId, b.protocol, patch)
                      }
                      onModelUpdated={(updated) => {
                        setLocalModels((prev) =>
                          prev.map((item) => (item.id === updated.id ? updated : item))
                        );
                      }}
                      onPricingSaved={onSuccess}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
