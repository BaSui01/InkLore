import type { LlmAPI } from "@inklore/contracts";
import { ApiClient, getApiSDK } from "@inklore/transport";

export type CreatorWalletRange = "auto" | "24h" | "7d" | "30d" | "all";

export interface CreatorWalletTrendPoint {
  bucket: string;
  label: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cost_nano_usd: number;
  cost_micros: number;
}

export interface CreatorWalletModelStat {
  model_id: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cost_nano_usd: number;
  cost_micros: number;
}

export interface CreatorWalletAnalytics {
  range: string;
  granularity: "hour" | "day" | string;
  total_requests: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cached_tokens: number;
  total_cost_nano_usd: number;
  total_cost_micros: number;
  series: CreatorWalletTrendPoint[];
  by_model: CreatorWalletModelStat[];
}

export type CreatorWalletSummary = LlmAPI.components["schemas"]["CreatorWalletSummary"] & {
  receipts_total?: number;
  receipts_page?: number;
  receipts_page_size?: number;
  analytics?: CreatorWalletAnalytics;
};
export type CreatorWalletReceipt = LlmAPI.components["schemas"]["CreatorWalletReceipt"];

export interface CreatorWalletQueryOptions {
  signal?: AbortSignal;
  page?: number;
  pageSize?: number;
  range?: CreatorWalletRange;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return Boolean(value && typeof value === "object" && "aborted" in value && "addEventListener" in value);
}

/**
 * Fetches the authenticated creator's wallet balance, billing group, and paginated run receipts.
 */
export async function getCreatorWalletSummary(
  signalOrOpts?: AbortSignal | CreatorWalletQueryOptions
): Promise<CreatorWalletSummary> {
  const session = getApiSDK().getSession();
  if (!session) {
    throw new Error("Auth session unavailable");
  }
  const opts: CreatorWalletQueryOptions = isAbortSignal(signalOrOpts)
    ? { signal: signalOrOpts }
    : (signalOrOpts ?? {});
  const params = new URLSearchParams();
  if (typeof opts.page === "number" && opts.page >= 1) {
    params.set("page", String(Math.floor(opts.page)));
  }
  if (typeof opts.pageSize === "number" && opts.pageSize >= 1) {
    params.set("page_size", String(Math.floor(opts.pageSize)));
  }
  if (opts.range) {
    params.set("range", opts.range);
  }
  const query = params.toString();
  const client = new ApiClient({ session });
  const res = await client.request<undefined, CreatorWalletSummary>({
    operationId: "llm_get_creator_wallet",
    method: "GET",
    path: query ? `/v1/llm/creator/wallet?${query}` : "/v1/llm/creator/wallet",
    signal: opts.signal,
  });
  return res.data;
}

/**
 * Formats integer nano-USD (1 USD = 1e9 nano_usd) as a clean USD string without floating drift.
 */
export function formatUsdFromNano(nanoUsd: number): string {
  if (!Number.isFinite(nanoUsd)) return "$0.00";
  const usd = nanoUsd / 1_000_000_000;
  const abs = Math.abs(usd);
  if (abs === 0) return "$0.00";
  if (abs >= 1) return `$${usd.toFixed(2)}`;
  if (abs >= 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}

/**
 * Formats integer CNY micros (1 CNY = 1e6 micros) as a clean CNY string.
 */
export function formatCnyFromMicros(micros: number): string {
  if (!Number.isFinite(micros)) return "¥0.00";
  const cny = micros / 1_000_000;
  const abs = Math.abs(cny);
  if (abs === 0) return "¥0.00";
  if (abs >= 1) return `¥${cny.toFixed(2)}`;
  if (abs >= 0.01) return `¥${cny.toFixed(4)}`;
  return `¥${cny.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}
