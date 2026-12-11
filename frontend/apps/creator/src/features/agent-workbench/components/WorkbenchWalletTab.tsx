import React from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useI18n } from "@inklore/i18n";
import { ErrorPresenter, ModelBrandIcon } from "@inklore/ui";
import {
  formatCnyFromMicros,
  formatUsdFromNano,
  type CreatorWalletRange,
  type CreatorWalletSummary,
} from "../../../api/llm";
import type { ModelCapabilitySpec } from "../types";
import { BillingAnalyticsCharts } from "./BillingAnalyticsCharts";
import {
  formatBillingGroupMeta,
  formatBillingGroupName,
  formatBillingTier,
  formatReceiptTime,
  formatWalletStatus,
} from "./workbenchSettingsHelpers";

export interface WorkbenchWalletTabProps {
  zh: boolean;
  effectiveWallet: CreatorWalletSummary | null;
  effectiveWalletLoading: boolean;
  effectiveWalletError: unknown;
  pagedLoading: boolean;
  analyticsRange: CreatorWalletRange;
  setAnalyticsRange: (nextRange: CreatorWalletRange) => void;
  receiptsPage: number;
  setReceiptsPage: React.Dispatch<React.SetStateAction<number>>;
  receiptsPageSize: number;
  setReceiptsPageSize: (size: number) => void;
  pageSizeDropdownOpen: boolean;
  setPageSizeDropdownOpen: React.Dispatch<React.SetStateAction<boolean>>;
  pageSizeDropdownRef: React.RefObject<HTMLDivElement | null>;
  resolveModelLabel: (modelId: string) => string;
  resolveModelSpec: (modelId: string) => ModelCapabilitySpec | null;
  onRefreshBilling: () => void;
}

