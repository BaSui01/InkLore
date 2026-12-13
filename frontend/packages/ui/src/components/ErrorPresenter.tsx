/**
 * @inklore/ui - 统一错误展示器 (ErrorPresenter)
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.3
 * 
 * 核心契约与红线：
 * 1. 结构化错误解析：支持 400/401/403/404/409/413/422/429/500 安全转译。
 * 2. 字段级错误明确聚焦与标记，Toast 辅助绝不替代字段错误。
 * 3. 409 版本冲突提供 Resolve Conflict 回调，401 提供重新登录动作。
 * 4. 安全诊断脱敏：严禁对外展示 SQL、密钥、密码、全文正文或原始 Stack。
 * 5. 纯净排版：仅使用 Lucide 矢量图标，杜绝 Emoji。
 */

import React, { useState } from "react";
import {
  ApiError,
  isApiError,
  NetworkError,
  isNetworkError,
  ConflictDetail,
} from "@inklore/contracts";
import {
  useTranslation,
  StatusDangerIcon,
  StatusWarningIcon,
  ActionRefreshIcon,
} from "@inklore/i18n";
import { cn } from "../utils/cn";
import { Button, CopyButton } from "./Button";

export interface ErrorPresenterContext {
  operationLabel?: string;
  resourceLabel?: string;
  hasDraft?: boolean;
}

export interface ErrorPresenterProps {
  error: ApiError | NetworkError | Error | null | unknown;
  context?: ErrorPresenterContext;
  variant?: "inline" | "banner" | "dialog";
  onRetry?: () => void;
  onResolveConflict?: (conflicts: ConflictDetail[]) => void;
  onLogin?: () => void;
}

export function ErrorPresenter({
  error,
  context,
  variant = "banner",
  onRetry,
  onResolveConflict,
  onLogin,
}: ErrorPresenterProps) {
  const { t } = useTranslation();
  const [showDiagnostic, setShowDiagnostic] = useState(false);

  if (!error) return null;

  const apiErr = isApiError(error) ? error : null;
  const netErr = isNetworkError(error) ? error : null;
  const httpStatus = apiErr ? apiErr.httpStatus : netErr ? 0 : 500;
  const code = apiErr ? apiErr.code : netErr ? "network_error" : "unknown_error";

  // 解析标题与局部解释
  let title = t(`errors.${code}`);
  if (title === `errors.${code}`) {
    title = t("common.failed");
  }

  // 原始 Error.message 可能包含 URL、正文或请求参数，只展示机器码对应的本地化文案。
  const translatedDescription = apiErr?.message_key ? t(apiErr.message_key) : title;
  const description = apiErr && translatedDescription !== apiErr.message_key
    ? translatedDescription
    : netErr ? t("common.offline") : t("errors.platform.internal_error");

  // 409 版本冲突
  const isConflict = httpStatus === 409;
  const conflicts = apiErr?.details?.conflicts || [];

  // 422 字段错误
  const fieldErrors = apiErr?.details?.field_errors || [];

  // 安全诊断数据复制（不含密钥、正文、密码或堆栈）
  const getSafeDiagnosticText = () => {
    const diagnostic = {
      code,
      http_status: httpStatus,
      request_id: apiErr?.request_id || "N/A",
      trace_id: apiErr?.trace_id || "N/A",
      operation_id: apiErr?.details?.operation_id || "N/A",
      timestamp_utc: new Date().toISOString(),
      operation_label: context?.operationLabel || "N/A",
    };
    return JSON.stringify(diagnostic, null, 2);
  };

  const variantClasses = {
    inline: "my-2 p-3 sm:p-3.5 rounded-lg",
    banner: "my-3 p-4 rounded-xl",
    dialog: "p-4 rounded-xl",
  };

  return (
    <div
      role="alert"
      aria-live="assertive"
      className={cn(
        "error-presenter border bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs",
        `error-presenter-${variant}`,
        variantClasses[variant],
        isConflict
          ? "is-conflict border-[var(--status-warning)]/65"
          : "border-[var(--status-danger)]/65"
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "mt-0.5 shrink-0",
            isConflict ? "text-[var(--status-warning)]" : "text-[var(--status-danger)]"
          )}
        >
          {isConflict ? <StatusWarningIcon size={20} /> : <StatusDangerIcon size={20} />}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="font-semibold text-sm sm:text-[15px] leading-snug text-[var(--text-primary)]">
              {context?.operationLabel ? `${context.operationLabel}: ${title}` : title}
            </span>
            {httpStatus > 0 && (
              <span className="tabular-nums font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                {httpStatus}
              </span>
            )}
          </div>

          <div className="text-sm text-[var(--text-secondary)] leading-relaxed">
            {description}
          </div>

          {/* 422 字段级错误摘要 */}
          {fieldErrors.length > 0 && (
            <div className="mt-2.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-[13px]">
              <div className="font-medium text-[var(--text-primary)] mb-1">
                {t("common.details")}:
              </div>
              <ul className="m-0 pl-5 list-disc space-y-0.5 text-[var(--text-secondary)]">
                {fieldErrors.map((f, idx) => (
                  <li key={idx}>
                    <strong className="text-[var(--text-primary)]">{f.field}</strong>: {f.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 409 冲突指引 */}
          {isConflict && (
            <div className="mt-2 text-xs sm:text-[13px] text-[var(--status-warning)] leading-relaxed">
              {t("errors.content.version_conflict")}
            </div>
          )}

          {/* 动作区 */}
          <div className="flex flex-wrap items-center gap-2 mt-3">
            {isConflict && onResolveConflict && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => onResolveConflict(conflicts)}
              >
                {t("diff.title")}
              </Button>
            )}

            {httpStatus === 401 && onLogin && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={onLogin}
              >
                {t("auth.login")}
              </Button>
            )}

            {onRetry && httpStatus !== 401 && httpStatus !== 403 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                icon={<ActionRefreshIcon size={14} />}
                onClick={onRetry}
              >
                {t("common.retry")}
              </Button>
            )}

            <button
              type="button"
              onClick={() => setShowDiagnostic((prev) => !prev)}
              className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer px-1.5 py-1 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {showDiagnostic ? t("common.close") : t("common.details")}
            </button>
          </div>

          {/* 安全脱敏诊断区 */}
          {showDiagnostic && (
            <div className="mt-3 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-subtle)] p-3 text-xs font-mono">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-semibold text-[var(--text-primary)]">Diagnostic Packet</span>
                <CopyButton
                  text={getSafeDiagnosticText()}
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-[var(--action-primary)]"
                />
              </div>
              <pre className="m-0 whitespace-pre-wrap break-all tabular-nums text-[var(--text-secondary)] leading-relaxed">
                {getSafeDiagnosticText()}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
