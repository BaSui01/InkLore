/**
 * @inklore/admin-console - 计费规则、billingexpr v1 工作室、钱包与计费分组面板 (BillingRulesPanel)
 * 严格遵循单标准架构与定点整数结算规范：
 * - 日算力预算 + 显式 usd_to_cny_rate 汇率配置
 * - billingexpr v1 表达式编辑器 + 5 类模型官方模板 + POST /v1/llm/pricing/preview 试算器
 * - 计费分组与用户钱包配额及流水审计 (WalletsAndGroupsPanel)
 */

import React, { useEffect, useMemo, useState } from "react";
import {
  Code2,
  Coins,
  Database,
  Layers,
  Play,
  Save,
  Send,
} from "lucide-react";
import { safeErrorText } from "@inklore/transport";
import {
  Badge,
  Button,
  CopyButton,
  Input,
  ModelBrandIcon,
  useToast,
} from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import {
  ChannelProtocol,
  LlmBudget,
  LlmModel,
  LlmPricing,
  PlatformMember,
  PricingPreviewResponse,
  createLlmPricing,
  previewLlmPricing,
  updateLlmBudget,
} from "../api/adminApi";
import { useLlmProtocols } from "../hooks/useLlmProtocols";
import { navigateAdmin } from "../navigation";
import { WalletsAndGroupsPanel } from "./WalletsAndGroupsPanel";

interface BillingTemplate {
  id: string;
  labelKey: string;
  protocol: ChannelProtocol;
  expr: string;
  sample: {
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number;
    cache_creation_5m_tokens: number;
    cache_creation_1h_tokens: number;
    image_input_tokens: number;
    image_output_tokens: number;
    image_count: number;
    paramsJson: string;
  };
}

const OFFICIAL_BILLING_TEMPLATES: BillingTemplate[] = [
  {
    id: "claude_tiered_cache",
    labelKey: "admin.billing.tpl_claude_cache",
    protocol: "anthropic",
    expr: 'v1:(len > 200000 ? tier("gt_200k", p*6 + cr*0.6 + cc*7.5 + cc1h*12 + c*22.5) : tier("base", p*3 + cr*0.3 + cc*3.75 + cc1h*6 + c*15))',
    sample: {
      input_tokens: 120000,
      output_tokens: 4000,
      cached_input_tokens: 30000,
      cache_creation_5m_tokens: 10000,
      cache_creation_1h_tokens: 5000,
      image_input_tokens: 0,
      image_output_tokens: 0,
      image_count: 0,
      paramsJson: "{}",
    },
  },
  {
    id: "openai_responses_tier",
    labelKey: "admin.billing.tpl_openai_responses",
    protocol: "responses",
    expr: 'v1:tier("default", p*2.5 + cr*0.25 + c*10) ||| (param("service_tier") == "fast" ? 2.0 : 1.0)',
    sample: {
      input_tokens: 50000,
      output_tokens: 2000,
      cached_input_tokens: 10000,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      image_input_tokens: 0,
      image_output_tokens: 0,
      image_count: 0,
      paramsJson: '{"service_tier":"fast"}',
    },
  },
  {
    id: "image_token",
    labelKey: "admin.billing.tpl_image_token",
    protocol: "openai",
    expr: 'v1:tier("token_image", p*5 + img*10 + img_o*40)',
    sample: {
      input_tokens: 1500,
      output_tokens: 4160,
      cached_input_tokens: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      image_input_tokens: 1000,
      image_output_tokens: 4160,
      image_count: 1,
      paramsJson: "{}",
    },
  },
  {
    id: "image_per_image",
    labelKey: "admin.billing.tpl_image_fixed",
    protocol: "openai",
    expr: 'v1:tier("per_image", (param("quality") == "high" ? fixed(0.08) : fixed(0.04)) * image_count)',
    sample: {
      input_tokens: 200,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      image_input_tokens: 0,
      image_output_tokens: 0,
      image_count: 2,
      paramsJson: '{"quality":"high"}',
    },
  },
  {
    id: "decision_zero_out",
    labelKey: "admin.billing.tpl_decision",
    protocol: "gemini",
    expr: 'v1:tier("system_one", p*0.10 + img*0.10)',
    sample: {
      input_tokens: 8000,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      image_input_tokens: 516,
      image_output_tokens: 0,
      image_count: 0,
      paramsJson: "{}",
    },
  },
  {
    id: "embedding",
    labelKey: "admin.billing.tpl_embedding",
    protocol: "openai",
    expr: 'v1:tier("embedding", p*0.13)',
    sample: {
      input_tokens: 100000,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      image_input_tokens: 0,
      image_output_tokens: 0,
      image_count: 0,
      paramsJson: "{}",
    },
  },
  {
    id: "rerank",
    labelKey: "admin.billing.tpl_rerank",
    protocol: "openai",
    expr: 'v1:tier("rerank", p*0.05)',
    sample: {
      input_tokens: 40000,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      image_input_tokens: 0,
      image_output_tokens: 0,
      image_count: 0,
      paramsJson: "{}",
    },
  },
];

