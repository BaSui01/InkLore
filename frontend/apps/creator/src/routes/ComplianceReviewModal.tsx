import React, { useState, useEffect, useCallback } from "react";
import {
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Check,
  EyeOff,
  Sparkles,
  Info,
} from "lucide-react";
import { Button, Badge, ErrorPresenter, Modal } from "@inklore/ui";
import type { ApiSDK } from "@inklore/transport";
import type { ComplianceReport, ComplianceIssue } from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";

export interface ComplianceReviewModalProps {
  open: boolean;
  onClose: () => void;
  api: ApiSDK;
  novelId: string;
  chapterId: string;
  chapterRevision: number;
  chapterTitle: string;
  bodyText: string;
  onAdoptSuggestion: (startOffset: number, endOffset: number, replacement: string) => void;
}

/** 异步计算 UTF-8 文本的 SHA-256 十六进制摘要 */
async function computeSha256(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function ComplianceReviewModal({
  open,
  onClose,
  api,
  novelId,
  chapterId,
  chapterRevision,
  chapterTitle,
  bodyText,
  onAdoptSuggestion,
}: ComplianceReviewModalProps) {
  const { t } = useTranslation();
  const [scanning, setScanning] = useState(false);
  const [report, setReport] = useState<ComplianceReport | null>(null);
  const [issues, setIssues] = useState<ComplianceIssue[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [adoptedIssueIds, setAdoptedIssueIds] = useState<Set<string>>(new Set());

  const runScan = useCallback(async () => {
    if (!bodyText.trim()) {
      setError(new Error(t("compliance.err_empty_content")));
      return;
    }
    setScanning(true);
    setError(null);
    setAdoptedIssueIds(new Set());
    try {
      const contentHash = await computeSha256(bodyText);
      const rep = await api.compliance.scan({
        novel_id: novelId,
        chapter_id: chapterId,
        chapter_revision: chapterRevision,
        content_hash: contentHash,
        text: bodyText,
      });
      setReport(rep);
      const issueList = await api.compliance.listIssues(rep.id, { limit: 100 });
      setIssues(issueList);
    } catch (err: unknown) {
      setError(err);
    } finally {
      setScanning(false);
    }
  }, [api, bodyText, chapterId, chapterRevision, novelId, t]);

  useEffect(() => {
    if (open) {
      void runScan();
    } else {
      setReport(null);
      setIssues([]);
      setError(null);
    }
  }, [open, runScan]);

  const handleAdopt = (issue: ComplianceIssue) => {
    if (!issue.suggestion || !issue.suggestion.trim()) return;
    onAdoptSuggestion(issue.start_offset, issue.end_offset, issue.suggestion.trim());
    setAdoptedIssueIds((prev) => new Set(prev).add(issue.id));
  };

  const handleIgnore = async (issue: ComplianceIssue) => {
    if (!report) return;
    try {
      await api.compliance.ignoreIssue(report.id, issue.id);
      setIssues((prev) =>
        prev.map((item) => (item.id === issue.id ? { ...item, state: "ignored" } : item))
      );
    } catch (err) {
      setError(err);
    }
  };

  const aiScore = report?.ai_flavor_score ?? null;
  const scoreColor =
    aiScore === null
      ? "text-[var(--text-muted)]"
      : aiScore < 30
      ? "text-[var(--status-success)]"
      : aiScore < 60
      ? "text-[var(--status-warning)]"
      : "text-[var(--status-danger)]";

  const scoreBadgeVariant =
    aiScore === null
      ? "secondary"
      : aiScore < 30
      ? "success"
      : aiScore < 60
      ? "warning"
      : "danger";

  const activeIssues = issues.filter((i) => i.state !== "ignored");

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="4xl"
      title={t("compliance.modal_title")}
      subtitle={chapterTitle || t("editor.untitled")}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            size="sm"
            variant="outline"
            loading={scanning}
            onClick={() => void runScan()}
            icon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            {t("compliance.btn_rescan")}
          </Button>

          <Button size="sm" variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* 顶部概览指标栏 */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl bg-[var(--bg-subtle)]/60 border border-[var(--border-decorative)] p-3.5 space-y-1">
            <span className="text-[var(--text-muted)]">{t("compliance.col_chapter")}</span>
            <p className="font-semibold text-sm text-[var(--text-primary)] truncate">
              {chapterTitle || t("editor.untitled")}
            </p>
          </div>

          <div className="rounded-xl bg-[var(--bg-subtle)]/60 border border-[var(--border-decorative)] p-3.5 space-y-1">
            <span className="text-[var(--text-muted)]">{t("compliance.col_ai_score")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-baseline gap-1 tabular-nums">
                <span className={`text-lg font-bold font-mono ${scoreColor}`}>
                  {aiScore !== null ? aiScore : "—"}
                </span>
                <span className="text-[var(--text-muted)] font-mono text-[11px]">/ 100</span>
              </div>
              <Badge size="sm" variant={scoreBadgeVariant}>
                {aiScore === null
                  ? t("common.loading")
                  : aiScore < 30
                  ? t("compliance.score_level_low")
                  : aiScore < 60
                  ? t("compliance.score_level_mid")
                  : t("compliance.score_level_high")}
              </Badge>
            </div>
          </div>

          <div className="rounded-xl bg-[var(--bg-subtle)]/60 border border-[var(--border-decorative)] p-3.5 space-y-1">
            <span className="text-[var(--text-muted)]">{t("compliance.col_risk_count")}</span>
            <div className="flex items-center gap-2 font-mono text-sm font-semibold tabular-nums">
              <span className="text-[var(--status-danger)]">
                {report ? report.block_count : 0} {t("compliance.risk_block")}
              </span>
              <span className="text-[var(--border-decorative)]">|</span>
              <span className="text-[var(--status-warning)]">
                {activeIssues.length} {t("compliance.risk_pending")}
              </span>
            </div>
          </div>
        </div>

        {error != null && (
          <ErrorPresenter
            error={error}
            variant="inline"
            context={{ operationLabel: t("compliance.modal_title") }}
            onRetry={() => void runScan()}
          />
        )}

        {/* 扫描等待状态 */}
        {scanning ? (
          <div className="py-12 flex flex-col items-center justify-center space-y-3 text-[var(--text-muted)]">
            <RefreshCw className="w-6 h-6 animate-spin text-[var(--action-primary)]" />
            <p className="text-xs font-medium">{t("compliance.scanning_hint")}</p>
          </div>
        ) : error != null || report === null ? (
          <div className="py-10 flex flex-col items-center justify-center space-y-2 text-[var(--text-muted)]">
            <ShieldAlert className="w-9 h-9 text-[var(--status-danger)]" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {t("compliance.modal_title")}
            </p>
            <p className="text-xs text-[var(--text-secondary)] max-w-sm text-center leading-relaxed">
              {t("common.retry")}
            </p>
          </div>
        ) : activeIssues.length === 0 ? (
          <div className="py-12 flex flex-col items-center justify-center space-y-2 text-[var(--text-muted)]">
            <ShieldCheck className="w-10 h-10 text-[var(--status-success)]" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {t("compliance.all_passed")}
            </p>
            <p className="text-xs text-[var(--text-secondary)] max-w-sm text-center leading-relaxed">
              {t("compliance.all_passed_desc")}
            </p>
          </div>
        ) : (
          <div className="space-y-3 pr-0.5 text-xs">
            {activeIssues.map((issue, idx) => {
              const isAdopted = adoptedIssueIds.has(issue.id);
              const isBlock = issue.severity === "block";
              return (
                <div
                  key={issue.id}
                  style={{ "--stagger-index": idx } as React.CSSProperties}
                  className={`inklore-stagger-item p-3.5 rounded-xl border transition-all ${
                    isAdopted
                      ? "bg-[var(--status-success)]/8 border-[var(--status-success)]/30 opacity-80"
                      : isBlock
                      ? "bg-[var(--status-danger)]/8 border-[var(--status-danger)]/35"
                      : "bg-[var(--bg-surface)] border-[var(--border-decorative)] shadow-2xs"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isBlock ? (
                        <ShieldAlert className="w-3.5 h-3.5 text-[var(--status-danger)] shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-warning)] shrink-0" />
                      )}
                      <span className="font-semibold text-[var(--text-primary)]">
                        {issue.kind === "sensitive"
                          ? t("compliance.kind_sensitive")
                          : t("compliance.kind_ai_flavor")}
                      </span>
                      <Badge size="sm" variant={isBlock ? "danger" : "warning"}>
                        {isBlock ? t("compliance.severity_block") : t("compliance.severity_warning")}
                      </Badge>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                        [{issue.start_offset}, {issue.end_offset}]
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleIgnore(issue)}
                        icon={<EyeOff className="w-3 h-3" />}
                        title={t("compliance.btn_ignore")}
                      >
                        {t("compliance.btn_ignore")}
                      </Button>
                      {issue.suggestion && (
                        <Button
                          size="sm"
                          variant={isAdopted ? "outline" : "primary"}
                          disabled={isAdopted}
                          onClick={() => handleAdopt(issue)}
                          icon={isAdopted ? <Check className="w-3 h-3" /> : <Sparkles className="w-3 h-3" />}
                        >
                          {isAdopted ? t("compliance.btn_adopted") : t("compliance.btn_adopt")}
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* 原文摘录与建议修改 */}
                  <div className="space-y-1.5 bg-[var(--bg-subtle)]/70 p-2.5 rounded-lg border border-[var(--border-subtle)] text-xs font-mono">
                    <div className="flex items-start gap-2">
                      <span className="text-[var(--status-danger)] shrink-0 font-bold font-sans select-none">
                        -
                      </span>
                      <span className="text-[var(--text-primary)] break-all select-all">
                        {issue.excerpt}
                      </span>
                    </div>
                    {issue.suggestion && (
                      <div className="flex items-start gap-2 text-[var(--status-success)]">
                        <span className="shrink-0 font-bold font-sans select-none">+</span>
                        <span className="break-all select-all font-semibold">
                          {issue.suggestion}
                        </span>
                      </div>
                    )}
                  </div>

                  {issue.message && (
                    <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] mt-2">
                      <Info className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span>{issue.message}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
