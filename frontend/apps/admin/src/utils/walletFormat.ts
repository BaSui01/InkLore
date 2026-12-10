/**
 * @inklore/admin-console - 用户钱包与纳美元额度格式化及校验工具
 * 严格遵循定点整数纳美元 (1 USD = 1,000,000,000 nano_usd) 规范
 */

export const NANO_USD_PER_USD = 1_000_000_000;
export const BILLING_GROUP_CODE_REGEX = /^[a-z][a-z0-9_]*$/;
export const MAX_WALLET_NOTE_LEN = 500;
export const LOW_BALANCE_THRESHOLD_NANO_USD = 1 * NANO_USD_PER_USD;

export function formatNanoUsd(
  nanoUsd: number,
  opts?: { signed?: boolean }
): string {
  const safeNano = Number.isFinite(nanoUsd) ? nanoUsd : 0;
  const absUsd = Math.abs(safeNano) / NANO_USD_PER_USD;
  const trimmed = absUsd.toFixed(6).replace(/0+$/, "");
  let formattedAbs: string;
  if (trimmed.endsWith(".")) {
    formattedAbs = `${trimmed}00`;
  } else {
    const dotIndex = trimmed.indexOf(".");
    const decimals = dotIndex >= 0 ? trimmed.length - dotIndex - 1 : 0;
    formattedAbs = decimals === 1 ? `${trimmed}0` : trimmed;
  }

  if (safeNano < 0) {
    return `-$${formattedAbs}`;
  }
  if (opts?.signed && safeNano > 0) {
    return `+$${formattedAbs}`;
  }
  return `$${formattedAbs}`;
}

export function formatNanoUsdCnyApprox(
  nanoUsd: number,
  usdToCnyRate?: number
): string | null {
  if (!usdToCnyRate || !Number.isFinite(usdToCnyRate) || usdToCnyRate <= 0) {
    return null;
  }
  const safeNano = Number.isFinite(nanoUsd) ? nanoUsd : 0;
  const cny = (safeNano / NANO_USD_PER_USD) * usdToCnyRate;
  const sign = cny < 0 ? "-" : "";
  return `≈ ${sign}¥${Math.abs(cny).toFixed(2)}`;
}

export function usdInputToNanoUsd(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  const nano = Math.round(num * NANO_USD_PER_USD);
  if (!Number.isSafeInteger(nano)) return null;
  return nano;
}

export function formatWalletDateTime(isoStr: string): string {
  if (!isoStr) return "-";
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    return (
      d.toLocaleDateString() +
      " " +
      d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    );
  } catch {
    return isoStr;
  }
}