export function WorkbenchWalletTab({
  zh,
  effectiveWallet,
  effectiveWalletLoading,
  effectiveWalletError,
  pagedLoading,
  analyticsRange,
  setAnalyticsRange,
  receiptsPage,
  setReceiptsPage,
  receiptsPageSize,
  setReceiptsPageSize,
  pageSizeDropdownOpen,
  setPageSizeDropdownOpen,
  pageSizeDropdownRef,
  resolveModelLabel,
  resolveModelSpec,
  onRefreshBilling,
}: WorkbenchWalletTabProps) {
  const { t } = useI18n();

  return (
    <div className="flex flex-col gap-3.5">
      {effectiveWalletLoading && !effectiveWallet ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 text-xs text-[var(--text-muted)]">
          {t("agentWorkbench.walletLoading")}
        </div>
      ) : effectiveWalletError != null && !effectiveWallet ? (
        <ErrorPresenter
          error={effectiveWalletError}
          variant="inline"
          onRetry={onRefreshBilling}
        />
      ) : effectiveWallet ? (
        <>
          {effectiveWalletError != null ? (
            <ErrorPresenter
              error={effectiveWalletError}
              variant="inline"
              onRetry={onRefreshBilling}
            />
          ) : null}

          {/* 4 KPI Cards */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {t("agentWorkbench.walletBalance")}
              </div>
              <div className="mt-1 font-mono text-base font-bold tabular-nums text-[var(--text-primary)]">
                {formatUsdFromNano(effectiveWallet.wallet.balance_nano_usd)}
              </div>
              <div
                className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  effectiveWallet.wallet.status === "frozen"
                    ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                    : "bg-[var(--status-success-bg)] text-[var(--status-success)]"
                }`}
              >
                {formatWalletStatus(effectiveWallet.wallet.status, zh)}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {t("agentWorkbench.billingGroup")}
              </div>
              <div className="mt-1 truncate text-xs font-bold text-[var(--text-primary)]">
                {formatBillingGroupName(
                  effectiveWallet.group_name,
                  effectiveWallet.wallet.group_code,
                  zh
                )}
              </div>
              <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                {formatBillingGroupMeta(
                  effectiveWallet.wallet.group_code,
                  effectiveWallet.group_name,
                  effectiveWallet.group_ratio,
                  zh
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {t("agentWorkbench.totalRecharged")}
              </div>
              <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                {formatUsdFromNano(effectiveWallet.wallet.total_recharged_nano_usd)}
              </div>
              <div className="mt-1 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                {t("agentWorkbench.preConsumeMultiplier")}:{" "}
                {effectiveWallet.pre_consume_multiplier}x
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {t("agentWorkbench.totalConsumed")}
              </div>
              <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                {formatUsdFromNano(effectiveWallet.wallet.total_consumed_nano_usd)}
              </div>
              <div className="mt-1 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                {t("agentWorkbench.exchangeRate")}: {effectiveWallet.usd_to_cny_rate}
              </div>
            </div>
          </div>

          {/* Interactive Consumption Analytics Charts */}
          <BillingAnalyticsCharts
            analytics={effectiveWallet.analytics}
            range={analyticsRange}
            onChangeRange={(nextRange) => {
              setAnalyticsRange(nextRange);
            }}
            loading={pagedLoading}
            zh={zh}
            resolveModelLabel={resolveModelLabel}
            resolveModelSpec={resolveModelSpec}
          />

          {/* Paginated Usage Receipts Table */}
          {(() => {
            const rows = effectiveWallet.recent_receipts ?? [];
            const totalReceipts =
              typeof effectiveWallet.receipts_total === "number" &&
              effectiveWallet.receipts_total >= rows.length
                ? effectiveWallet.receipts_total
                : rows.length;
            const currentPage = Math.max(
              1,
              effectiveWallet.receipts_page ?? receiptsPage
            );
            const currentPageSize = Math.max(
              1,
              effectiveWallet.receipts_page_size ?? receiptsPageSize
            );
            const totalPages = Math.max(1, Math.ceil(totalReceipts / currentPageSize));
            const startIdx =
              totalReceipts === 0 ? 0 : (currentPage - 1) * currentPageSize + 1;
            const endIdx =
              totalReceipts === 0
                ? 0
                : Math.min(totalReceipts, startIdx + rows.length - 1);

            return (
              <div className="flex flex-col overflow-visible rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2.5 rounded-t-xl">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      {zh ? "运行计费明细" : "Usage Billing Receipts"}
                    </span>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--text-secondary)]">
                      {zh ? `共 ${totalReceipts} 条` : `${totalReceipts} total`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {pagedLoading ? (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {zh ? "加载中..." : "Loading..."}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      disabled={effectiveWalletLoading}
                      onClick={onRefreshBilling}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw
                        size={11}
                        className={effectiveWalletLoading ? "animate-spin" : ""}
                        aria-hidden="true"
                      />
                      <span>{t("common.refresh")}</span>
                    </button>
                  </div>
                </div>

                {rows.length === 0 ? (
                  <div className="flex items-center justify-center p-6 text-center text-xs text-[var(--text-muted)]">
                    {t("agentWorkbench.noReceipts")}
                  </div>
                ) : (
                  <div className="max-h-[380px] overflow-y-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 z-10 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/95 backdrop-blur-xs text-[10.5px] font-semibold text-[var(--text-muted)]">
                        <tr>
                          <th scope="col" className="px-3.5 py-2 font-semibold">
                            {zh ? "模型与档位" : "Model & Tier"}
                          </th>
                          <th scope="col" className="px-3 py-2 font-semibold">
                            {zh ? "Token 用量" : "Tokens"}
                          </th>
                          <th scope="col" className="px-3 py-2 font-semibold">
                            {zh ? "记录时间" : "Recorded At"}
                          </th>
                          <th scope="col" className="px-3.5 py-2 text-right font-semibold">
                            {zh ? "费用" : "Cost"}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]/65">
                        {rows.map((receipt) => {
                          const modelSpec = resolveModelSpec(receipt.model_id);
                          const modelLabel = resolveModelLabel(receipt.model_id);
                          const tierLabel = receipt.matched_tier
                            ? formatBillingTier(receipt.matched_tier, zh)
                            : "";
                          const cachePct =
                            receipt.input_tokens > 0 && receipt.cached_input_tokens > 0
                              ? Math.round(
                                  (receipt.cached_input_tokens / receipt.input_tokens) *
                                    100
                                )
                              : 0;
                          return (
                            <tr
                              key={receipt.usage_id}
                              className="transition-colors hover:bg-[var(--bg-subtle)]/45"
                            >
                              <td className="px-3.5 py-2.5">
                                <div className="flex items-center gap-2 min-w-0">
                                  <ModelBrandIcon
                                    name={
                                      modelSpec?.upstreamName ||
                                      modelSpec?.label ||
                                      modelLabel
                                    }
                                    provider={modelSpec?.provider}
                                    size={15}
                                    className="shrink-0"
                                  />
                                  <span className="truncate font-semibold text-[var(--text-primary)]">
                                    {modelLabel}
                                  </span>
                                  {tierLabel ? (
                                    <span className="shrink-0 rounded bg-[var(--accent-gold-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-gold-text)]">
                                      {tierLabel}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>
                                    ↑{receipt.input_tokens.toLocaleString()} · ↓
                                    {receipt.output_tokens.toLocaleString()}
                                  </span>
                                  {receipt.cached_input_tokens > 0 ? (
                                    <span className="rounded bg-[var(--action-primary)]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--action-primary)]">
                                      {zh ? "缓存" : "Cache"} {cachePct}%
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                                {formatReceiptTime(receipt.created_at)}
                              </td>
                              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                                <div className="text-[11.5px] font-bold text-[var(--text-primary)]">
                                  {formatUsdFromNano(receipt.cost_nano_usd)}
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)]">
                                  {formatCnyFromMicros(receipt.cost_micros)}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Pagination Footer with Upward Page Size Dropdown */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono tabular-nums">
                      {totalReceipts > 0
                        ? zh
                          ? `显示第 ${startIdx}–${endIdx} 条，共 ${totalReceipts} 条`
                          : `Showing ${startIdx}–${endIdx} of ${totalReceipts}`
                        : zh
                          ? "暂无记录"
                          : "No records"}
                    </span>

                    {/* Page-size Custom Dropdown */}
                    <div ref={pageSizeDropdownRef} className="relative">
                      <button
                        type="button"
                        aria-haspopup="listbox"
                        aria-expanded={pageSizeDropdownOpen}
                        aria-label={zh ? "每页展示条数" : "Rows per page"}
                        onClick={() => setPageSizeDropdownOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        <span>
                          {zh ? `每页 ${receiptsPageSize} 条` : `${receiptsPageSize} / page`}
                        </span>
                        <ChevronDown
                          size={12}
                          className={`text-[var(--text-muted)] transition-transform duration-150 ${
                            pageSizeDropdownOpen ? "rotate-180" : ""
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      {pageSizeDropdownOpen ? (
                        <div
                          role="listbox"
                          aria-label={zh ? "选择每页条数" : "Select page size"}
                          className="absolute bottom-[calc(100%+4px)] left-0 z-40 min-w-[118px] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-1 shadow-xl"
                        >
                          {[10, 20, 50, 100].map((size) => {
                            const selected = receiptsPageSize === size;
                            return (
                              <button
                                key={size}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onClick={() => {
                                  setReceiptsPageSize(size);
                                  setReceiptsPage(1);
                                  setPageSizeDropdownOpen(false);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                                  selected
                                    ? "bg-[var(--action-primary)]/12 font-semibold text-[var(--action-primary)]"
                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/65 hover:text-[var(--text-primary)]"
                                }`}
                              >
                                <span>{zh ? `${size} 条 / 页` : `${size} rows`}</span>
                                {selected ? <Check size={12} aria-hidden="true" /> : null}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={currentPage <= 1 || pagedLoading}
                      onClick={() => setReceiptsPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                    >
                      <ChevronLeft size={12} aria-hidden="true" />
                      <span>{zh ? "上一页" : "Prev"}</span>
                    </button>
                    <span className="min-w-[68px] text-center font-mono tabular-nums text-[var(--text-primary)]">
                      {currentPage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={currentPage >= totalPages || pagedLoading}
                      onClick={() =>
                        setReceiptsPage((p) => Math.min(totalPages, p + 1))
                      }
                      className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                    >
                      <span>{zh ? "下一页" : "Next"}</span>
                      <ChevronRight size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
        </>
      ) : (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-4 text-xs text-[var(--text-muted)]">
          {t("agentWorkbench.walletLoadFailed")}
        </div>
      )}
    </div>
  );
}
