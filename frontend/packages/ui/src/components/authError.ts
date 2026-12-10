/**
 * @inklore/ui - 统一前后端错误解析与右上角可关闭通知工具
 * 复用后端 ErrorEnvelope (code + message_key + details.field_errors / retry_after_seconds)，
 * 杜绝暴露技术堆栈，支持字段级错误精准识别与全局复用。
 */

import { useCallback } from "react";
import { ApiError, isApiError, isNetworkError } from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";
import { useToast, type ToastContextValue } from "./Toast";

export interface ResolvedApiError {
  code: string;
  title: string;
  description?: string;
  message: string;
  field?: string;
  reason?: string;
  variant: "error" | "warning";
  retryAfterSeconds?: number;
  httpStatus?: number;
}

export type TranslateFn = (key: string, ...args: any[]) => string;

function normalizeFieldName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().replace(/^\/+/, "");
  return trimmed || undefined;
}

function extractPrimaryFieldError(err: any): { field?: string; reason?: string; allFields: string[] } {
  const list = Array.isArray(err?.details?.field_errors) ? err.details.field_errors : [];
  const normalizedList: Array<{ field: string; reason?: string }> = [];

  for (const item of list) {
    const field = normalizeFieldName(item?.field);
    if (field) {
      normalizedList.push({
        field,
        reason: typeof item?.reason === "string" ? item.reason : undefined,
      });
    }
  }

  const singleField = normalizeFieldName(err?.details?.field);
  if (normalizedList.length === 0 && singleField) {
    normalizedList.push({
      field: singleField,
      reason: typeof err?.details?.reason === "string" ? err.details.reason : undefined,
    });
  }

  return {
    field: normalizedList[0]?.field,
    reason: normalizedList[0]?.reason,
    allFields: normalizedList.map((item) => item.field),
  };
}

function mapValidationFieldMessage(field: string, t: TranslateFn): string | undefined {
  switch (field) {
    case "captcha_code":
    case "captcha_id":
      return t("auth.captcha_mismatch");
    case "password":
    case "new_password":
      return t("auth.password_required");
    case "email":
      return t("auth.email_required");
    case "username":
      return t("auth.login_identifier_required");
    case "pen_name":
      return t("auth.pen_name_required");
    case "code":
    case "challenge_id":
      return t("auth.verify_code_required");
    default:
      return undefined;
  }
}

export function resolveApiError(err: any, t: TranslateFn): ResolvedApiError {
  if (!err) {
    const fallback = t("errors.auth.generic_failed");
    return { code: "unknown", title: fallback, message: fallback, variant: "error" };
  }

  // 1. 网络连接失败或超时异常
  if (
    isNetworkError(err) ||
    (err instanceof TypeError &&
      (err.message?.includes("fetch") ||
        err.message?.includes("Failed to fetch") ||
        err.message?.includes("NetworkError"))) ||
    err?.name === "AbortError" ||
    err?.name === "TimeoutError"
  ) {
    const msg = t("errors.auth.network_error");
    return { code: "network_error", title: msg, message: msg, variant: "error" };
  }

  const httpStatus = isApiError(err)
    ? err.httpStatus
    : typeof err?.httpStatus === "number"
    ? err.httpStatus
    : undefined;

  // 2. 提取机器错误码
  const code: string =
    err?.code ||
    (err instanceof ApiError ? err.code : "") ||
    (typeof err?.message === "string" && err.message.startsWith("auth.") ? err.message : "") ||
    "";

  const { field, reason, allFields } = extractPrimaryFieldError(err);

  // 3. 校验类错误优先按具体字段区分
  if (
    code === "platform.validation_failed" ||
    code.endsWith(".validation_failed")
  ) {
    if (field) {
      const specific = mapValidationFieldMessage(field, t);
      if (specific) {
        return {
          code,
          title: specific,
          message: specific,
          field,
          reason,
          variant: "error",
          httpStatus,
        };
      }
    }

    const base = t(`errors.${code}`);
    const title = base && base !== `errors.${code}` ? base : t("errors.platform.validation_failed");
    const description =
      allFields.length > 0 ? allFields.join(", ") : undefined;
    return {
      code: code || "platform.validation_failed",
      title,
      description,
      message: title,
      field,
      reason,
      variant: "error",
      httpStatus,
    };
  }

  // 4. 限流（附带冷却倒计时）
  if (code === "auth.rate_limited" || httpStatus === 429) {
    const retrySec =
      err?.retryAfter ??
      err?.details?.retry_after_seconds ??
      err?.details?.retryAfter;
    const msg =
      typeof retrySec === "number" && retrySec > 0
        ? t("errors.auth.rate_limited_retry", retrySec)
        : t("errors.auth.rate_limited");
    return {
      code: code || "auth.rate_limited",
      title: msg,
      message: msg,
      variant: "warning",
      retryAfterSeconds: typeof retrySec === "number" ? retrySec : undefined,
      httpStatus,
    };
  }

  // 5. 标准 i18n 机器码映射
  if (code) {
    const i18nKey = `errors.${code}`;
    const translated = t(i18nKey);
    if (translated && translated !== i18nKey) {
      return {
        code,
        title: translated,
        message: translated,
        field,
        reason,
        variant: httpStatus === 409 ? "warning" : "error",
        httpStatus,
      };
    }
  }

  // 6. 兜底安全文案（杜绝暴露堆栈、URL 或内部标记）
  if (
    err?.message &&
    typeof err.message === "string" &&
    !err.message.includes("[") &&
    !err.message.includes("status:") &&
    !err.message.includes("errors.")
  ) {
    return {
      code: code || "unknown",
      title: err.message,
      message: err.message,
      field,
      reason,
      variant: "error",
      httpStatus,
    };
  }

  const generic = t("errors.auth.generic_failed");
  return {
    code: code || "unknown",
    title: generic,
    message: generic,
    field,
    reason,
    variant: "error",
    httpStatus,
  };
}

export function formatAuthError(err: any, t: TranslateFn): string {
  return resolveApiError(err, t).message;
}

export interface NotifyApiErrorOptions {
  fallbackTitle?: string;
  durationMs?: number;
}

export function isSessionEpochOrAbortError(err: any): boolean {
  const code = err?.code || (typeof err?.message === "string" ? err.message : "");
  return (
    code === "auth.session_epoch_mismatch" ||
    code === "auth.session_epoch_changed" ||
    err?.name === "AbortError"
  );
}

export function notifyApiError(
  toast: Pick<ToastContextValue, "error" | "warning">,
  err: any,
  t: TranslateFn,
  options?: NotifyApiErrorOptions
): ResolvedApiError {
  const resolved = resolveApiError(err, t);
  if (isSessionEpochOrAbortError(err) || resolved.code === "auth.session_epoch_mismatch" || resolved.code === "auth.session_epoch_changed") {
    return resolved;
  }
  const title = resolved.title || options?.fallbackTitle || t("errors.auth.generic_failed");
  const toastPayload = {
    title,
    description: resolved.description,
    durationMs: options?.durationMs ?? 4800,
  };
  if (resolved.variant === "warning") {
    toast.warning(toastPayload);
  } else {
    toast.error(toastPayload);
  }
  return resolved;
}

export function useApiErrorNotifier() {
  const toast = useToast();
  const { t } = useTranslation();

  return useCallback(
    (err: any, options?: NotifyApiErrorOptions): ResolvedApiError =>
      notifyApiError(toast, err, t, options),
    [toast, t]
  );
}
