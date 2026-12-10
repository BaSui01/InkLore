import { useState, useEffect, useMemo, type CSSProperties } from "react";
import { Activity, AlertTriangle, Download, Layers, TrendingUp } from "lucide-react";
import { Card, Badge, Button, ErrorPresenter, SkeletonCard, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";
import { useI18n } from "@inklore/i18n";
import { PacingAnalysis, PacingPoint } from "@inklore/contracts";

export interface AnalysisRouteProps {
  novelId?: string;
}

type MetricId = "tension" | "beat_count";

const METRIC_CONFIG: Array<{ id: MetricId; labelKey: string; colorVar: string }> = [
  { id: "tension", labelKey: "analysis.metric.tension", colorVar: "var(--status-warning)" },
  { id: "beat_count", labelKey: "analysis.metric.density", colorVar: "var(--action-primary)" },
];

function metricValue(point: PacingPoint, metric: MetricId): number {
  if (metric === "beat_count") {
    return typeof point.beat_count === "number" && Number.isFinite(point.beat_count)
      ? point.beat_count
      : 0;
  }
  return typeof point.tension === "number" && Number.isFinite(point.tension)
    ? point.tension
    : 0;
}

function downloadDiagnosticMarkdown(
  novelId: string,
  analysis: PacingAnalysis,
  t: (key: string, ...args: (string | number)[]) => string
) {
  const scoredPoints = analysis.points.filter((p) => typeof p.tension === "number");
  const avgTension =
    scoredPoints.length > 0
      ? Math.round(scoredPoints.reduce((s, p) => s + (p.tension ?? 0), 0) / scoredPoints.length)
      : 0;
  const lines: string[] = [
    t("analysis.report.title"),
    "",
    t("analysis.report.novelId", novelId),
    t("analysis.report.overall", avgTension),
    t("analysis.report.count", analysis.points.length),
    t("analysis.report.time", new Date().toISOString()),
    "",
    "| Chapter | Tension (0-100) | Beats |",
    "| --- | --- | --- |",
    ...analysis.points.map((p) => {
      return `| ${t("analysis.chapterLabel", p.ordinal)} | ${p.tension ?? "-"} | ${p.beat_count} |`;
    }),
    "",
  ];
  if (analysis.warnings && analysis.warnings.length > 0) {
    lines.push("## Pacing Warnings", "");
    for (const w of analysis.warnings) {
      lines.push(`- ${w.code} (nodes: ${w.node_ids.length}${w.clue_id ? `, clue: ${w.clue_id}` : ""})`);
    }
    lines.push("");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `inklore-pacing-diagnosis-${novelId}.md`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AnalysisRoute({ novelId: initialNovelId }: AnalysisRouteProps) {
  const { t } = useI18n();
  const toast = useToast();
  const api = getApiSDK();

  const [currentNovelId, setCurrentNovelId] = useState<string | null>(initialNovelId || null);
  const [activeMetric, setActiveMetric] = useState<MetricId>("tension");
  const [analysis, setAnalysis] = useState<PacingAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  useEffect(() => {
    if (initialNovelId) {
      setCurrentNovelId(initialNovelId);
      return;
    }
    let active = true;
    api.content
      .listNovels({ limit: 1 })
      .then((res) => {
        if (!active) return;
        if (res && res.length > 0) {
          setCurrentNovelId(res[0].id);
        }
      })
      .catch((err) => {
        reportSafeDiagnostic("creator.analysis_fetch_novels_failed", err);
      });
    return () => {
      active = false;
    };
  }, [initialNovelId]);

  const loadAnalysisData = async () => {
    if (!currentNovelId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.outline.getPacing(currentNovelId);
      setAnalysis(data);
    } catch (err) {
      reportSafeDiagnostic("creator.pacing_load_failed", err);
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (currentNovelId) {
      void loadAnalysisData();
    }
  }, [currentNovelId]);

  const points: PacingPoint[] = analysis?.points || [];
  const warnings = analysis?.warnings || [];
  const currentMetricMeta = METRIC_CONFIG.find((m) => m.id === activeMetric) ?? METRIC_CONFIG[0];

  const avgTensionScore = useMemo(() => {
    const scored = points.filter((p) => typeof p.tension === "number" && Number.isFinite(p.tension));
    if (scored.length === 0) return 0;
    return Math.round(scored.reduce((s, p) => s + (p.tension ?? 0), 0) / scored.length);
  }, [points]);

  const summaryStats = useMemo(() => {
    if (points.length === 0) return null;
    const totalBeats = points.reduce((sum, p) => sum + (p.beat_count || 0), 0);
    const scored = points.filter((p) => typeof p.tension === "number" && Number.isFinite(p.tension));
    const maxTension = scored.length > 0 ? Math.max(...scored.map((p) => p.tension ?? 0)) : 0;
    return [
      { label: t("analysis.kpi.tension"), value: avgTensionScore.toFixed(0), suffix: "/ 100" },
      { label: t("analysis.metric.tension"), value: maxTension.toFixed(0), suffix: "peak" },
      { label: t("analysis.metric.density"), value: String(totalBeats), suffix: "beats" },
      { label: t("analysis.metric.filler"), value: String(warnings.length), suffix: "warnings" },
    ];
  }, [points, warnings.length, avgTensionScore, t]);

  const svgWidth = Math.max(400, points.length * 44);
  const svgHeight = 200;

  const yMax = useMemo(() => {
    if (activeMetric === "tension") return 100;
    const peak = points.reduce((m, p) => Math.max(m, p.beat_count || 0), 1);
    return Math.max(4, peak);
  }, [activeMetric, points]);

  const chartPoints = useMemo(() => {
    if (points.length === 0) return [];
    return points.map((p, idx) => {
      const val = Math.max(0, Math.min(yMax, metricValue(p, activeMetric)));
      const x = points.length === 1 ? svgWidth / 2 : (idx / (points.length - 1)) * svgWidth;
      const y = svgHeight - (val / yMax) * 172 - 14;
      return {
        key: p.node_id || p.chapter_id || String(idx),
        x,
        y,
        val,
        ordinal: p.ordinal,
        beats: p.beat_count,
      };
    });
  }, [points, activeMetric, svgWidth, yMax]);

  const handleExport = () => {
    if (!currentNovelId || !analysis || points.length === 0) {
      toast.info(t("analysis.exportEmptyTitle"), {
        description: t("analysis.exportEmptyDesc"),
      });
      return;
    }
    downloadDiagnosticMarkdown(currentNovelId, analysis, t);
    toast.success(t("analysis.exportSuccessTitle"), {
      description: t("analysis.exportSuccessDesc", points.length),
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-y-auto bg-[var(--bg-canvas)] p-4 sm:p-6 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-decorative)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
              {t("analysis.title")}
            </h2>
            {analysis && (
              <Badge variant="success" size="sm" className="tabular-nums">
                {t("analysis.healthScore", avgTensionScore)}
              </Badge>
            )}
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">{t("analysis.subtitle")}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            icon={<Download className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
            onClick={handleExport}
          >
            {t("analysis.exportBtn")}
          </Button>
        </div>
      </div>

      {loadError != null && (
        <ErrorPresenter error={loadError} onRetry={() => void loadAnalysisData()} />
      )}

      <div className="flex flex-wrap gap-2">
        {METRIC_CONFIG.map((m) => (
          <button
            type="button"
            key={m.id}
            onClick={() => setActiveMetric(m.id)}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-full text-xs font-medium transition-all border cursor-pointer inline-flex items-center gap-2 active:scale-[0.98] ${
              activeMetric === m.id
                ? "bg-[var(--action-primary)] text-[var(--action-on-primary)] border-[var(--action-primary)] shadow-xs font-semibold"
                : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                backgroundColor: activeMetric === m.id ? "var(--action-on-primary)" : m.colorVar,
              }}
            />
            <span>{t(m.labelKey)}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <SkeletonCard key={idx} lines={1} />
          ))}
        </div>
      ) : summaryStats ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {summaryStats.map((stat, idx) => (
            <div
              key={stat.label}
              style={{ "--stagger-index": idx } as CSSProperties}
              className="inklore-card inklore-stagger-item"
            >
              <div className="inklore-card-surface rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-4 transition-all">
                <div className="text-xs text-[var(--text-muted)] flex items-center justify-between">
                  <span>{stat.label}</span>
                  <TrendingUp className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                </div>
                <div className="mt-2 flex items-baseline gap-1 font-mono tabular-nums">
                  <span className="text-2xl font-bold text-[var(--text-primary)]">{stat.value}</span>
                  <span className="text-xs text-[var(--text-muted)]">{stat.suffix}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {loading ? (
        <SkeletonCard lines={4} />
      ) : (
        <Card className="p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
              <Activity className="w-4 h-4" style={{ color: currentMetricMeta.colorVar }} />
              <span>
                {t("analysis.chartTitle", t(currentMetricMeta.labelKey))} (
                <span className="tabular-nums">
                  {points.length > 0
                    ? t("analysis.chartPoints", points.length)
                    : t("analysis.chartWaiting")}
                </span>
                )
              </span>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {activeMetric === "tension" ? "0 - 100" : `0 - ${yMax}`} · rev.{analysis?.outline_revision ?? 1}
            </span>
          </div>

          {points.length === 0 ? (
            <div className="w-full min-h-[192px] flex flex-col items-center justify-center p-6 sm:p-8 text-center text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] bg-[var(--bg-paper)] rounded-xl">
              <Layers className="w-8 h-8 text-[var(--text-muted)]/60 mb-2" />
              <p className="text-sm font-medium text-[var(--text-secondary)] mb-1">
                {t("analysis.emptyTitle")}
              </p>
              <p className="text-xs text-[var(--text-muted)]">{t("analysis.emptyDesc")}</p>
            </div>
          ) : (
            <div className="w-full overflow-x-auto bg-[var(--bg-paper)] rounded-xl border border-[var(--border-subtle)] p-4">
              <div className="min-w-[320px] h-56 relative flex flex-col justify-between">
                <svg
                  className="w-full h-full overflow-visible"
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  preserveAspectRatio="none"
                >
                  <defs>
                    <linearGradient id={`pacing-fill-${activeMetric}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={currentMetricMeta.colorVar} stopOpacity="0.22" />
                      <stop offset="100%" stopColor={currentMetricMeta.colorVar} stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  <line x1="0" y1="50" x2="100%" y2="50" stroke="var(--border-decorative)" strokeDasharray="3 3" />
                  <line x1="0" y1="100" x2="100%" y2="100" stroke="var(--border-decorative)" strokeDasharray="3 3" />
                  <line x1="0" y1="150" x2="100%" y2="150" stroke="var(--border-decorative)" strokeDasharray="3 3" />

                  {chartPoints.length > 1 && (
                    <>
                      <polygon
                        fill={`url(#pacing-fill-${activeMetric})`}
                        points={`0,${svgHeight} ${chartPoints.map((pt) => `${pt.x},${pt.y}`).join(" ")} ${svgWidth},${svgHeight}`}
                      />
                      <polyline
                        fill="none"
                        stroke={currentMetricMeta.colorVar}
                        strokeWidth="2.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={chartPoints.map((pt) => `${pt.x},${pt.y}`).join(" ")}
                      />
                    </>
                  )}

                  {chartPoints.map((pt) => (
                    <circle
                      key={pt.key}
                      cx={pt.x}
                      cy={pt.y}
                      r="3.5"
                      fill="var(--bg-paper)"
                      stroke={currentMetricMeta.colorVar}
                      strokeWidth="2"
                    >
                      <title>{`${t("analysis.chapterLabel", pt.ordinal)} (${pt.beats} beats): ${pt.val}`}</title>
                    </circle>
                  ))}
                </svg>

                <div className="flex justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)] mt-2">
                  <span>{t("analysis.chapterLabel", points[0]?.ordinal ?? 1)}</span>
                  {points.length > 1 && (
                    <span>
                      {t("analysis.chapterLabel", points[points.length - 1]?.ordinal ?? points.length)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
              {warnings.map((w, i) => (
                <div
                  key={`${w.code}-${i}`}
                  className="flex items-center gap-2 rounded-lg border border-[var(--status-warning)]/30 bg-[var(--status-warning)]/10 px-3 py-2 text-xs text-[var(--status-warning)]"
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-mono font-semibold">{w.code}</span>
                  <span className="text-[var(--text-secondary)]">
                    ({w.node_ids.length} nodes)
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
