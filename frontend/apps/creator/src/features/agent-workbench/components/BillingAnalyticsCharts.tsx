import React, { useMemo, useState } from "react";
import { Activity, BarChart3, Coins, Zap } from "lucide-react";
import { ModelBrandIcon } from "@inklore/ui";
import {
  formatCnyFromMicros,
  formatUsdFromNano,
  type CreatorWalletAnalytics,
  type CreatorWalletRange,
  type CreatorWalletTrendPoint,
} from "../../../api/llm";
import type { ModelCapabilitySpec } from "../types";
import { formatTokenCount } from "../utils/modelSpecs";

type AnalyticsMetric = "cost" | "tokens" | "requests";

export interface BillingAnalyticsChartsProps {
  analytics?: CreatorWalletAnalytics | null;
  range: CreatorWalletRange;
  onChangeRange: (next: CreatorWalletRange) => void;
  loading?: boolean;
  zh: boolean;
  resolveModelLabel: (modelId: string) => string;
  resolveModelSpec: (modelId: string) => ModelCapabilitySpec | null;
}

const SERIES_COLORS = [
  "var(--action-primary)",
  "var(--accent-gold)",
  "var(--status-success)",
  "var(--status-warning)",
  "var(--text-muted)",
];

function metricValueFromPoint(p: CreatorWalletTrendPoint, metric: AnalyticsMetric): number {
  if (metric === "cost") return Math.max(0, p.cost_nano_usd);
  if (metric === "tokens") return Math.max(0, p.input_tokens + p.output_tokens);
  return Math.max(0, p.request_count);
}

function formatMetricCompact(val: number, metric: AnalyticsMetric): string {
  if (metric === "cost") return formatUsdFromNano(val);
  if (metric === "tokens") return formatTokenCount(Math.round(val));
  return `${Math.round(val)}`;
}

