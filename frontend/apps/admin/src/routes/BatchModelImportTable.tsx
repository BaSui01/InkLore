/**
 * @inklore/admin-console - 渠道未注册上游模型显式批量导入确认表 (BatchModelImportTable)
 * 彻底取代隐式推断：管理员必须显式确认或批量应用每行模型的 model_type、三元 Token 约束、vision、
 * 嵌入维度/专有 metadata 与可选 billingexpr v1 计费表达式后，调用 POST /v1/llm/models/batch 原子入库。
 */

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckSquare, Layers, Sparkles, Square, X } from "lucide-react";
import { isApiError } from "@inklore/contracts";
import { safeErrorText } from "@inklore/transport";
import { Button, Input } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import {
  LlmModel,
  LlmProvider,
  ModelBatchItem,
  UpstreamModelItem,
  batchCreateLlmModels,
} from "../api/adminApi";
import {
  EMBEDDING_DIMENSION_PRESETS,
  IMAGE_API_MODES,
  ImageApiMode,
  MODEL_TYPE_OPTIONS,
  ModelType,
  RERANK_WIRE_FORMATS,
  RerankWireFormat,
  composeModelCapabilities,
  isProviderCompatibleWithModelType,
  requiresZeroOutputTokens,
  supportsVisionForModelType,
} from "../utils/modelCapabilities";
import { validateModelTokenTernary } from "../components/ModelTokenFields";

export interface BatchImportRow {
  selected: boolean;
  upstream_name: string;
  title: string;
  provider_id: string;
  vendor: string;
  model_type: ModelType;
  context_window: string;
  max_output_tokens: string;
  vision: boolean;
  embedding_dimensions: string;
  image_api_mode: ImageApiMode;
  rerank_wire_format: RerankWireFormat;
  currency: "USD" | "CNY";
  expr_source: string;
}

const EXPR_TEMPLATE_OPTIONS = [
  {
    id: "",
    label: "--",
    expr: "",
  },
  {
    id: "llm_openai",
    label: "LLM (OpenAI)",
    expr: 'v1:tier("default", p*2.5 + cr*0.25 + c*10)',
  },
  {
    id: "llm_claude",
    label: "LLM (Claude Tiered)",
    expr: 'v1:(len > 200000 ? tier("gt_200k", p*6 + cr*0.6 + cc*7.5 + cc1h*12 + c*22.5) : tier("base", p*3 + cr*0.3 + cc*3.75 + cc1h*6 + c*15))',
  },
  {
    id: "image_per_image",
    label: "Image (Per Image)",
    expr: 'v1:tier("per_image", fixed(0.04) * image_count)',
  },
  {
    id: "decision",
    label: "Decision (Zero Output)",
    expr: 'v1:tier("system_one", p*0.10 + img*0.10)',
  },
  {
    id: "embedding",
    label: "Embedding",
    expr: 'v1:tier("embedding", p*0.13)',
  },
  {
    id: "rerank",
    label: "Rerank",
    expr: 'v1:tier("rerank", p*0.05)',
  },
] as const;

interface BatchModelImportTableProps {
  open: boolean;
  items: UpstreamModelItem[];
  providers: LlmProvider[];
  defaultProviderId: string;
  onImported: (created: LlmModel[]) => void;
  onClose: () => void;
}

