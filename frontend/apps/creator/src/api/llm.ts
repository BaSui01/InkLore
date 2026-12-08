import type { LlmAPI } from "@inklore/contracts";
import { ApiClient, getApiSDK } from "@inklore/transport";

export type CreatorWalletSummary = LlmAPI.components["schemas"]["CreatorWalletSummary"];
export type CreatorWalletReceipt = LlmAPI.components["schemas"]["CreatorWalletReceipt"];

/**
 * Fetches the authenticated creator's wallet balance, billing group, and recent run receipts.
 */
export async function getCreatorWalletSummary(signal?: AbortSignal): Promise<CreatorWalletSummary> {
  const session = getApiSDK().getSession();
  if (!session) {
    throw new Error("Auth session unavailable");
  }
  const client = new ApiClient({ session });
  const res = await client.request<undefined, CreatorWalletSummary>({
    operationId: "llm_get_creator_wallet",
    method: "GET",
    path: "/v1/llm/creator/wallet",
    signal,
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