/** Smooth horizontal Catmull-Rom-like cubic path clamped inside [topY, baseY] so area never dips below baseline. */
function buildSmoothPaths(
  pts: Array<{ x: number; y: number }>,
  topY: number,
  baseY: number
): { linePath: string; areaPath: string } {
  if (pts.length === 0) return { linePath: "", areaPath: "" };
  if (pts.length === 1) {
    const p = pts[0]!;
    return {
      linePath: `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`,
      areaPath: "",
    };
  }
  const clampY = (y: number) => Math.max(topY, Math.min(baseY, y));
  let line = `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = clampY(p2.y - (p3.y - p1.y) / 6);
    line += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const area = `${line} L ${last.x.toFixed(1)} ${baseY.toFixed(1)} L ${first.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
  return { linePath: line, areaPath: area };
}

export const BillingAnalyticsCharts: React.FC<BillingAnalyticsChartsProps> = ({
  analytics,
  range,
  onChangeRange,
  loading = false,
  zh,
  resolveModelLabel,
  resolveModelSpec,
}) => {
  const [metric, setMetric] = useState<AnalyticsMetric>("cost");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoveredModelId, setHoveredModelId] = useState<string | null>(null);

  const series = analytics?.series ?? [];
  const byModel = analytics?.by_model ?? [];

  const totalTokens =
    (analytics?.total_input_tokens ?? 0) + (analytics?.total_output_tokens ?? 0);
  const overallCachePct =
    (analytics?.total_input_tokens ?? 0) > 0
      ? Math.min(
          100,
          Math.round(
            ((analytics?.total_cached_tokens ?? 0) / (analytics?.total_input_tokens ?? 1)) * 100
          )
        )
      : 0;

  // Chart layout constants inside 560x188 viewBox
  const W = 560;
  const H = 188;
  const padL = 56;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const baseY = padT + plotH;

  const { coords, maxVal, yTicks, xTickIndices, linePath, areaPath } = useMemo(() => {
    const vals = series.map((pt) => metricValueFromPoint(pt, metric));
    const rawMax = vals.length > 0 ? Math.max(...vals) : 0;
    const ceiling = rawMax > 0 ? rawMax * 1.15 : 1;

    const points = series.map((pt, i) => {
      const val = vals[i] ?? 0;
      const x =
        series.length === 1
          ? padL + plotW / 2
          : padL + (i / (series.length - 1)) * plotW;
      const y = baseY - (val / ceiling) * plotH;
      return { x, y, val, pt };
    });

    const ticks = [0, 0.33, 0.67, 1].map((ratio) => ({
      ratio,
      y: baseY - ratio * plotH,
      value: ceiling * ratio,
    }));

    const maxLabels = 6;
    const xIndices: number[] = [];
    if (series.length <= maxLabels) {
      for (let i = 0; i < series.length; i++) xIndices.push(i);
    } else {
      const step = (series.length - 1) / (maxLabels - 1);
      for (let k = 0; k < maxLabels; k++) {
        const idx = Math.round(k * step);
        if (!xIndices.includes(idx)) xIndices.push(idx);
      }
    }

    const { linePath: lp, areaPath: ap } = buildSmoothPaths(
      points.map((p) => ({ x: p.x, y: p.y })),
      padT,
      baseY
    );

    return {
      coords: points,
      maxVal: ceiling,
      yTicks: ticks,
      xTickIndices: xIndices,
      linePath: lp,
      areaPath: ap,
    };
  }, [series, metric, padL, padT, plotW, plotH, baseY]);

  const activePoint =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < coords.length
      ? coords[hoveredIdx]
      : null;

  // Donut segments
  const donutRadius = 38;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const { modelSlices, donutTotal } = useMemo(() => {
    const items = byModel.map((m, idx) => {
      const val =
        metric === "cost"
          ? Math.max(0, m.cost_nano_usd)
          : metric === "tokens"
            ? Math.max(0, m.input_tokens + m.output_tokens)
            : Math.max(0, m.request_count);
      return {
        ...m,
        val,
        color: SERIES_COLORS[idx % SERIES_COLORS.length]!,
      };
    });
    const sum = items.reduce((acc, item) => acc + item.val, 0);
    let offsetAcc = 0;
    const slices = items.map((item) => {
      const fraction = sum > 0 ? item.val / sum : 0;
      const segLen = fraction * donutCircumference;
      const dashOffset = -offsetAcc;
      offsetAcc += segLen;
      return {
        ...item,
        fraction,
        pct: sum > 0 ? Math.round(fraction * 100) : 0,
        segLen,
        dashOffset,
      };
    });
    return { modelSlices: slices, donutTotal: sum };
  }, [byModel, metric, donutCircumference]);

  const rangeOptions: Array<{ id: CreatorWalletRange; label: string }> = [
    { id: "24h", label: zh ? "近24h" : "24h" },
    { id: "7d", label: zh ? "近7天" : "7d" },
    { id: "30d", label: zh ? "近30天" : "30d" },
    { id: "all", label: zh ? "全部" : "All" },
  ];

  const effectiveRange: CreatorWalletRange = range === "auto" ? "all" : range;

  const metricOptions: Array<{ id: AnalyticsMetric; label: string; icon: React.ReactNode }> = [
    { id: "cost", label: zh ? "消耗金额" : "Spend", icon: <Coins size={11} aria-hidden="true" /> },
    { id: "tokens", label: zh ? "Token 量" : "Tokens", icon: <Zap size={11} aria-hidden="true" /> },
    { id: "requests", label: zh ? "调用次数" : "Calls", icon: <Activity size={11} aria-hidden="true" /> },
  ];

  const centerReadoutValue =
    metric === "cost"
      ? formatUsdFromNano(donutTotal)
      : metric === "tokens"
        ? formatTokenCount(donutTotal)
        : `${donutTotal}`;

  const centerReadoutLabel =
    metric === "cost"
      ? zh
        ? "周期花费"
        : "Total Spend"
      : metric === "tokens"
        ? zh
          ? "总 Token"
          : "Total Tokens"
        : zh
          ? "总调用数"
          : "Total Calls";

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-3">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 size={14} className="text-[var(--action-primary)]" aria-hidden="true" />
          <span className="text-xs font-bold text-[var(--text-primary)]">
            {zh ? "消耗趋势与模型分布" : "Usage Trend & Model Breakdown"}
          </span>
          {analytics ? (
            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
              {analytics.granularity === "day"
                ? zh
                  ? "按日聚合"
                  : "Daily"
                : zh
                  ? "按小时聚合"
                  : "Hourly"}
            </span>
          ) : null}
          {loading ? (
            <span className="text-[10.5px] text-[var(--text-muted)]">
              {zh ? "更新中..." : "Updating..."}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={zh ? "统计指标切换" : "Analytics metric"}
            className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            {metricOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMetric(opt.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer ${
                  metric === opt.id
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-2xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.icon}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label={zh ? "统计时间范围" : "Analytics range"}
            className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            {rangeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeRange(opt.id)}
                className={`rounded-md px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer ${
                  effectiveRange === opt.id
                    ? "bg-[var(--action-primary)] text-[var(--action-on-primary)] shadow-2xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Two-column chart layout */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.55fr_1fr]">
        {/* Line / Area Chart Card */}
        <div className="relative rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-surface)] p-3">
          {series.length === 0 ? (
            <div className="flex h-[188px] flex-col items-center justify-center gap-1.5 text-center text-xs text-[var(--text-muted)]">
              <BarChart3 size={20} className="opacity-45" aria-hidden="true" />
              <span>{zh ? "当前时间范围内暂无消费记录" : "No usage records in selected range"}</span>
            </div>
          ) : (
            <div className="relative">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                role="img"
                aria-label={zh ? "消耗趋势折线图" : "Consumption trend line chart"}
                className="h-[188px] w-full select-none overflow-visible"
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <defs>
                  <linearGradient id="inkloreBillingAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--action-primary)" stopOpacity="0.26" />
                    <stop offset="100%" stopColor="var(--action-primary)" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {/* Horizontal Gridlines & Y Ticks */}
                {yTicks.map((tick, idx) => (
                  <g key={idx}>
                    <line
                      x1={padL}
                      x2={W - padR}
                      y1={tick.y}
                      y2={tick.y}
                      stroke="var(--border-subtle)"
                      strokeDasharray={idx === 0 ? undefined : "3 3"}
                      strokeWidth={1}
                    />
                    <text
                      x={padL - 7}
                      y={tick.y + 3.5}
                      textAnchor="end"
                      fill="var(--text-muted)"
                      fontSize="9.5"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {formatMetricCompact(tick.value, metric)}
                    </text>
                  </g>
                ))}

                {/* Area Fill */}
                {areaPath ? (
                  <path d={areaPath} fill="url(#inkloreBillingAreaGrad)" />
                ) : null}

                {/* Single point vertical stem guide */}
                {coords.length === 1 && coords[0] ? (
                  <line
                    x1={coords[0].x}
                    x2={coords[0].x}
                    y1={coords[0].y}
                    y2={baseY}
                    stroke="var(--action-primary)"
                    strokeWidth={2}
                    strokeDasharray="3 3"
                    opacity={0.55}
                  />
                ) : null}

                {/* Primary Smooth Line */}
                {linePath && coords.length > 1 ? (
                  <path
                    d={linePath}
                    fill="none"
                    stroke="var(--action-primary)"
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : null}

                {/* Hover Crosshair */}
                {activePoint ? (
                  <line
                    x1={activePoint.x}
                    x2={activePoint.x}
                    y1={padT}
                    y2={baseY}
                    stroke="var(--action-primary)"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                    opacity={0.75}
                  />
                ) : null}

                {/* Data Point Dots */}
                {coords.map((pt, i) => {
                  const isActive = hoveredIdx === i;
                  return (
                    <g key={pt.pt.bucket}>
                      {isActive ? (
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={7}
                          fill="var(--action-primary)"
                          opacity={0.18}
                        />
                      ) : null}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={isActive ? 4 : coords.length <= 16 ? 2.8 : 2}
                        fill={isActive ? "var(--action-primary)" : "var(--bg-surface)"}
                        stroke="var(--action-primary)"
                        strokeWidth={isActive ? 2 : 1.75}
                      />
                    </g>
                  );
                })}

                {/* X-axis Labels */}
                {xTickIndices.map((idx) => {
                  const pt = coords[idx];
                  if (!pt) return null;
                  return (
                    <text
                      key={pt.pt.bucket}
                      x={pt.x}
                      y={H - 8}
                      textAnchor="middle"
                      fill="var(--text-muted)"
                      fontSize="9.5"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {pt.pt.label}
                    </text>
                  );
                })}

                {/* Invisible Interactive Hit Columns */}
                {coords.map((pt, i) => {
                  const prevX = i > 0 ? (coords[i - 1]!.x + pt.x) / 2 : padL;
                  const nextX =
                    i < coords.length - 1 ? (pt.x + coords[i + 1]!.x) / 2 : W - padR;
                  return (
                    <rect
                      key={`hit-${pt.pt.bucket}`}
                      x={prevX}
                      y={padT}
                      width={Math.max(12, nextX - prevX)}
                      height={plotH}
                      fill="transparent"
                      className="cursor-crosshair"
                      onMouseEnter={() => setHoveredIdx(i)}
                    />
                  );
                })}
              </svg>

              {/* Floating Hover Tooltip */}
              {activePoint ? (
                <div
                  className="pointer-events-none absolute top-1.5 z-20 min-w-[184px] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 px-2.5 py-2 text-[10.5px] shadow-lg backdrop-blur-md"
                  style={{
                    left:
                      activePoint.x > W * 0.6
                        ? undefined
                        : `${Math.min(72, Math.max(8, (activePoint.x / W) * 100 + 2))}%`,
                    right:
                      activePoint.x > W * 0.6
                        ? `${Math.min(72, Math.max(6, ((W - activePoint.x) / W) * 100 + 2))}%`
                        : undefined,
                  }}
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1 font-mono font-semibold text-[var(--text-primary)]">
                    <span>{activePoint.pt.bucket}</span>
                    <span className="text-[var(--action-primary)]">
                      {activePoint.pt.request_count} {zh ? "次" : "calls"}
                    </span>
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums text-[var(--text-secondary)]">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-sans text-[var(--text-muted)]">
                        {zh ? "费用" : "Cost"}
                      </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatUsdFromNano(activePoint.pt.cost_nano_usd)} ·{" "}
                        {formatCnyFromMicros(activePoint.pt.cost_micros)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-sans text-[var(--text-muted)]">Token</span>
                      <span>
                        ↑{formatTokenCount(activePoint.pt.input_tokens)} · ↓
                        {formatTokenCount(activePoint.pt.output_tokens)}
                      </span>
                    </div>
                    {activePoint.pt.cached_input_tokens > 0 ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-sans text-[var(--text-muted)]">
                          {zh ? "缓存" : "Cached"}
                        </span>
                        <span className="text-[var(--action-primary)]">
                          {formatTokenCount(activePoint.pt.cached_input_tokens)} (
                          {activePoint.pt.input_tokens > 0
                            ? Math.round(
                                (activePoint.pt.cached_input_tokens /
                                  activePoint.pt.input_tokens) *
                                  100
                              )
                            : 0}
                          %)
                        </span>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Model Distribution Donut + Cache Efficiency Card */}
        <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-surface)] p-3">
          <div className="flex items-center gap-3">
            {/* SVG Donut */}
            <div className="relative flex h-[104px] w-[104px] shrink-0 items-center justify-center">
              <svg
                viewBox="0 0 104 104"
                className="h-[104px] w-[104px] -rotate-90"
                role="img"
                aria-label={zh ? "模型消耗占比环形图" : "Model share donut chart"}
              >
                <circle
                  cx={52}
                  cy={52}
                  r={donutRadius}
                  fill="none"
                  stroke="var(--bg-subtle)"
                  strokeWidth={12}
                />
                {modelSlices.map((slice) => {
                  const isHighlighted =
                    hoveredModelId === null || hoveredModelId === slice.model_id;
                  return (
                    <circle
                      key={slice.model_id}
                      cx={52}
                      cy={52}
                      r={donutRadius}
                      fill="none"
                      stroke={slice.color}
                      strokeWidth={hoveredModelId === slice.model_id ? 14 : 12}
                      strokeDasharray={`${Math.max(0, slice.segLen)} ${donutCircumference}`}
                      strokeDashoffset={slice.dashOffset}
                      opacity={isHighlighted ? 1 : 0.3}
                      className="transition-all duration-150 cursor-pointer"
                      onMouseEnter={() => setHoveredModelId(slice.model_id)}
                      onMouseLeave={() => setHoveredModelId(null)}
                    />
                  );
                })}
              </svg>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-2 text-center">
                <span className="font-mono text-[12px] font-bold tabular-nums text-[var(--text-primary)] leading-tight">
                  {centerReadoutValue}
                </span>
                <span className="mt-0.5 text-[9.5px] text-[var(--text-muted)]">
                  {centerReadoutLabel}
                </span>
              </div>
            </div>

            {/* Model Legend List */}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              {modelSlices.length === 0 ? (
                <div className="text-[11px] text-[var(--text-muted)]">
                  {zh ? "暂无模型明细" : "No model stats"}
                </div>
              ) : (
                modelSlices.slice(0, 4).map((slice) => {
                  const spec = resolveModelSpec(slice.model_id);
                  const label = resolveModelLabel(slice.model_id);
                  return (
                    <div
                      key={slice.model_id}
                      onMouseEnter={() => setHoveredModelId(slice.model_id)}
                      onMouseLeave={() => setHoveredModelId(null)}
                      className={`flex items-center justify-between gap-1.5 rounded-lg px-1.5 py-1 text-[11px] transition-colors cursor-default ${
                        hoveredModelId === slice.model_id
                          ? "bg-[var(--bg-subtle)]/75"
                          : "hover:bg-[var(--bg-subtle)]/40"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: slice.color }}
                          aria-hidden="true"
                        />
                        <ModelBrandIcon
                          name={spec?.upstreamName || spec?.label || label}
                          provider={spec?.provider}
                          size={13}
                          className="shrink-0"
                        />
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {label}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                        {slice.pct}% ·{" "}
                        {metric === "cost"
                          ? formatUsdFromNano(slice.cost_nano_usd)
                          : metric === "tokens"
                            ? formatTokenCount(slice.input_tokens + slice.output_tokens)
                            : `${slice.request_count}`}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Token & Cache Efficiency Summary Bar */}
          <div className="rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px]">
              <span className="text-[var(--text-muted)]">
                {zh ? "累计 Token 与缓存命中率" : "Tokens & Cache Hit Rate"}
              </span>
              <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                {formatTokenCount(totalTokens)} ·{" "}
                <span className="text-[var(--action-primary)]">
                  {zh ? "缓存" : "Cache"} {overallCachePct}%
                </span>
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]/70">
              <div
                className="h-full rounded-full bg-[var(--action-primary)] transition-all duration-300"
                style={{ width: `${Math.max(overallCachePct > 0 ? 3 : 0, overallCachePct)}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
