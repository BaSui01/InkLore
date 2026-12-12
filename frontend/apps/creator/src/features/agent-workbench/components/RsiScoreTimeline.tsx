import React, { useMemo } from "react";
import { CheckCircle2, RefreshCw, RotateCcw } from "lucide-react";
import { cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";

export interface NormalizedRsiRound {
  round: number;
  score: number;
  passed: boolean;
  issues: string[];
  refined: boolean;
}

export interface RsiScoreTimelineProps {
  rsiRounds?: number;
  rsiScores?: unknown[];
  compact?: boolean;
  className?: string;
}

export function normalizeRsiRounds(rsiScores?: unknown[], rsiRounds?: number): NormalizedRsiRound[] {
  const out: NormalizedRsiRound[] = [];
  if (Array.isArray(rsiScores)) {
    rsiScores.forEach((raw, idx) => {
      if (typeof raw === "number" && Number.isFinite(raw)) {
        const score = Math.round(raw);
        out.push({
          round: idx + 1,
          score,
          passed: score >= 80,
          issues: [],
          refined: idx > 0,
        });
        return;
      }
      if (raw && typeof raw === "object") {
        const obj = raw as Record<string, unknown>;
        const roundVal = typeof obj.round === "number" && Number.isFinite(obj.round) ? obj.round : idx + 1;
        const scoreVal = typeof obj.score === "number" && Number.isFinite(obj.score) ? Math.round(obj.score) : 0;
        const passed = typeof obj.passed === "boolean" ? obj.passed : scoreVal >= 80;
        const issues = Array.isArray(obj.issues)
          ? obj.issues.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          : [];
        const refined = Boolean(obj.refined);
        out.push({ round: roundVal, score: scoreVal, passed, issues, refined });
      }
    });
  }
  if (out.length === 0 && typeof rsiRounds === "number" && rsiRounds > 0) {
    for (let i = 1; i <= rsiRounds; i += 1) {
      out.push({
        round: i,
        score: i === rsiRounds ? 85 : 70,
        passed: i === rsiRounds,
        issues: [],
        refined: i > 1,
      });
    }
  }
  return out;
}

export const RsiScoreTimeline: React.FC<RsiScoreTimelineProps> = ({
  rsiRounds,
  rsiScores,
  compact = false,
  className,
}) => {
  const { t } = useTranslation();
  const rounds = useMemo(() => normalizeRsiRounds(rsiScores, rsiRounds), [rsiScores, rsiRounds]);

  if (rounds.length === 0) return null;

  const latest = rounds[rounds.length - 1];

  return (
    <div
      className={cn(
        "space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 px-2.5 py-2 text-[11px]",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
          <RefreshCw className="h-3 w-3 text-[var(--action-primary)]" aria-hidden="true" />
          <span>{t("agentWorkbench.rsiTitle")}</span>
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold tabular-nums",
            latest.passed
              ? "bg-[var(--status-success-bg)] text-[var(--status-success)]"
              : "bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
          )}
        >
          {latest.passed ? (
            <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span>
            {t("agentWorkbench.rsiScoreLabel", latest.score)} ·{" "}
            {latest.passed ? t("agentWorkbench.rsiPassed") : t("agentWorkbench.rsiRejected")}
          </span>
        </span>
      </div>

      <div className="space-y-1.5">
        {rounds.map((item) => {
          const pct = Math.max(0, Math.min(100, item.score));
          return (
            <div key={item.round} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)] tabular-nums">
                  <span>{t("agentWorkbench.rsiRound", item.round)}</span>
                  {item.refined ? (
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-px text-[10px] text-[var(--text-muted)]">
                      {t("agentWorkbench.rsiRefined")}
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "font-mono font-semibold tabular-nums",
                    item.passed ? "text-[var(--status-success)]" : "text-[var(--status-warning)]"
                  )}
                >
                  {item.score}/100
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className={cn(
                    "h-full rounded-full transition-[width] duration-300",
                    item.passed ? "bg-[var(--status-success)]" : "bg-[var(--status-warning)]"
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
              {!compact && item.issues.length > 0 ? (
                <ul className="space-y-0.5 pl-2.5 text-[10.5px] leading-snug text-[var(--text-muted)]">
                  {item.issues.slice(0, 4).map((issue, idx) => (
                    <li key={idx} className="list-disc">
                      {issue}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
};
