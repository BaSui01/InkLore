/**
 * @inklore/admin-console - 渠道连通探测结构化诊断卡片
 * 在通道编辑器内嵌反馈与 /channels 快速探测详情弹窗中复用
 */

import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Lightbulb,
  RefreshCw,
  X,
} from "lucide-react";
import { Button, CopyButton, ModelBrandIcon, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { ChannelTestResult } from "../api/adminApi";

export interface ChannelProbeResultCardProps {
  result: ChannelTestResult;
  channelTitle?: string;
  compact?: boolean;
  onClose?: () => void;
  onRetry?: () => void;
  retrying?: boolean;
  onConfigureKeys?: () => void;
}

function getKeySourceLabel(source: string | undefined, t: (k: string, ...a: string[]) => string): string {
  switch (source) {
    case "stored_key":
      return t("admin.channels.probe_key_stored");
    case "input_key":
      return t("admin.channels.probe_key_input");
    case "env_secret":
      return t("admin.channels.probe_key_env");
    case "none":
      return t("admin.channels.probe_key_none");
    default:
      return source || "-";
  }
}

export function ChannelProbeResultCard({
  result,
  channelTitle,
  compact = false,
  onClose,
  onRetry,
  retrying = false,
  onConfigureKeys,
}: ChannelProbeResultCardProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const statusTone = result.ok
    ? "border-[var(--status-success)]/35 bg-[var(--status-success)]/[0.07]"
    : "border-[var(--status-danger)]/35 bg-[var(--status-danger)]/[0.07]";

  const httpBadge =
    result.status_code > 0
      ? `HTTP ${result.status_code}`
      : t("admin.channels.probe_not_sent");

  const hasUsage =
    result.usage &&
    ((result.usage.input_tokens ?? 0) > 0 ||
      (result.usage.output_tokens ?? 0) > 0 ||
      (result.usage.total_tokens ?? 0) > 0);

  const normalizedMsg = result.message.trim().toLowerCase();
  const normalizedDetail = (result.error_detail || "").trim().toLowerCase();
  const showSeparateErrorDetail =
    !result.ok &&
    Boolean(result.error_detail?.trim()) &&
    !normalizedMsg.includes(normalizedDetail) &&
    !normalizedDetail.includes(normalizedMsg);

  const pad = compact ? "p-3" : "p-4";

  return (
    <div
      role={result.ok ? "status" : "alert"}
      className={`rounded-2xl border ${statusTone} ${pad} space-y-3 text-xs transition-colors`}
    >
      {/* 头部状态与协议/延迟胶囊 */}
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          {result.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--status-success)]" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 text-[var(--status-danger)]" />
          )}
          <span
            className={`font-semibold text-xs ${
              result.ok ? "text-[var(--status-success)]" : "text-[var(--status-danger)]"
            }`}
          >
            {result.ok
              ? t("admin.channels.probe_status_ok")
              : t("admin.channels.probe_status_fail")}
          </span>
          {channelTitle && (
            <span className="font-medium text-[var(--text-primary)] truncate max-w-[200px]">
              · {channelTitle}
            </span>
          )}
          <span
            className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold tabular-nums border ${
              result.ok
                ? "bg-[var(--status-success)]/12 text-[var(--status-success)] border-[var(--status-success)]/25"
                : "bg-[var(--status-danger)]/12 text-[var(--status-danger)] border-[var(--status-danger)]/25"
            }`}
          >
            {httpBadge}
          </span>
          {(result.latency_ms > 0 || result.ok) && (
            <span className="px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              {result.latency_ms}ms
            </span>
          )}
          {result.protocol && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-mono bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              <ModelBrandIcon protocol={result.protocol} size={11} />
              <span>{result.protocol}</span>
            </span>
          )}
          {result.model_type && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wide bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              {result.model_type}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onRetry && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={retrying}
              icon={<RefreshCw className="w-3 h-3" />}
              onClick={onRetry}
              className="h-7 px-2 text-[11px]"
            >
              {t("admin.channels.probe_retry")}
            </Button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t("common.close")}
              className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 结构化探测元数据网格 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {/* 探测模型 */}
        <div className="rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--border-subtle)] px-2.5 py-2 space-y-0.5">
          <div className="text-[10px] font-medium text-[var(--text-muted)]">
            {t("admin.channels.probe_field_model")}
          </div>
          <div className="font-mono text-[11px] text-[var(--text-primary)] break-all">
            <span>{result.model || "-"}</span>
            {result.response_model && result.response_model !== result.model && (
              <span className="text-[var(--text-muted)]"> → {result.response_model}</span>
            )}
          </div>
        </div>

        {/* 匹配凭据 */}
        <div className="rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--border-subtle)] px-2.5 py-2 space-y-0.5">
          <div className="text-[10px] font-medium text-[var(--text-muted)]">
            {t("admin.channels.probe_field_key")}
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center gap-1.5 min-w-0">
              <KeyRound className="w-3 h-3 shrink-0 text-[var(--action-primary)]" />
              <span className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                {getKeySourceLabel(result.key_source, t)}
                {result.key_title ? ` · ${result.key_title}` : ""}
              </span>
            </div>
            {!result.ok && result.key_source === "none" && onConfigureKeys && (
              <button
                type="button"
                onClick={onConfigureKeys}
                className="text-[11px] font-medium text-[var(--action-primary)] hover:underline cursor-pointer shrink-0"
              >
                {t("admin.channels.probe_open_keys")}
              </button>
            )}
          </div>
        </div>

        {/* Token 消耗（存在时展示） */}
        {hasUsage && result.usage && (
          <div className="rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--border-subtle)] px-2.5 py-2 space-y-0.5">
            <div className="text-[10px] font-medium text-[var(--text-muted)]">
              {t("admin.channels.probe_field_usage")}
            </div>
            <div className="font-mono text-[11px] tabular-nums text-[var(--text-primary)]">
              {t(
                "admin.channels.probe_tokens_summary",
                String(result.usage.input_tokens ?? 0),
                String(result.usage.output_tokens ?? 0),
                String(result.usage.total_tokens ?? 0)
              )}
            </div>
          </div>
        )}

        {/* 上游 Request ID（存在时展示） */}
        {result.upstream_request_id && (
          <div className="rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--border-subtle)] px-2.5 py-2 space-y-0.5">
            <div className="text-[10px] font-medium text-[var(--text-muted)]">
              {t("admin.channels.probe_field_request_id")}
            </div>
            <div className="flex items-center justify-between gap-1.5">
              <span className="font-mono text-[11px] text-[var(--text-primary)] truncate">
                {result.upstream_request_id}
              </span>
              <CopyButton
                text={result.upstream_request_id}
                size="icon"
                variant="ghost"
                className="h-6 w-6 shrink-0"
                onCopied={() => toast.success(t("ui.copied"))}
              />
            </div>
          </div>
        )}

        {/* 实际请求端点 */}
        {result.endpoint && (
          <div className="sm:col-span-2 rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--border-subtle)] px-2.5 py-2 space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-muted)]">
              {t("admin.channels.probe_field_endpoint")}
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                {result.method && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)] shrink-0">
                    {result.method}
                  </span>
                )}
                <span className="font-mono text-[11px] text-[var(--text-secondary)] break-all">
                  {result.endpoint}
                </span>
              </div>
              <CopyButton
                text={result.endpoint}
                size="icon"
                variant="ghost"
                className="h-6 w-6 shrink-0"
                onCopied={() => toast.success(t("ui.copied"))}
              />
            </div>
          </div>
        )}
      </div>

      {/* 成功响应摘要 */}
      {result.ok && result.response_preview && (
        <div className="rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--border-subtle)] px-2.5 py-2 space-y-1">
          <div className="text-[10px] font-medium text-[var(--text-muted)]">
            {t("admin.channels.probe_field_preview")}
          </div>
          <div className="font-mono text-[11px] text-[var(--text-primary)] break-words leading-relaxed">
            {result.response_preview}
          </div>
        </div>
      )}

      {/* 失败错误详情 */}
      {!result.ok && (result.message || result.error_detail) && (
        <div className="rounded-xl bg-[var(--status-danger)]/[0.08] border border-[var(--status-danger)]/25 px-2.5 py-2 space-y-1">
          <div className="text-[10px] font-medium text-[var(--status-danger)]">
            {t("admin.channels.probe_field_error")}
          </div>
          {result.message && (
            <div className="font-mono text-[11px] text-[var(--status-danger)] break-words leading-relaxed">
              {result.message}
            </div>
          )}
          {showSeparateErrorDetail && result.error_detail && (
            <div className="font-mono text-[11px] text-[var(--text-secondary)] break-words leading-relaxed">
              {result.error_detail}
            </div>
          )}
        </div>
      )}

      {/* 可操作排查建议 */}
      {result.diagnostic_hint && (
        <div className="rounded-xl bg-[var(--status-warning)]/10 border border-[var(--status-warning)]/25 px-2.5 py-2 flex items-start gap-2 text-[var(--text-primary)]">
          <Lightbulb className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--status-warning)]" />
          <div className="text-[11px] leading-relaxed">
            <span className="font-semibold text-[var(--status-warning)] mr-1">
              {t("admin.channels.probe_field_hint")}:
            </span>
            <span>{result.diagnostic_hint}</span>
          </div>
        </div>
      )}
    </div>
  );
}
