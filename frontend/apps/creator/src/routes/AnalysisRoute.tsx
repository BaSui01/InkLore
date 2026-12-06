import React, { useState, useEffect, useMemo, type CSSProperties } from "react";
import { Activity, Download, Layers, TrendingUp } from "lucide-react";
import { Card, Badge, Button, ErrorPresenter, SkeletonCard, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";
import { PacingAnalysis, PacingPoint } from "@inklore/contracts";

export interface AnalysisRouteProps {
  novelId?: string;
}

type MetricId = "overall" | "emotion" | "density" | "tension" | "filler";

const METRIC_META: Array<{ id: MetricId; label: string; colorVar: string }> = [
  { id: "overall", label: "综合评分", colorVar: "var(--action-primary)" },
  { id: "emotion", label: "情绪强度", colorVar: "var(--status-danger)" },
  { id: "density", label: "信息密度", colorVar: "var(--status-info)" },
  { id: "tension", label: "断章张力", colorVar: "var(--status-warning)" },
  { id: "filler", label: "注水风险", colorVar: "var(--text-muted)" },
];

function metricValue(point: PacingPoint, metric: MetricId): number {
  switch (metric) {
    case "emotion":
      return point.emotion;
    case "density":
      return point.density;
    case "tension":
      return point.tension;
    case "filler":
      return point.filler_risk;
    case "overall":
    default:
      return Number(
        ((point.tension + point.emotion + point.density + Math.max(0, 10 - point.filler_risk)) / 4).toFixed(2)
      );
  }
}

function downloadDiagnosticMarkdown(novelId: string, analysis: PacingAnalysis) {
  const lines: string[] = [
    "# 墨境 · 章节节奏与张力诊断报告",
    "",
    `- 作品 ID: \`${novelId}\``,
    `- 全书健康度评分: **${analysis.overall_score ?? 0}**`,
    `- 采样章节数: **${analysis.points.length}**`,
    `- 导出时间 (UTC): ${new Date().toISOString()}`,
    "",
    "| 章节 | 阶段 | 综合指数 | 断章张力 | 情绪强度 | 信息密度 | 注水风险 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...analysis.points.map((p) => {
      const overall = metricValue(p, "overall");
      return `| 第 ${p.chapter_number} 章 | ${p.phase} | ${overall} | ${p.tension} | ${p.emotion} | ${p.density} | ${p.filler_risk} |`;
    }),
    "",
  ];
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
  const toast = useToast();
  const api = getApiSDK();

  const [currentNovelId, setCurrentNovelId] = useState<string | null>(initialNovelId || null);
  const [activeMetric, setActiveMetric] = useState<MetricId>("overall");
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
  const currentMetricMeta = METRIC_META.find((m) => m.id === activeMetric) ?? METRIC_META[0];

  const summaryStats = useMemo(() => {
    if (points.length === 0) return null;
    const avgTension = points.reduce((sum, p) => sum + p.tension, 0) / points.length;
    const avgEmotion = points.reduce((sum, p) => sum + p.emotion, 0) / points.length;
    const avgDensity = points.reduce((sum, p) => sum + p.density, 0) / points.length;
    const avgFiller = points.reduce((sum, p) => sum + p.filler_risk, 0) / points.length;
    return [
      { label: "平均断章张力", value: avgTension.toFixed(1), suffix: "/ 10" },
      { label: "平均情绪强度", value: avgEmotion.toFixed(1), suffix: "/ 10" },
      { label: "平均信息密度", value: avgDensity.toFixed(1), suffix: "/ 10" },
      { label: "平均注水风险", value: avgFiller.toFixed(1), suffix: "/ 10" },
    ];
  }, [points]);

  const svgWidth = Math.max(400, points.length * 44);
  const svgHeight = 200;

  const chartPoints = useMemo(() => {
    if (points.length === 0) return [];
    return points.map((p, idx) => {
      const val = Math.max(0, Math.min(10, metricValue(p, activeMetric)));
      const x = points.length === 1 ? svgWidth / 2 : (idx / (points.length - 1)) * svgWidth;
      const y = svgHeight - (val / 10) * 172 - 14;
      return { x, y, val, chapter: p.chapter_number, phase: p.phase };
    });
  }, [points, activeMetric, svgWidth]);

  const handleExport = () => {
    if (!currentNovelId || !analysis || points.length === 0) {
      toast.info("暂无可导出的诊断数据", {
        description: "完成章节正文创作后，系统将生成可导出的节奏诊断报告。",
      });
      return;
    }
    downloadDiagnosticMarkdown(currentNovelId, analysis);
    toast.success("诊断报告已导出", {
      description: `已生成 ${points.length} 章节奏分析报告 (.md)`,
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-y-auto bg-[var(--bg-canvas)] p-4 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-decorative)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-[var(--text-primary)]">
              章节节奏分析与张力诊断
            </h2>
            {analysis && (
              <Badge variant="success" size="sm" className="tabular-nums">
                全书健康度 {analysis.overall_score || 0} 分
              </Badge>
            )}
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            多维度节奏曲线 · 实时对比高分网文节奏基准与爽点波峰
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            icon={<Download className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
            onClick={handleExport}
          >
            导出诊断报告
          </Button>
        </div>
      </div>

      {loadError != null && (
        <ErrorPresenter error={loadError} onRetry={() => void loadAnalysisData()} />
      )}

      {/* Metric selection pills */}
      <div className="flex flex-wrap gap-2">
        {METRIC_META.map((m) => (
          <button
            type="button"
            key={m.id}
            onClick={() => setActiveMetric(m.id)}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-full text-xs font-medium transition-all border cursor-pointer inline-flex items-center gap-2 active:scale-[0.98] ${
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
            <span>{m.label}</span>
          </button>
        ))}
      </div>

      {/* Summary KPI Cards */}
      {loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <SkeletonCard key={idx} lines={1} />
          ))}
        </div>
      ) : summaryStats ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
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

      {/* Pacing Curve Chart Card */}
      {loading ? (
        <SkeletonCard lines={4} />
      ) : (
        <Card className="p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
              <Activity className="w-4 h-4" style={{ color: currentMetricMeta.colorVar }} />
              <span>
                章节多维度张弛度曲线 · {currentMetricMeta.label} (
                <span className="tabular-nums">
                  {points.length > 0 ? `共 ${points.length} 章节数据点` : "等待数据采样"}
                </span>
                )
              </span>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              纵轴：指数 (0-10) · 横轴：章节序列
            </span>
          </div>

          {points.length === 0 ? (
            <div className="w-full h-48 flex flex-col items-center justify-center p-8 text-center text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] bg-[var(--bg-paper)] rounded-xl">
              <Layers className="w-8 h-8 text-[var(--text-muted)]/60 mb-2" />
              <p className="text-sm font-medium text-[var(--text-secondary)] mb-1">
                暂无节奏采样点
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                在作品中完成章节正文创作并保存后，合规质检与大纲引擎将自动演化节奏诊断曲线
              </p>
            </div>
          ) : (
            <div className="w-full h-64 bg-[var(--bg-paper)] rounded-xl border border-[var(--border-subtle)] p-4 relative flex flex-col justify-between">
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
                    key={pt.chapter}
                    cx={pt.x}
                    cy={pt.y}
                    r="3.5"
                    fill="var(--bg-paper)"
                    stroke={currentMetricMeta.colorVar}
                    strokeWidth="2"
                  >
                    <title>{`第 ${pt.chapter} 章 (${pt.phase}): ${pt.val}`}</title>
                  </circle>
                ))}
              </svg>

              <div className="flex justify-between text-[10px] font-mono tabular-nums text-[var(--text-muted)] mt-2">
                <span>第 {points[0]?.chapter_number ?? 1} 章</span>
                {points.length > 1 && <span>第 {points[points.length - 1]?.chapter_number ?? points.length} 章</span>}
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
