/**
 * @inklore/ui - 页面门控组件 (PageGate)
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.2
 * 
 * 判定优先级：
 * 未认证 -> authGate
 * 明确 403 -> forbidden
 * 对象 404 -> notFound
 * 无快照首次失败 -> error
 * 无快照请求中 -> loading
 * 成功快照准备就绪 -> ready / empty
 */

import React from "react";
import { SessionSnapshot, ApiError } from "@inklore/contracts";
import {
  useTranslation,
  LoadingSpinner,
  ShieldIcon,
  NovelIcon,
  ActionRefreshIcon,
} from "@inklore/i18n";
import { LogIn } from "lucide-react";
import { Button } from "./Button";
import { ErrorPresenter } from "./ErrorPresenter";

export type GateState =
  | "unauthenticated"
  | "forbidden"
  | "notFound"
  | "error"
  | "loading"
  | "empty"
  | "ready";

export interface QueryStateLike {
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  data?: unknown;
  isEmpty?: boolean;
}

export interface PageGateProps {
  session: SessionSnapshot;
  resourceQuery?: QueryStateLike;
  requiredCapability?: string;
  children: React.ReactNode;
  onRetry?: () => void;
  onLogin?: () => void;
  emptyFallback?: React.ReactNode;
}

const gateContainerClass =
  "flex flex-col items-center justify-center px-6 py-16 text-center bg-[var(--bg-canvas)] min-h-[320px] rounded-xl";
const headingClass =
  "text-lg font-semibold text-[var(--text-primary)] tracking-tight mb-2";
const descClass =
  "text-sm text-[var(--text-secondary)] max-w-md leading-relaxed mb-5";

export function PageGate({
  session,
  resourceQuery,
  requiredCapability: _requiredCapability,
  children,
  onRetry,
  onLogin,
  emptyFallback,
}: PageGateProps) {
  const { t } = useTranslation();

  // 1. 认证状态检查
  if (session.status !== "authenticated" || !session.principal) {
    return (
      <div className={`gate-container gate-unauthenticated ${gateContainerClass}`}>
        <div className="w-14 h-14 rounded-2xl border border-[var(--status-warning)]/30 bg-[var(--status-warning)]/12 text-[var(--status-warning)] flex items-center justify-center mb-4">
          <ShieldIcon size={28} />
        </div>
        <h2 className={headingClass}>{t("auth.unauthenticated")}</h2>
        <p className={descClass}>{t("auth.session_expired")}</p>
        {onLogin && (
          <Button
            type="button"
            variant="primary"
            size="md"
            icon={<LogIn className="w-4 h-4" />}
            onClick={onLogin}
          >
            {t("auth.login")}
          </Button>
        )}
      </div>
    );
  }

  // 2. 资源状态与权限检查
  if (resourceQuery) {
    const { isLoading, isError, error, isEmpty } = resourceQuery;

    // 错误判定
    if (isError && error) {
      const apiErr = error as ApiError;
      if (apiErr?.httpStatus === 403) {
        return (
          <div className={`gate-container gate-forbidden ${gateContainerClass}`}>
            <div className="w-14 h-14 rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/12 text-[var(--status-danger)] flex items-center justify-center mb-4">
              <ShieldIcon size={28} />
            </div>
            <h2 className={headingClass}>{t("auth.forbidden")}</h2>
            <p className={descClass}>{t("errors.auth.forbidden")}</p>
          </div>
        );
      }

      if (apiErr?.httpStatus === 404) {
        return (
          <div className={`gate-container gate-not-found ${gateContainerClass}`}>
            <div className="w-14 h-14 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-[var(--text-muted)] flex items-center justify-center mb-4">
              <NovelIcon size={28} />
            </div>
            <h2 className={headingClass}>{t("errors.content.not_found")}</h2>
            <p className={descClass}>{t("common.empty")}</p>
            {onRetry && (
              <Button
                type="button"
                variant="outline"
                size="md"
                icon={<ActionRefreshIcon size={15} />}
                onClick={onRetry}
              >
                {t("common.retry")}
              </Button>
            )}
          </div>
        );
      }

      return (
        <div className="p-4 sm:p-6">
          <ErrorPresenter error={error} onRetry={onRetry} onLogin={onLogin} />
        </div>
      );
    }

    // 加载中判定
    if (isLoading) {
      return (
        <div
          role="status"
          aria-live="polite"
          className={`gate-container gate-loading ${gateContainerClass}`}
        >
          <LoadingSpinner size={28} className="text-[var(--action-primary)]" />
          <p className="mt-4 text-sm text-[var(--text-secondary)]">
            {t("common.loading")}
          </p>
        </div>
      );
    }

    // 空数据判定
    if (isEmpty) {
      return (
        emptyFallback || (
          <div className={`gate-container gate-empty ${gateContainerClass}`}>
            <div className="w-14 h-14 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-[var(--text-muted)] flex items-center justify-center mb-4">
              <NovelIcon size={28} />
            </div>
            <h3 className={headingClass}>{t("common.empty")}</h3>
          </div>
        )
      );
    }
  }

  return <>{children}</>;
}