interface BillingRulesPanelProps {
  budget: LlmBudget | null;
  pricings: LlmPricing[];
  models: LlmModel[];
  members: PlatformMember[];
  onBudgetUpdated: (updated: LlmBudget) => void;
  onPricingCreated?: () => Promise<void> | void;
  onSuccess: (msg: string) => void;
}

export function BillingRulesPanel({
  budget,
  pricings,
  models,
  members,
  onBudgetUpdated,
  onPricingCreated,
  onSuccess,
}: BillingRulesPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { channelProtocols } = useLlmProtocols();

  // 预算与汇率状态
  const [budgetLimitInput, setBudgetLimitInput] = useState(() =>
    budget ? (budget.daily_limit_micros / 1_000_000).toFixed(2) : ""
  );
  const [usdToCnyInput, setUsdToCnyInput] = useState(() =>
    budget?.usd_to_cny_rate ? String(budget.usd_to_cny_rate) : "7.2"
  );
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [budgetMessage, setBudgetMessage] = useState<string | null>(null);

  useEffect(() => {
    if (budget) {
      setBudgetLimitInput((budget.daily_limit_micros / 1_000_000).toFixed(2));
      if (budget.usd_to_cny_rate) {
        setUsdToCnyInput(String(budget.usd_to_cny_rate));
      }
    }
  }, [budget]);

  // BillingExpr v1 编辑器 & 试算器状态
  const [exprSource, setExprSource] = useState(OFFICIAL_BILLING_TEMPLATES[1].expr);
  const [previewProtocol, setPreviewProtocol] = useState<ChannelProtocol>("responses");
  const [previewInputTokens, setPreviewInputTokens] = useState("50000");
  const [previewOutputTokens, setPreviewOutputTokens] = useState("2000");
  const [previewCachedTokens, setPreviewCachedTokens] = useState("10000");
  const [previewCache5mTokens, setPreviewCache5mTokens] = useState("0");
  const [previewCache1hTokens, setPreviewCache1hTokens] = useState("0");
  const [previewImageInTokens, setPreviewImageInTokens] = useState("0");
  const [previewImageOutTokens, setPreviewImageOutTokens] = useState("0");
  const [previewImageCount, setPreviewImageCount] = useState("0");
  const [previewGroupRatio, setPreviewGroupRatio] = useState("1.0");
  const [previewUsdToCny, setPreviewUsdToCny] = useState(() =>
    budget?.usd_to_cny_rate ? String(budget.usd_to_cny_rate) : "7.2"
  );
  const [previewParamsJson, setPreviewParamsJson] = useState('{"service_tier":"fast"}');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<PricingPreviewResponse | null>(null);

  // 从工作室直接发布定价修订
  const [publishModelId, setPublishModelId] = useState("");
  const [publishCurrency, setPublishCurrency] = useState<"USD" | "CNY">("USD");
  const [publishingPricing, setPublishingPricing] = useState(false);

  const modelMap = useMemo(() => {
    const map = new Map<string, LlmModel>();
    models.forEach((m) => map.set(m.id, m));
    return map;
  }, [models]);

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!budget) return;
    const limitNum = parseFloat(budgetLimitInput);
    const rateNum = parseFloat(usdToCnyInput);
    if (Number.isNaN(limitNum) || limitNum < 0) {
      setBudgetMessage(t("admin.billing.err_budget_limit"));
      return;
    }
    if (Number.isNaN(rateNum) || rateNum <= 0) {
      setBudgetMessage(t("admin.billing.err_usd_to_cny_rate"));
      return;
    }
    const micros = Math.round(limitNum * 1_000_000);
    setBudgetSaving(true);
    setBudgetMessage(null);
    try {
      const updated = await updateLlmBudget({
        daily_limit_micros: micros,
        usd_to_cny_rate: rateNum,
        expected_revision: budget.revision,
      });
      onBudgetUpdated(updated);
      const msg = t("admin.users.success_budget_saved");
      onSuccess(msg);
      toast.success(msg);
    } catch (err: unknown) {
      setBudgetMessage(safeErrorText(err, t));
    } finally {
      setBudgetSaving(false);
    }
  };

  const handleApplyTemplate = (tpl: BillingTemplate) => {
    setExprSource(tpl.expr);
    setPreviewProtocol(tpl.protocol);
    setPreviewInputTokens(String(tpl.sample.input_tokens));
    setPreviewOutputTokens(String(tpl.sample.output_tokens));
    setPreviewCachedTokens(String(tpl.sample.cached_input_tokens));
    setPreviewCache5mTokens(String(tpl.sample.cache_creation_5m_tokens));
    setPreviewCache1hTokens(String(tpl.sample.cache_creation_1h_tokens));
    setPreviewImageInTokens(String(tpl.sample.image_input_tokens));
    setPreviewImageOutTokens(String(tpl.sample.image_output_tokens));
    setPreviewImageCount(String(tpl.sample.image_count));
    setPreviewParamsJson(tpl.sample.paramsJson);
    setPreviewError(null);
  };

  const handleRunPreview = async () => {
    const expr = exprSource.trim();
    if (!expr) {
      setPreviewError(t("admin.models.err_pricing_expr_v1"));
      return;
    }
    let parsedParams: Record<string, unknown> = {};
    if (previewParamsJson.trim()) {
      try {
        const val = JSON.parse(previewParamsJson);
        if (!val || typeof val !== "object" || Array.isArray(val)) {
          setPreviewError(t("admin.billing.err_params_json"));
          return;
        }
        parsedParams = val as Record<string, unknown>;
      } catch {
        setPreviewError(t("admin.billing.err_params_json"));
        return;
      }
    }

    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await previewLlmPricing({
        expr_source: expr,
        protocol: previewProtocol,
        input_tokens: Math.max(0, Number(previewInputTokens) || 0),
        output_tokens: Math.max(0, Number(previewOutputTokens) || 0),
        cached_input_tokens: Math.max(0, Number(previewCachedTokens) || 0),
        cache_creation_5m_tokens: Math.max(0, Number(previewCache5mTokens) || 0),
        cache_creation_1h_tokens: Math.max(0, Number(previewCache1hTokens) || 0),
        image_input_tokens: Math.max(0, Number(previewImageInTokens) || 0),
        image_output_tokens: Math.max(0, Number(previewImageOutTokens) || 0),
        image_count: Math.max(0, Number(previewImageCount) || 0),
        params: parsedParams,
        group_ratio: Math.max(0, Number(previewGroupRatio) || 0),
        usd_to_cny_rate: Math.max(0.0001, Number(previewUsdToCny) || 7.2),
      });
      setPreviewResult(res);
    } catch (err: unknown) {
      setPreviewResult(null);
      setPreviewError(safeErrorText(err, t));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handlePublishPricing = async () => {
    const expr = exprSource.trim();
    if (!publishModelId) {
      setPreviewError(t("admin.billing.err_select_model_publish"));
      return;
    }
    if (!expr.startsWith("v1:")) {
      setPreviewError(t("admin.models.err_pricing_expr_v1"));
      return;
    }
    setPublishingPricing(true);
    setPreviewError(null);
    try {
      await createLlmPricing({
        model_id: publishModelId,
        currency: publishCurrency,
        expr_source: expr,
        effective_at: new Date().toISOString(),
      });
      const msg = t("common.success");
      onSuccess(msg);
      toast.success(msg);
      if (onPricingCreated) {
        await onPricingCreated();
      }
    } catch (err: unknown) {
      setPreviewError(safeErrorText(err, t));
    } finally {
      setPublishingPricing(false);
    }
  };

  const formatDate = (isoStr: string) => {
    if (!isoStr) return "-";
    try {
      const d = new Date(isoStr);
      return (
        d.toLocaleDateString() +
        " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      );
    } catch {
      return isoStr;
    }
  };

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      {/* 日算力预算与汇率配置卡片 */}
      <div className="p-5 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl shadow-[0_1px_2px_rgba(24,32,26,0.03)] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
          <div className="space-y-0.5">
            <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
              <Database className="w-4 h-4 text-[var(--action-primary)]" />
              <span>{t("admin.users.budget_card_title")}</span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              {t("admin.users.billing_desc")}
            </p>
          </div>

          <Badge
            variant={budget?.over_budget ? "danger" : "success"}
            size="sm"
            className="font-medium"
          >
            {budget?.over_budget
              ? t("admin.users.budget_status_over")
              : t("admin.users.budget_status_normal")}
          </Badge>
        </div>

        {/* 预算关键指标网格 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 tabular-nums">
          <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1">
            <div className="text-xs text-[var(--text-secondary)]">
              {t("admin.users.budget_limit_label")}
            </div>
            <div className="text-xl font-bold font-mono text-[var(--text-primary)]">
              {budget && budget.daily_limit_micros === 0
                ? t("admin.dashboard.budget_unlimited")
                : `￥${budget ? (budget.daily_limit_micros / 1_000_000).toFixed(2) : "0.00"}`}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1">
            <div className="text-xs text-[var(--text-secondary)]">
              {t("admin.users.budget_spent_label")}
            </div>
            <div className="text-xl font-bold font-mono text-[var(--status-warning)]">
              ￥{budget ? (budget.spent_micros / 1_000_000).toFixed(4) : "0.0000"}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1">
            <div className="text-xs text-[var(--text-secondary)]">
              {t("admin.users.budget_remaining_label")}
            </div>
            <div className="text-xl font-bold font-mono text-[var(--status-success)]">
              {budget && budget.daily_limit_micros === 0
                ? t("admin.users.budget_unlimited_badge")
                : `￥${
                    budget
                      ? (
                          Math.max(0, budget.daily_limit_micros - budget.spent_micros) /
                          1_000_000
                        ).toFixed(2)
                      : "0.00"
                  }`}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1">
            <div className="text-xs text-[var(--text-secondary)]">
              {t("admin.billing.usd_to_cny_rate_label")}
            </div>
            <div className="text-xl font-bold font-mono text-[var(--action-primary)]">
              1 USD = {(budget?.usd_to_cny_rate ?? 7.2).toFixed(4)} CNY
            </div>
          </div>
        </div>

        {/* 预算与汇率调整表单 */}
        <form
          onSubmit={handleSaveBudget}
          className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-end gap-3"
        >
          <div className="space-y-1.5 flex-1 min-w-[200px] max-w-xs">
            <label
              htmlFor="billing-budget-limit"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              {t("admin.users.budget_limit_label")}
            </label>
            <Input
              id="billing-budget-limit"
              type="number"
              step="0.01"
              min="0"
              value={budgetLimitInput}
              onChange={(e) => setBudgetLimitInput(e.target.value)}
              placeholder="100.00"
              className="w-full text-xs font-mono"
              disabled={budgetSaving}
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              {t("admin.users.budget_limit_unlimited_hint")}
            </p>
          </div>

          <div className="space-y-1.5 w-44">
            <label
              htmlFor="billing-usd-cny-rate"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              {t("admin.billing.usd_to_cny_rate_label")}
            </label>
            <Input
              id="billing-usd-cny-rate"
              type="number"
              step="0.0001"
              min="0.0001"
              value={usdToCnyInput}
              onChange={(e) => setUsdToCnyInput(e.target.value)}
              placeholder="7.2000"
              className="w-full text-xs font-mono"
              disabled={budgetSaving}
            />
          </div>

          <Button
            type="submit"
            variant="primary"
            size="sm"
            icon={<Save className="w-3.5 h-3.5" />}
            loading={budgetSaving}
            className="min-h-[44px] sm:min-h-0"
          >
            {t("admin.users.btn_save_budget")}
          </Button>

          {budgetMessage && (
            <span className="text-xs text-[var(--status-danger)] font-medium py-1.5">
              {budgetMessage}
            </span>
          )}
        </form>
      </div>

      {/* billingexpr v1 表达式计费工作室 & Dry-Run 试算器 */}
      <div className="p-5 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl shadow-[0_1px_2px_rgba(24,32,26,0.03)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
          <div className="space-y-0.5">
            <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
              <Code2 className="w-4 h-4 text-[var(--action-primary)]" />
              <span>{t("admin.billing.expr_studio_title")}</span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              {t("admin.billing.expr_studio_desc")}
            </p>
          </div>
        </div>

        {/* 官方五类模型一键模板库 */}
        <div className="space-y-1.5">
          <span className="text-xs font-semibold text-[var(--text-secondary)] block">
            {t("admin.billing.expr_templates_label")}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {OFFICIAL_BILLING_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => handleApplyTemplate(tpl)}
                className="px-2.5 py-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] hover:border-[var(--action-primary)] hover:text-[var(--action-primary)] text-[11px] font-medium transition-colors cursor-pointer"
              >
                {t(tpl.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* 表达式源码编辑器 */}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[var(--text-secondary)] block">
            {t("admin.billing.expr_source_label")}
          </label>
          <textarea
            value={exprSource}
            onChange={(e) => setExprSource(e.target.value)}
            rows={3}
            spellCheck={false}
            placeholder='v1:tier("default", p*2.5 + cr*0.25 + c*10)'
            className="w-full p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
          />
        </div>

        {/* Dry-Run 试算参数网格 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">protocol</span>
            <select
              value={previewProtocol}
              onChange={(e) => setPreviewProtocol(e.target.value as ChannelProtocol)}
              className="w-full h-8 px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-xs"
            >
              {channelProtocols.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">input_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewInputTokens}
              onChange={(e) => setPreviewInputTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">output_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewOutputTokens}
              onChange={(e) => setPreviewOutputTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">cached_input_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewCachedTokens}
              onChange={(e) => setPreviewCachedTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">cache_5m_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewCache5mTokens}
              onChange={(e) => setPreviewCache5mTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">cache_1h_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewCache1hTokens}
              onChange={(e) => setPreviewCache1hTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">image_input_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewImageInTokens}
              onChange={(e) => setPreviewImageInTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">image_output_tokens</span>
            <Input
              type="number"
              min="0"
              value={previewImageOutTokens}
              onChange={(e) => setPreviewImageOutTokens(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">image_count</span>
            <Input
              type="number"
              min="0"
              value={previewImageCount}
              onChange={(e) => setPreviewImageCount(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">group_ratio</span>
            <Input
              type="number"
              step="0.01"
              min="0"
              value={previewGroupRatio}
              onChange={(e) => setPreviewGroupRatio(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">usd_to_cny_rate</span>
            <Input
              type="number"
              step="0.0001"
              min="0.0001"
              value={previewUsdToCny}
              onChange={(e) => setPreviewUsdToCny(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">params (JSON)</span>
            <Input
              value={previewParamsJson}
              onChange={(e) => setPreviewParamsJson(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </label>
        </div>

        {/* 操作按钮：Dry-Run 试算 & 发布到模型 */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={previewLoading}
            icon={<Play className="w-3.5 h-3.5" />}
            onClick={() => void handleRunPreview()}
          >
            {t("admin.billing.dry_run_btn")}
          </Button>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={publishModelId}
              onChange={(e) => setPublishModelId(e.target.value)}
              className="h-8 px-2.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs"
            >
              <option value="">{t("admin.billing.publish_select_model")}</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} ({m.upstream_name})
                </option>
              ))}
            </select>
            <select
              value={publishCurrency}
              onChange={(e) => setPublishCurrency(e.target.value as "USD" | "CNY")}
              className="h-8 px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs font-mono"
            >
              <option value="USD">USD</option>
              <option value="CNY">CNY</option>
            </select>
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={publishingPricing}
              icon={<Send className="w-3.5 h-3.5" />}
              onClick={() => void handlePublishPricing()}
            >
              {t("admin.billing.publish_pricing_btn")}
            </Button>
          </div>
        </div>

        {previewError && (
          <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium">
            {previewError}
          </div>
        )}

        {/* Dry-Run 结果面板 */}
        {previewResult && (
          <div className="p-4 rounded-xl bg-[var(--bg-canvas)] border border-[var(--action-primary)]/35 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant={previewResult.valid ? "success" : "danger"} size="sm">
                  {previewResult.valid ? "AST VALID" : "INVALID"}
                </Badge>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  matched_tier: <strong className="text-[var(--text-primary)]">{previewResult.matched_tier || "-"}</strong>
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  hash: {previewResult.compiled_ast_hash.slice(0, 12)}
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-[var(--text-muted)]">referenced_vars:</span>
                {(previewResult.referenced_vars || []).map((v) => (
                  <Badge key={v} variant="secondary" size="sm" className="font-mono">
                    {v}
                  </Badge>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <span className="text-[10px] text-[var(--text-muted)] block">base_nano_usd</span>
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {previewResult.base_nano_usd.toLocaleString()}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <span className="text-[10px] text-[var(--text-muted)] block">final_nano_usd</span>
                <span className="font-mono font-semibold text-[var(--action-primary)]">
                  {previewResult.final_nano_usd.toLocaleString()}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <span className="text-[10px] text-[var(--text-muted)] block">final_usd</span>
                <span className="font-mono font-semibold text-[var(--status-success)]">
                  ${previewResult.final_usd.toFixed(6)}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <span className="text-[10px] text-[var(--text-muted)] block">cost_micros (CNY)</span>
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {previewResult.cost_micros.toLocaleString()} (¥
                  {(previewResult.cost_micros / 1_000_000).toFixed(6)})
                </span>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">
                normalized_vars
              </span>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                {Object.entries(previewResult.normalized_vars || {}).map(([k, val]) => (
                  <span
                    key={k}
                    className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
                  >
                    {k}: <strong>{val}</strong>
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 计费分组与用户钱包面板 */}
      <WalletsAndGroupsPanel
        mode="embedded"
        sectionOrder="groups-first"
        members={members}
        usdToCnyRate={budget?.usd_to_cny_rate}
        onOpenStandalonePage={() => navigateAdmin("quotas")}
        onSuccess={onSuccess}
      />

      {/* 双层货币解耦机制说明卡片 */}
      <div className="p-5 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl shadow-[0_1px_2px_rgba(24,32,26,0.03)] space-y-3">
        <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
          <Coins className="w-4 h-4 text-[var(--status-warning)]" />
          <span>{t("admin.users.dual_currency_title")}</span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
          {t("admin.users.dual_currency_desc")}
        </p>
      </div>

      {/* 在册模型生效计费目录 */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex items-center justify-between">
          <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--action-primary)]" />
            <span>{t("admin.users.pricing_catalog_title")}</span>
          </div>
          <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
            {pricings.length}
          </Badge>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[var(--bg-subtle)]/90 backdrop-blur-xs text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider sticky top-0 z-10">
              <tr>
                <th scope="col" className="p-3.5 font-semibold">{t("admin.users.pricing_col_model")}</th>
                <th scope="col" className="p-3.5 font-semibold">{t("admin.users.pricing_currency")}</th>
                <th scope="col" className="p-3.5 font-semibold">expr_source</th>
                <th scope="col" className="p-3.5 font-semibold">compiled_ast_hash</th>
                <th scope="col" className="p-3.5 font-semibold">v</th>
                <th scope="col" className="p-3.5 font-semibold">{t("admin.users.pricing_col_effective")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)] tabular-nums">
              {pricings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-[var(--text-muted)] font-sans">
                    {t("admin.billing.pricing_catalog_empty")}
                  </td>
                </tr>
              ) : (
                pricings.map((pr) => {
                  const m = modelMap.get(pr.model_id);
                  return (
                    <tr key={pr.id} className="hover:bg-[var(--bg-subtle)]/50 transition-colors">
                      <td className="p-3.5 font-semibold text-[var(--text-primary)]">
                        <div className="flex items-center gap-2.5">
                          <ModelBrandIcon
                            name={m?.upstream_name || m?.title || pr.model_id}
                            provider={m?.vendor}
                            size={16}
                          />
                          <div>
                            <div>{m?.title || pr.model_id}</div>
                            {m && (
                              <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)] font-mono font-normal">
                                <span>{m.upstream_name || pr.model_id}</span>
                                <CopyButton text={pr.model_id} size="icon" variant="ghost" className="h-5 w-5" />
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="p-3.5 font-mono">
                        <Badge variant="secondary" size="sm">
                          {pr.currency || "USD"}
                        </Badge>
                      </td>
                      <td className="p-3.5 font-mono text-[11px] text-[var(--text-primary)] max-w-md">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate" title={pr.expr_source}>
                            {pr.expr_source}
                          </span>
                          <CopyButton text={pr.expr_source || ""} size="icon" variant="ghost" className="h-5 w-5 shrink-0" />
                        </div>
                      </td>
                      <td className="p-3.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {pr.compiled_ast_hash ? pr.compiled_ast_hash.slice(0, 12) : "-"}
                      </td>
                      <td className="p-3.5 font-mono">v{pr.version}</td>
                      <td className="p-3.5 font-mono text-[var(--text-muted)] whitespace-nowrap">
                        {formatDate(pr.effective_at || pr.created_at)}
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
  );
}
