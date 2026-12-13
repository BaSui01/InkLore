import { useEffect, useState } from "react";
import { Coins, Cpu, Save } from "lucide-react";
import { Button, Input, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type {
  ChannelProtocol,
  LlmModel,
  LlmPricing,
} from "../api/adminApi";
import { createLlmPricing, updateLlmModel } from "../api/adminApi";
import {
  ModelTokenFields,
  validateModelTokenTernary,
} from "../components/ModelTokenFields";
import {
  EMBEDDING_DIMENSION_PRESETS,
  EXPR_TEMPLATE_OPTIONS,
  ThinkingEffort,
  THINKING_EFFORT_OPTIONS,
  buildModelUpdatePayload,
  composeModelCapabilities,
  hasCapability,
  hasVisionCapability,
  parseExplicitModelType,
  supportsVisionForModelType,
} from "../utils/modelCapabilities";

interface ChannelBindingSpecEditorProps {
  model: LlmModel;
  channelId?: string;
  routeProtocol: ChannelProtocol;
  routePricing: LlmPricing | null;
  priority: string;
  weight: string;
  enabled: boolean;
  onChangeRoute: (patch: { priority?: string; weight?: string; enabled?: boolean }) => void;
  onModelUpdated: (updated: LlmModel) => void;
  onPricingSaved: () => Promise<void>;
}

export function ChannelBindingSpecEditor({
  model,
  channelId,
  routeProtocol,
  routePricing,
  priority,
  weight,
  enabled,
  onChangeRoute,
  onModelUpdated,
  onPricingSaved,
}: ChannelBindingSpecEditorProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const modelType = parseExplicitModelType(model.model_type) || "llm";

  const [vision, setVision] = useState(hasVisionCapability(model.capabilities));
  const [tools, setTools] = useState(hasCapability(model.capabilities, "tools"));
  const [structured, setStructured] = useState(hasCapability(model.capabilities, "structured"));
  const [reasoning, setReasoning] = useState(hasCapability(model.capabilities, "reasoning"));
  const [thinkingEfforts, setThinkingEfforts] = useState<ThinkingEffort[]>(
    (model.supported_thinking_efforts?.length
      ? model.supported_thinking_efforts
      : ["off"]) as ThinkingEffort[]
  );
  const [defaultThinking, setDefaultThinking] = useState<ThinkingEffort>(
    (model.default_thinking_effort as ThinkingEffort) || "off"
  );
  const [contextWindow, setContextWindow] = useState(String(model.context_window));
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(model.max_output_tokens));
  const [embeddingDims, setEmbeddingDims] = useState(
    model.embedding_dimensions != null ? String(model.embedding_dimensions) : "1536"
  );
  const [savingModel, setSavingModel] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);

  const [pricingScope, setPricingScope] = useState<"channel" | "default">(
    channelId ? "channel" : "default"
  );
  const [priceCurrency, setPriceCurrency] = useState<"USD" | "CNY">("USD");
  const [priceExpr, setPriceExpr] = useState("");
  const [savingPrice, setSavingPrice] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);

  useEffect(() => {
    setVision(hasVisionCapability(model.capabilities));
    setTools(hasCapability(model.capabilities, "tools"));
    setStructured(hasCapability(model.capabilities, "structured"));
    setReasoning(hasCapability(model.capabilities, "reasoning"));
    const effs = (
      model.supported_thinking_efforts?.length
        ? model.supported_thinking_efforts
        : ["off"]
    ) as ThinkingEffort[];
    setThinkingEfforts(effs);
    setDefaultThinking((model.default_thinking_effort as ThinkingEffort) || effs[0]);
    setContextWindow(String(model.context_window));
    setMaxOutputTokens(String(model.max_output_tokens));
    setEmbeddingDims(
      model.embedding_dimensions != null ? String(model.embedding_dimensions) : "1536"
    );
    setModelError(null);
  }, [model]);

  useEffect(() => {
    const scope = channelId ? pricingScope : "default";
    const base =
      scope === "channel"
        ? routePricing || model.latest_pricing || null
        : model.latest_pricing || routePricing || null;
    setPriceCurrency(base?.currency === "CNY" ? "CNY" : "USD");
    setPriceExpr(base?.expr_source || "");
    setPriceError(null);
  }, [channelId, pricingScope, routePricing, model.latest_pricing]);

  const handleSaveModelSpecs = async () => {
    if (savingModel) return;
    const tokenCheck = validateModelTokenTernary(modelType, contextWindow, maxOutputTokens);
    if (tokenCheck.errorKey) {
      setModelError(t(tokenCheck.errorKey));
      return;
    }

    if (
      modelType === "llm" &&
      (thinkingEfforts.length === 0 || !thinkingEfforts.includes(defaultThinking))
    ) {
      setModelError(t("admin.models.err_thinking_required"));
      return;
    }

    let nextEmbeddingDims: number | null = null;
    if (modelType === "embedding") {
      const dim = Number(embeddingDims.trim());
      if (!Number.isInteger(dim) || dim < 64 || dim > 8192) {
        setModelError(t("admin.models.err_embedding_dims_range"));
        return;
      }
      nextEmbeddingDims = dim;
    }

    const capabilities = composeModelCapabilities({
      modelType,
      vision: supportsVisionForModelType(modelType) && vision,
      tools: modelType === "llm" && tools,
      structured: modelType === "llm" && structured,
      reasoning:
        modelType === "llm" &&
        (reasoning || thinkingEfforts.some((e) => e !== "off")),
    });

    setSavingModel(true);
    setModelError(null);
    try {
      const payload = buildModelUpdatePayload(model, {
        capabilities,
        supported_thinking_efforts: modelType === "llm" ? thinkingEfforts : ["off"],
        default_thinking_effort: modelType === "llm" ? defaultThinking : "off",
        context_window: tokenCheck.contextWindow,
        max_output_tokens: tokenCheck.maxOutputTokens,
        embedding_dimensions: nextEmbeddingDims,
      });
      const updated = await updateLlmModel(model.id, payload);
      onModelUpdated(updated);
      toast.success(t("admin.channels.binding_model_saved"));
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await onPricingSaved();
    } catch (err: unknown) {
      setModelError(safeErrorText(err, t));
    } finally {
      setSavingModel(false);
    }
  };

  const handlePublishPricing = async () => {
    if (savingPrice) return;
    const expr = priceExpr.trim();
    if (!expr.startsWith("v1:")) {
      setPriceError(t("admin.models.err_pricing_expr_v1"));
      return;
    }

    setSavingPrice(true);
    setPriceError(null);
    try {
      const useChannelScope = Boolean(channelId) && pricingScope === "channel";
      await createLlmPricing({
        model_id: model.id,
        ...(useChannelScope ? { channel_id: channelId, protocol: routeProtocol } : {}),
        currency: priceCurrency,
        expr_source: expr,
        effective_at: new Date().toISOString(),
      });
      toast.success(t("admin.models.channels_pricing_saved"));
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await onPricingSaved();
    } catch (err: unknown) {
      setPriceError(safeErrorText(err, t));
    } finally {
      setSavingPrice(false);
    }
  };

  return (
    <div className="mt-2 pt-2.5 border-t border-[var(--border-subtle)] space-y-3 text-xs">
      {/* 1. 路由级优先级、权重与启停（随渠道保存一起持久化） */}
      <div className="rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] p-2.5 space-y-2">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
          {t("admin.channels.binding_route_settings")}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-center">
          <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
            <span>{t("admin.channels.modal_priority")}</span>
            <Input
              type="number"
              min={0}
              max={100}
              value={priority}
              onChange={(e) => onChangeRoute({ priority: e.target.value })}
              className="h-7 font-mono text-xs"
            />
          </label>
          <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
            <span>{t("admin.channels.col_weight")}</span>
            <Input
              type="number"
              min={1}
              max={1000}
              value={weight}
              onChange={(e) => onChangeRoute({ weight: e.target.value })}
              className="h-7 font-mono text-xs"
            />
          </label>
          <label className="col-span-2 flex items-center gap-2 pt-4 cursor-pointer select-none text-xs text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => onChangeRoute({ enabled: e.target.checked })}
              className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
            />
            <span>{t("admin.models.channels_route_enabled")}</span>
          </label>
        </div>
      </div>

      {/* 2. 模型能力、上下文窗口与最大输出 */}
      <div className="rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] p-2.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
            <Cpu className="w-3.5 h-3.5 text-[var(--action-primary)]" />
            <span>{t("admin.channels.binding_model_specs_section")}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            icon={<Save className="w-3 h-3" />}
            loading={savingModel}
            onClick={handleSaveModelSpecs}
            className="h-7 px-2.5 text-[11px]"
          >
            {t("admin.channels.binding_save_model_btn")}
          </Button>
        </div>

        {modelError && (
          <div className="p-2 rounded bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-[11px]">
            {modelError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {supportsVisionForModelType(modelType) && (
            <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] cursor-pointer">
              <input
                type="checkbox"
                checked={vision}
                onChange={(e) => setVision(e.target.checked)}
                className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
              />
              <span>{t("admin.models.cap_vision")}</span>
            </label>
          )}
          {modelType === "llm" && (
            <>
              <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={tools}
                  onChange={(e) => setTools(e.target.checked)}
                  className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                />
                <span>{t("admin.models.cap_tools")}</span>
              </label>
              <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={structured}
                  onChange={(e) => setStructured(e.target.checked)}
                  className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                />
                <span>{t("admin.models.cap_structured")}</span>
              </label>
              <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={reasoning}
                  onChange={(e) => setReasoning(e.target.checked)}
                  className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                />
                <span>{t("admin.models.cap_reasoning")}</span>
              </label>
            </>
          )}
        </div>

        {modelType === "llm" && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1">
              {THINKING_EFFORT_OPTIONS.map((opt) => {
                const active = thinkingEfforts.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      const next = active
                        ? thinkingEfforts.filter((x) => x !== opt.id)
                        : [...thinkingEfforts, opt.id];
                      if (next.length === 0) return;
                      setThinkingEfforts(next);
                      if (!next.includes(defaultThinking)) setDefaultThinking(next[0]);
                    }}
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium cursor-pointer transition-colors ${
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
            <select
              value={defaultThinking}
              onChange={(e) => setDefaultThinking(e.target.value as ThinkingEffort)}
              className="h-7 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-[11px]"
            >
              {thinkingEfforts.map((eff) => {
                const opt = THINKING_EFFORT_OPTIONS.find((x) => x.id === eff);
                return (
                  <option key={eff} value={eff}>
                    {t("admin.models.default_prefix")}: {opt ? t(opt.labelKey) : eff}
                  </option>
                );
              })}
            </select>
          </div>
        )}

        {modelType === "embedding" && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-[var(--text-secondary)]">
              {t("admin.models.embedding_dims_label")}
            </span>
            <Input
              type="number"
              min={64}
              max={8192}
              value={embeddingDims}
              onChange={(e) => setEmbeddingDims(e.target.value)}
              className="w-28 h-7 font-mono text-xs"
            />
            <div className="flex flex-wrap gap-1">
              {EMBEDDING_DIMENSION_PRESETS.map((dim) => (
                <button
                  key={dim}
                  type="button"
                  onClick={() => setEmbeddingDims(String(dim))}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] border border-[var(--border-decorative)] cursor-pointer"
                >
                  {dim}
                </button>
              ))}
            </div>
          </div>
        )}

        <ModelTokenFields
          modelType={modelType}
          formModelContextWindow={contextWindow}
          formModelMaxOutput={maxOutputTokens}
          setFormModelContextWindow={setContextWindow}
          setFormModelMaxOutput={setMaxOutputTokens}
        />
      </div>

      {/* 3. 价格配置（支持渠道专属价或模型默认价） */}
      <div className="rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
            <Coins className="w-3.5 h-3.5 text-[var(--status-warning)]" />
            <span>{t("admin.channels.binding_pricing_section")}</span>
          </div>
          {channelId && (
            <select
              value={pricingScope}
              onChange={(e) => setPricingScope(e.target.value as "channel" | "default")}
              className="h-7 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-[11px]"
            >
              <option value="channel">{t("admin.channels.binding_pricing_scope_channel")}</option>
              <option value="default">{t("admin.channels.binding_pricing_scope_default")}</option>
            </select>
          )}
        </div>

        {priceError && (
          <div className="p-2 rounded bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-[11px]">
            {priceError}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <label className="sm:col-span-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
            <span>{t("admin.users.pricing_currency")}</span>
            <select
              value={priceCurrency}
              onChange={(e) => setPriceCurrency(e.target.value as "USD" | "CNY")}
              className="w-full h-8 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs font-mono"
            >
              <option value="USD">USD</option>
              <option value="CNY">CNY</option>
            </select>
          </label>
          <label className="sm:col-span-3 space-y-1 text-[11px] text-[var(--text-secondary)]">
            <span>{t("admin.billing.expr_templates_label")}</span>
            <select
              value=""
              onChange={(e) => {
                const found = EXPR_TEMPLATE_OPTIONS.find((x) => x.id === e.target.value);
                if (found?.expr) setPriceExpr(found.expr);
              }}
              className="w-full h-8 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs"
            >
              <option value="">{t("admin.channels.batch_expr_template_ph")}</option>
              {EXPR_TEMPLATE_OPTIONS.filter((x) => x.id).map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.label}
                </option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-5 space-y-1 text-[11px] text-[var(--text-secondary)]">
            <span>{t("admin.models.pricing_expr_label")}</span>
            <Input
              value={priceExpr}
              onChange={(e) => setPriceExpr(e.target.value)}
              placeholder='v1:tier("default", p*2.5 + cr*0.25 + c*10)'
              className="h-8 font-mono text-xs"
            />
          </label>
          <div className="sm:col-span-2 flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={savingPrice}
              onClick={handlePublishPricing}
              className="w-full h-8 px-2"
            >
              {t("admin.channels.binding_save_pricing_btn")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