export function BatchModelImportTable({
  open,
  items,
  providers,
  defaultProviderId,
  onImported,
  onClose,
}: BatchModelImportTableProps) {
  const { t } = useTranslation();

  const providerMap = useMemo(() => {
    const map = new Map<string, LlmProvider>();
    providers.forEach((p) => map.set(p.id, p));
    return map;
  }, [providers]);

  const defaultProvider = providerMap.get(defaultProviderId) || providers[0];

  const [rows, setRows] = useState<BatchImportRow[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, string[]>>({});

  // 批量应用控件状态
  const [batchProviderId, setBatchProviderId] = useState(defaultProviderId);
  const [batchVendor, setBatchVendor] = useState(defaultProvider?.code || "");
  const [batchModelType, setBatchModelType] = useState<ModelType>("llm");
  const [batchContextWindow, setBatchContextWindow] = useState("128000");
  const [batchMaxOutput, setBatchMaxOutput] = useState("16384");
  const [batchVision, setBatchVision] = useState(false);
  const [batchEmbeddingDims, setBatchEmbeddingDims] = useState("1536");
  const [batchCurrency, setBatchCurrency] = useState<"USD" | "CNY">("USD");
  const [batchExprSource, setBatchExprSource] = useState("");

  useEffect(() => {
    if (!open) return;
    const prov = providerMap.get(defaultProviderId) || providers[0];
    setBatchProviderId(prov?.id || "");
    setBatchVendor(prov?.code || "");
    setGlobalError(null);
    setRowErrors({});
    setRows(
      items.map((item) => ({
        selected: true,
        upstream_name: item.id,
        title: item.name || item.id,
        provider_id: prov?.id || "",
        vendor: prov?.code || "",
        model_type: "llm",
        context_window: "",
        max_output_tokens: "",
        vision: false,
        embedding_dimensions: "1536",
        image_api_mode: "openai_images",
        rerank_wire_format: "cohere_v2",
        currency: "USD",
        expr_source: "",
      }))
    );
  }, [open, items, defaultProviderId, providers, providerMap]);

  if (!open || rows.length === 0) return null;

  const selectedIndices = rows
    .map((r, idx) => (r.selected ? idx : -1))
    .filter((idx) => idx >= 0);

  const updateRow = (idx: number, patch: Partial<BatchImportRow>) => {
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        if (patch.model_type) {
          if (requiresZeroOutputTokens(patch.model_type)) {
            next.max_output_tokens = "0";
          } else if (patch.model_type === "llm" && next.max_output_tokens === "0") {
            next.max_output_tokens = "";
          }
          if (!supportsVisionForModelType(patch.model_type)) {
            next.vision = false;
          }
        }
        return next;
      })
    );
    setRowErrors((prev) => {
      if (!prev[idx]) return prev;
      const copy = { ...prev };
      delete copy[idx];
      return copy;
    });
  };

  const handleBatchApply = () => {
    setRows((prev) =>
      prev.map((row) => {
        if (!row.selected) return row;
        const zeroLocked = requiresZeroOutputTokens(batchModelType);
        const visionAllowed = supportsVisionForModelType(batchModelType);
        return {
          ...row,
          provider_id: batchProviderId || row.provider_id,
          vendor: batchVendor.trim() || row.vendor,
          model_type: batchModelType,
          context_window: batchContextWindow.trim() || row.context_window,
          max_output_tokens: zeroLocked
            ? "0"
            : batchMaxOutput.trim() || row.max_output_tokens,
          vision: visionAllowed ? batchVision : false,
          embedding_dimensions:
            batchModelType === "embedding"
              ? batchEmbeddingDims.trim() || row.embedding_dimensions
              : row.embedding_dimensions,
          currency: batchCurrency,
          expr_source: batchExprSource.trim() || row.expr_source,
        };
      })
    );
    setRowErrors({});
    setGlobalError(null);
  };

  const handleBatchCreate = async () => {
    const targetRows = rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => row.selected);

    if (targetRows.length === 0) {
      setGlobalError(t("admin.channels.batch_select_at_least_one"));
      return;
    }

    const clientRowErrors: Record<number, string[]> = {};
    const payloadItems: ModelBatchItem[] = [];
    const payloadRowIndices: number[] = [];

    for (const { row, idx } of targetRows) {
      const errs: string[] = [];
      const prov = providerMap.get(row.provider_id);
      if (!prov) {
        errs.push(t("admin.models.err_provider_required"));
      } else if (!isProviderCompatibleWithModelType(prov.protocol, row.model_type)) {
        errs.push(
          t(
            "admin.models.err_provider_type_incompatible",
            prov.protocol,
            row.model_type
          )
        );
      }
      if (!row.vendor.trim()) {
        errs.push(t("admin.models.err_vendor_required"));
      }
      if (!row.title.trim()) {
        errs.push(t("admin.models.err_title_required"));
      }

      const tokenCheck = validateModelTokenTernary(
        row.model_type,
        row.context_window,
        row.max_output_tokens
      );
      if (tokenCheck.errorKey) {
        errs.push(t(tokenCheck.errorKey));
      }

      let embeddingDims: number | null = null;
      if (row.model_type === "embedding") {
        const dim = Number(row.embedding_dimensions.trim());
        if (!Number.isInteger(dim) || dim < 64 || dim > 8192) {
          errs.push(t("admin.models.err_embedding_dims_range"));
        } else {
          embeddingDims = dim;
        }
      }

      const expr = row.expr_source.trim();
      if (expr && !expr.startsWith("v1:")) {
        errs.push(t("admin.models.err_pricing_expr_v1"));
      }

      if (errs.length > 0) {
        clientRowErrors[idx] = errs;
        continue;
      }

      const metadata: Record<string, unknown> = {};
      if (row.model_type === "image") {
        metadata.image_api_mode = row.image_api_mode;
      } else if (row.model_type === "rerank") {
        metadata.rerank_wire_format = row.rerank_wire_format;
      }

      const item: ModelBatchItem = {
        provider_id: row.provider_id,
        vendor: row.vendor.trim(),
        upstream_name: row.upstream_name,
        title: row.title.trim(),
        model_type: row.model_type,
        capabilities: composeModelCapabilities({
          modelType: row.model_type,
          vision: supportsVisionForModelType(row.model_type) && row.vision,
        }),
        supported_thinking_efforts: ["off"],
        default_thinking_effort: "off",
        supported_service_tiers: ["standard"],
        default_service_tier: "standard",
        context_window: tokenCheck.contextWindow,
        max_output_tokens: tokenCheck.maxOutputTokens,
        embedding_dimensions: embeddingDims,
        metadata,
        enabled: true,
        ...(expr ? { currency: row.currency, expr_source: expr } : {}),
      };

      payloadItems.push(item);
      payloadRowIndices.push(idx);
    }

    if (Object.keys(clientRowErrors).length > 0) {
      setRowErrors(clientRowErrors);
      setGlobalError(t("admin.channels.batch_validation_failed"));
      return;
    }

    setSubmitting(true);
    setGlobalError(null);
    setRowErrors({});
    try {
      const res = await batchCreateLlmModels({ items: payloadItems });
      onImported(res.items || []);
    } catch (err: unknown) {
      const nextRowErrors: Record<number, string[]> = {};
      if (isApiError(err) && Array.isArray(err.details?.field_errors)) {
        for (const fe of err.details.field_errors) {
          const match = /^\/items\/(\d+)(?:\/(.+))?$/.exec(fe.field || "");
          if (match) {
            const payloadIdx = Number(match[1]);
            const rowIdx = payloadRowIndices[payloadIdx];
            if (rowIdx !== undefined) {
              const subfield = match[2] ? `${match[2]}: ` : "";
              nextRowErrors[rowIdx] = [
                ...(nextRowErrors[rowIdx] || []),
                `${subfield}${fe.reason}`,
              ];
            }
          }
        }
      }
      setRowErrors(nextRowErrors);
      setGlobalError(safeErrorText(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3 p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--status-warning)]/45">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-decorative)]">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[var(--status-warning)]" />
          <div>
            <span className="font-semibold text-xs text-[var(--text-primary)] block">
              {t("admin.channels.batch_import_title", String(rows.length))}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {t("admin.channels.batch_import_desc")}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={submitting}
            disabled={selectedIndices.length === 0}
            onClick={handleBatchCreate}
          >
            {t("admin.channels.batch_register_btn", String(selectedIndices.length))}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={submitting}>
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {globalError && (
        <div className="p-2.5 rounded-lg bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-[11px] font-medium flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{globalError}</span>
        </div>
      )}

      {/* 批量预设工具条 */}
      <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
            <Layers className="w-3.5 h-3.5 text-[var(--action-primary)]" />
            <span>{t("admin.channels.batch_apply_toolbar")}</span>
          </div>
          <div className="flex items-center gap-3 text-[11px]">
            <button
              type="button"
              onClick={() => setRows((prev) => prev.map((r) => ({ ...r, selected: true })))}
              className="flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--action-primary)] cursor-pointer"
            >
              <CheckSquare className="w-3 h-3" />
              <span>{t("admin.channels.select_all_upstream")}</span>
            </button>
            <button
              type="button"
              onClick={() => setRows((prev) => prev.map((r) => ({ ...r, selected: false })))}
              className="flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
            >
              <Square className="w-3 h-3" />
              <span>{t("admin.channels.clear_upstream_selection")}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 text-[11px]">
          <select
            value={batchProviderId}
            onChange={(e) => {
              setBatchProviderId(e.target.value);
              const p = providerMap.get(e.target.value);
              if (p) setBatchVendor(p.code);
            }}
            aria-label={t("admin.models.modal_provider")}
            className="h-8 px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px]"
          >
            <option value="">{t("admin.models.modal_provider_ph")}</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.protocol})
              </option>
            ))}
          </select>

          <Input
            value={batchVendor}
            onChange={(e) => setBatchVendor(e.target.value)}
            placeholder={t("admin.models.vendor_label")}
            className="h-8 text-[11px] font-mono"
          />

          <select
            value={batchModelType}
            onChange={(e) => {
              const mt = e.target.value as ModelType;
              setBatchModelType(mt);
              if (requiresZeroOutputTokens(mt)) setBatchMaxOutput("0");
              if (!supportsVisionForModelType(mt)) setBatchVision(false);
            }}
            aria-label={t("admin.models.col_type")}
            className="h-8 px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px]"
          >
            {MODEL_TYPE_OPTIONS.map((tp) => (
              <option key={tp.id} value={tp.id}>
                {tp.id}
              </option>
            ))}
          </select>

          <Input
            type="number"
            min={2}
            max={10000000}
            value={batchContextWindow}
            onChange={(e) => setBatchContextWindow(e.target.value)}
            placeholder="context_window"
            className="h-8 text-[11px] font-mono"
          />

          <Input
            type="number"
            min={0}
            max={1000000}
            disabled={requiresZeroOutputTokens(batchModelType)}
            value={requiresZeroOutputTokens(batchModelType) ? "0" : batchMaxOutput}
            onChange={(e) => setBatchMaxOutput(e.target.value)}
            placeholder="max_output_tokens"
            className="h-8 text-[11px] font-mono"
          />

          <label className="flex items-center gap-1.5 px-2 h-8 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] cursor-pointer">
            <input
              type="checkbox"
              disabled={!supportsVisionForModelType(batchModelType)}
              checked={supportsVisionForModelType(batchModelType) && batchVision}
              onChange={(e) => setBatchVision(e.target.checked)}
              className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
            />
            <span>vision</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {batchModelType === "embedding" && (
            <Input
              type="number"
              min={64}
              max={8192}
              value={batchEmbeddingDims}
              onChange={(e) => setBatchEmbeddingDims(e.target.value)}
              placeholder="embedding_dimensions"
              className="h-8 w-36 text-[11px] font-mono"
            />
          )}
          <select
            value={batchCurrency}
            onChange={(e) => setBatchCurrency(e.target.value as "USD" | "CNY")}
            className="h-8 px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px] font-mono"
          >
            <option value="USD">USD</option>
            <option value="CNY">CNY</option>
          </select>
          <select
            value=""
            onChange={(e) => {
              const found = EXPR_TEMPLATE_OPTIONS.find((x) => x.id === e.target.value);
              if (found) setBatchExprSource(found.expr);
            }}
            className="h-8 px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px]"
          >
            <option value="">{t("admin.channels.batch_expr_template_ph")}</option>
            {EXPR_TEMPLATE_OPTIONS.filter((x) => x.id).map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.label}
              </option>
            ))}
          </select>
          <Input
            value={batchExprSource}
            onChange={(e) => setBatchExprSource(e.target.value)}
            placeholder='v1:tier("default", p*2.5 + cr*0.25 + c*10)'
            className="h-8 flex-1 min-w-[220px] text-[11px] font-mono"
          />
          <Button type="button" size="sm" variant="outline" onClick={handleBatchApply}>
            {t("admin.channels.batch_apply_btn")}
          </Button>
        </div>
      </div>

      {/* 逐行显式配置表格 */}
      <div className="max-h-72 overflow-auto rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)]">
        <table className="w-full min-w-[980px] text-left text-[11px] border-collapse">
          <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)] border-b border-[var(--border-decorative)] font-mono text-[var(--text-secondary)]">
            <tr>
              <th className="p-2 w-8"></th>
              <th className="p-2">{t("admin.models.col_upstream")}</th>
              <th className="p-2">{t("admin.models.modal_provider")} / vendor</th>
              <th className="p-2">model_type</th>
              <th className="p-2">context / output / max_in</th>
              <th className="p-2">vision</th>
              <th className="p-2">{t("admin.channels.batch_type_extra")}</th>
              <th className="p-2">expr_source (v1)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {rows.map((row, idx) => {
              const errs = rowErrors[idx];
              const zeroLocked = requiresZeroOutputTokens(row.model_type);
              const visionAllowed = supportsVisionForModelType(row.model_type);
              const tokenCheck = validateModelTokenTernary(
                row.model_type,
                row.context_window,
                row.max_output_tokens
              );
              const hasErr = Boolean(errs && errs.length > 0);
              return (
                <tr
                  key={row.upstream_name}
                  className={
                    hasErr
                      ? "bg-[var(--status-danger)]/8 align-top"
                      : "hover:bg-[var(--bg-subtle)]/40 align-top"
                  }
                >
                  <td className="p-2">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) => updateRow(idx, { selected: e.target.checked })}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-1"
                    />
                  </td>
                  <td className="p-2 min-w-[160px]">
                    <div className="font-mono font-semibold text-[var(--text-primary)]">
                      {row.upstream_name}
                    </div>
                    <input
                      type="text"
                      value={row.title}
                      onChange={(e) => updateRow(idx, { title: e.target.value })}
                      className="mt-1 w-full h-7 px-2 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px]"
                      placeholder="title"
                    />
                    {hasErr && (
                      <div className="mt-1 text-[10px] font-medium text-[var(--status-danger)] space-y-0.5">
                        {errs.map((msg, mIdx) => (
                          <div key={mIdx}>{msg}</div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="p-2 min-w-[160px] space-y-1">
                    <select
                      value={row.provider_id}
                      onChange={(e) => {
                        const pid = e.target.value;
                        const p = providerMap.get(pid);
                        updateRow(idx, {
                          provider_id: pid,
                          ...(p && !row.vendor.trim() ? { vendor: p.code } : {}),
                        });
                      }}
                      className="w-full h-7 px-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px]"
                    >
                      <option value="">--</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title} ({p.protocol})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={row.vendor}
                      onChange={(e) => updateRow(idx, { vendor: e.target.value })}
                      placeholder="vendor"
                      className="w-full h-7 px-2 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px]"
                    />
                  </td>
                  <td className="p-2">
                    <select
                      value={row.model_type}
                      onChange={(e) =>
                        updateRow(idx, { model_type: e.target.value as ModelType })
                      }
                      className="h-7 px-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px]"
                    >
                      {MODEL_TYPE_OPTIONS.map((tp) => (
                        <option key={tp.id} value={tp.id}>
                          {tp.id}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-2 min-w-[190px]">
                    <div className="flex items-center gap-1 font-mono">
                      <input
                        type="number"
                        min={2}
                        max={10000000}
                        value={row.context_window}
                        onChange={(e) =>
                          updateRow(idx, { context_window: e.target.value })
                        }
                        placeholder="ctx"
                        className={`w-20 h-7 px-1.5 rounded bg-[var(--bg-canvas)] border text-[11px] ${
                          row.selected && tokenCheck.contextError
                            ? "border-[var(--status-danger)]"
                            : "border-[var(--border-decorative)]"
                        }`}
                      />
                      <input
                        type="number"
                        min={0}
                        max={1000000}
                        disabled={zeroLocked}
                        value={zeroLocked ? "0" : row.max_output_tokens}
                        onChange={(e) =>
                          updateRow(idx, { max_output_tokens: e.target.value })
                        }
                        placeholder="out"
                        className={`w-16 h-7 px-1.5 rounded bg-[var(--bg-canvas)] border text-[11px] ${
                          row.selected && tokenCheck.outputError
                            ? "border-[var(--status-danger)]"
                            : "border-[var(--border-decorative)]"
                        }`}
                      />
                      <span
                        className={`text-[10px] px-1.5 py-1 rounded ${
                          row.selected && tokenCheck.inputError
                            ? "bg-[var(--status-danger)]/15 text-[var(--status-danger)] font-semibold"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                        }`}
                        title="max_input_tokens"
                      >
                        {tokenCheck.maxInputTokens !== null
                          ? tokenCheck.maxInputTokens.toLocaleString()
                          : "-"}
                      </span>
                    </div>
                  </td>
                  <td className="p-2 text-center">
                    <input
                      type="checkbox"
                      disabled={!visionAllowed}
                      checked={visionAllowed && row.vision}
                      onChange={(e) => updateRow(idx, { vision: e.target.checked })}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5 mt-1.5"
                    />
                  </td>
                  <td className="p-2 min-w-[130px]">
                    {row.model_type === "embedding" && (
                      <div className="space-y-1">
                        <input
                          type="number"
                          min={64}
                          max={8192}
                          value={row.embedding_dimensions}
                          onChange={(e) =>
                            updateRow(idx, { embedding_dimensions: e.target.value })
                          }
                          className="w-24 h-7 px-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px]"
                        />
                        <div className="flex flex-wrap gap-1">
                          {EMBEDDING_DIMENSION_PRESETS.slice(2).map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() =>
                                updateRow(idx, { embedding_dimensions: String(d) })
                              }
                              className="px-1 py-0.2 rounded bg-[var(--bg-subtle)] text-[10px] font-mono cursor-pointer"
                            >
                              {d}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {row.model_type === "image" && (
                      <select
                        value={row.image_api_mode}
                        onChange={(e) =>
                          updateRow(idx, {
                            image_api_mode: e.target.value as ImageApiMode,
                          })
                        }
                        className="h-7 px-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px]"
                      >
                        {IMAGE_API_MODES.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    )}
                    {row.model_type === "rerank" && (
                      <select
                        value={row.rerank_wire_format}
                        onChange={(e) =>
                          updateRow(idx, {
                            rerank_wire_format: e.target.value as RerankWireFormat,
                          })
                        }
                        className="h-7 px-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px]"
                      >
                        {RERANK_WIRE_FORMATS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    )}
                    {(row.model_type === "llm" || row.model_type === "decision") && (
                      <span className="text-[10px] text-[var(--text-muted)]">-</span>
                    )}
                  </td>
                  <td className="p-2 min-w-[200px]">
                    <div className="flex items-center gap-1">
                      <select
                        value={row.currency}
                        onChange={(e) =>
                          updateRow(idx, {
                            currency: e.target.value as "USD" | "CNY",
                          })
                        }
                        className="h-7 px-1 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[10px]"
                      >
                        <option value="USD">USD</option>
                        <option value="CNY">CNY</option>
                      </select>
                      <input
                        type="text"
                        value={row.expr_source}
                        onChange={(e) =>
                          updateRow(idx, { expr_source: e.target.value })
                        }
                        placeholder="v1:... (optional)"
                        className="flex-1 h-7 px-2 rounded bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px]"
                      />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
