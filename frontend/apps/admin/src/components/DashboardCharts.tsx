/**
 * @inklore/admin-console - 监控大盘原生 SVG 图表与 Bento 动效原语（零第三方图表库依赖）
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, GitBranch } from "lucide-react";
import { Badge, Card, ModelBrandIcon, cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { LlmChannel, LlmModel, LlmProvider, LlmUsage } from "../api/adminApi";
import { StatusBadge } from "./StatusBadge";

export interface SpotlightCardProps {
  children: React.ReactNode;
  className?: string;
  hero?: boolean;
}

export function SpotlightCard({ children, className, hero = false }: SpotlightCardProps) {
  const ref = useRef<HTMLDivElement>(null);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--x", `${Math.round(e.clientX - rect.left)}px`);
    el.style.setProperty("--y", `${Math.round(e.clientY - rect.top)}px`);
  }, []);

  return (
    <Card
      ref={ref}
      onPointerMove={handlePointerMove}
      className={cn(
        "admin-spotlight-card",
        hero && "admin-hero-shimmer",
        className
      )}
    >
      {children}
    </Card>
  );
}

export function AnimatedNumber({
  value,
  decimals = 0,
  formatLocale = true,
}: {
  value: number;
  decimals?: number;
  formatLocale?: boolean;
}) {
  const [display, setDisplay] = useState(value);
  const prevRef = useRef(value);

  useEffect(() => {
    const startVal = prevRef.current;
    const endVal = value;
    prevRef.current = value;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion || startVal === endVal) {
      setDisplay(endVal);
      return;
    }

    const duration = 420;
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(startVal + (endVal - startVal) * eased);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value]);

  const text =
    decimals > 0
      ? display.toFixed(decimals)
      : formatLocale
      ? Math.round(display).toLocaleString()
      : String(Math.round(display));

  return <span className="admin-tabular">{text}</span>;
}

export function RadialHealthRing({
  percent,
  size = 44,
  stroke = 4.5,
}: {
  percent: number;
  size?: number;
  stroke?: number;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference - (clamped / 100) * circumference;

  const ringColor =
    clamped >= 80
      ? "var(--status-success)"
      : clamped >= 40
      ? "var(--status-warning)"
      : "var(--status-danger)";

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--border-subtle)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={ringColor}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ transition: "stroke-dashoffset 500ms cubic-bezier(0.22, 1, 0.36, 1)" }}
        />
      </svg>
      <span className="absolute text-[10px] font-mono font-bold tabular-nums text-[var(--text-primary)]">
        {clamped}%
      </span>
    </div>
  );
}

interface GatewayThroughputChartProps {
  usages: LlmUsage[];
  modelMap: Map<string, LlmModel>;
  totalCalls: number;
  avgDuration: number;
}

export function GatewayThroughputChart({
  usages,
  modelMap,
  totalCalls,
  avgDuration,
}: GatewayThroughputChartProps) {
  const { t } = useTranslation();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const points = useMemo(() => {
    const ordered = [...usages].reverse().slice(-16);
    return ordered.map((u, idx) => ({
      idx,
      id: u.invocation_id || u.id,
      model: modelMap.get(u.model_id)?.title || u.model_id,
      input: u.input_tokens || 0,
      output: u.output_tokens || 0,
      total: (u.input_tokens || 0) + (u.output_tokens || 0),
      duration: u.duration_ms || 0,
      status: u.status,
      timeLabel: u.created_at
        ? new Date(u.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : `#${idx + 1}`,
    }));
  }, [usages, modelMap]);

  const successCount = usages.filter(
    (u) => u.status === "succeeded" || u.status === "success"
  ).length;
  const successRate = usages.length > 0 ? Math.round((successCount / usages.length) * 100) : 100;

  const width = 560;
  const height = 196;
  const padX = 36;
  const padTop = 18;
  const padBottom = 26;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const maxTokens = Math.max(100, ...points.map((p) => p.total));

  const coords = points.map((p, i) => {
    const x =
      points.length === 1
        ? padX + plotW / 2
        : padX + (i / Math.max(1, points.length - 1)) * plotW;
    const yTotal = padTop + plotH - (p.total / maxTokens) * plotH;
    const yInput = padTop + plotH - (p.input / maxTokens) * plotH;
    return { ...p, x, yTotal, yInput };
  });

  const buildSmoothPath = (pts: Array<{ x: number; y: number }>) => {
    if (pts.length === 0) return "";
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const cx = ((pts[i].x + pts[i + 1].x) / 2).toFixed(1);
      d += ` C ${cx} ${pts[i].y.toFixed(1)}, ${cx} ${pts[i + 1].y.toFixed(1)}, ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
    }
    return d;
  };

  const totalLinePath = buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yTotal })));
  const totalAreaPath =
    coords.length > 1
      ? `${totalLinePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";
  const inputLinePath = buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yInput })));

  const hovered = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <SpotlightCard className="p-5 flex flex-col justify-between gap-4 rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/12 border border-[var(--action-primary)]/20 text-[var(--action-primary)] flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-semibold text-[var(--text-primary)]">
              {t("admin.dashboard.chart_throughput_title")}
            </h3>
            <div className="flex items-center gap-3 mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
              <span>{t("admin.dashboard.total_calls")}: <strong className="text-[var(--text-primary)]">{totalCalls}</strong></span>
              <span>{t("admin.dashboard.avg_latency")}: <strong className="text-[var(--text-primary)]">{avgDuration}ms</strong></span>
              <span>{t("admin.dashboard.chart_success_rate")}: <strong className="text-[var(--status-success)]">{successRate}%</strong></span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[var(--action-primary)]" />
            <span>Total</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[var(--status-info)]" />
            <span>{t("admin.dashboard.col_input_tokens")}</span>
          </span>
        </div>
      </div>

      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-[196px] overflow-visible select-none"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="gw-token-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--action-primary)" stopOpacity="0.34" />
              <stop offset="100%" stopColor="var(--action-primary)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal Gridlines */}
          {[0, 0.5, 1].map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const val = Math.round(maxTokens * ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padX}
                  y1={y}
                  x2={width - padX}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray={ratio === 0 ? undefined : "3 4"}
                  strokeWidth="1"
                />
                <text
                  x={padX - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--text-muted)"
                  fontFamily="var(--font-mono-admin)"
                >
                  {points.length > 0 ? val : ratio === 0 ? "0" : ""}
                </text>
              </g>
            );
          })}

          {points.length === 0 ? (
            <g>
              <line
                x1={padX}
                y1={padTop + plotH}
                x2={width - padX}
                y2={padTop + plotH}
                stroke="var(--action-primary)"
                strokeOpacity="0.45"
                strokeWidth="2"
                strokeDasharray="6 4"
              />
              <text
                x={width / 2}
                y={padTop + plotH / 2 + 4}
                textAnchor="middle"
                fontSize="12"
                fill="var(--text-muted)"
              >
                {t("admin.dashboard.chart_throughput_empty")}
              </text>
            </g>
          ) : (
            <>
              {totalAreaPath && <path d={totalAreaPath} fill="url(#gw-token-area)" />}
              {totalLinePath && (
                <path
                  d={totalLinePath}
                  fill="none"
                  stroke="var(--action-primary)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              )}
              {inputLinePath && (
                <path
                  d={inputLinePath}
                  fill="none"
                  stroke="var(--status-info)"
                  strokeWidth="1.6"
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                />
              )}

              {hovered && (
                <line
                  x1={hovered.x}
                  y1={padTop}
                  x2={hovered.x}
                  y2={padTop + plotH}
                  stroke="var(--border-control)"
                  strokeDasharray="3 3"
                />
              )}

              {coords.map((c, i) => {
                const isActive = hoverIdx === i;
                return (
                  <g
                    key={c.id}
                    onMouseEnter={() => setHoverIdx(i)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={c.x - 14}
                      y={padTop}
                      width={28}
                      height={plotH + 14}
                      fill="transparent"
                    />
                    <circle
                      cx={c.x}
                      cy={c.yTotal}
                      r={isActive ? 5 : 3}
                      fill="var(--bg-surface)"
                      stroke="var(--action-primary)"
                      strokeWidth={isActive ? 2.5 : 2}
                    />
                    {(i === 0 || i === coords.length - 1 || i % 4 === 0) && (
                      <text
                        x={c.x}
                        y={height - 6}
                        textAnchor="middle"
                        fontSize="10"
                        fill="var(--text-muted)"
                        fontFamily="var(--font-mono-admin)"
                      >
                        {c.timeLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </>
          )}
        </svg>

        {hovered && (
          <div className="pointer-events-none absolute top-1 right-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-lg px-3 py-2 text-[11px] font-mono tabular-nums space-y-0.5 z-10">
            <div className="font-sans font-semibold text-[var(--text-primary)]">{hovered.model}</div>
            <div className="text-[var(--text-secondary)]">
              In {hovered.input.toLocaleString()} · Out {hovered.output.toLocaleString()} · {hovered.duration}ms
            </div>
          </div>
        )}
      </div>
    </SpotlightCard>
  );
}

interface ChannelDistributionChartProps {
  channels: LlmChannel[];
  providerMap: Map<string, LlmProvider>;
  healthRate: number;
}

const DONUT_COLORS = [
  "var(--action-primary)",
  "var(--status-success)",
  "var(--status-info)",
  "var(--status-warning)",
  "var(--focus-ring)",
];

export function ChannelDistributionChart({
  channels,
  providerMap,
  healthRate,
}: ChannelDistributionChartProps) {
  const { t } = useTranslation();

  const items = useMemo(() => {
    const totalWeight = channels.reduce((acc, ch) => acc + Math.max(1, ch.weight || 1), 0);
    return channels.map((ch, idx) => {
      const prov = providerMap.get(ch.provider_id);
      const w = Math.max(1, ch.weight || 1);
      const share = totalWeight > 0 ? Math.round((w / totalWeight) * 100) : 0;
      const isCooling = ch.breaker_state === "open" || ch.breaker_state === "half_open";
      const color = !ch.enabled
        ? "var(--text-muted)"
        : isCooling
        ? "var(--status-warning)"
        : DONUT_COLORS[idx % DONUT_COLORS.length];
      return {
        id: ch.id,
        label: prov?.title || prov?.code || ch.provider_id,
        code: prov?.code,
        protocol: prov?.protocol,
        weight: ch.weight,
        rpm: ch.rpm,
        share,
        color,
        status: !ch.enabled ? "disabled" : isCooling ? "cooling" : "healthy",
      };
    });
  }, [channels, providerMap]);

  const totalRpm = channels.reduce((acc, ch) => acc + (ch.enabled ? ch.rpm || 0 : 0), 0);

  const size = 136;
  const stroke = 14;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;

  let offsetCursor = 0;
  const segments = items.map((item) => {
    const len = (item.share / 100) * circ;
    const seg = { ...item, len, offset: offsetCursor };
    offsetCursor += len;
    return seg;
  });

  return (
    <SpotlightCard className="p-5 flex flex-col justify-between gap-4 rounded-2xl">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[var(--status-success)]/12 border border-[var(--status-success)]/20 text-[var(--status-success)] flex items-center justify-center shrink-0">
            <GitBranch className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-semibold text-[var(--text-primary)]">
              {t("admin.dashboard.chart_channel_share_title")}
            </h3>
            <p className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] mt-0.5">
              {t("admin.dashboard.chart_total_rpm")}: <strong className="text-[var(--text-primary)]">{totalRpm.toLocaleString()}</strong> req/m
            </p>
          </div>
        </div>
        <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
          {channels.length}
        </Badge>
      </div>

      {channels.length === 0 ? (
        <div className="flex-1 flex items-center justify-center py-10 text-xs text-[var(--text-muted)]">
          {t("admin.dashboard.empty_channels")}
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-center gap-5">
          {/* SVG Donut Ring */}
          <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
              <circle
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke="var(--border-subtle)"
                strokeWidth={stroke}
              />
              {segments.map((seg) => (
                <circle
                  key={seg.id}
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={stroke}
                  strokeLinecap={segments.length === 1 ? "round" : "butt"}
                  strokeDasharray={`${Math.max(0, seg.len - (segments.length > 1 ? 3 : 0))} ${circ}`}
                  strokeDashoffset={-seg.offset}
                  style={{ transition: "stroke-dasharray 450ms ease, stroke-dashoffset 450ms ease" }}
                />
              ))}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-xl font-bold font-mono tabular-nums text-[var(--text-primary)] leading-none">
                {healthRate}%
              </span>
              <span className="text-[10px] text-[var(--text-muted)] mt-1">
                {t("admin.dashboard.health_rate")}
              </span>
            </div>
          </div>

          {/* Channel Capacity Breakdown */}
          <div className="flex-1 w-full space-y-3 min-w-0">
            {items.slice(0, 4).map((item) => (
              <div key={item.id} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <ModelBrandIcon
                      name={item.label}
                      provider={item.code}
                      protocol={item.protocol}
                      size={14}
                      withTile
                      tileClassName="w-6 h-6 rounded-lg"
                    />
                    <span className="font-medium text-[var(--text-primary)] truncate">
                      {item.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px]">
                    <span className="text-[var(--text-muted)]">{item.rpm} rpm</span>
                    <span className="font-semibold text-[var(--text-primary)]">{item.share}%</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{ width: `${item.share}%`, backgroundColor: item.color }}
                    />
                  </div>
                  <StatusBadge
                    status={item.status as "healthy" | "cooling" | "disabled"}
                    label={t(`admin.dashboard.status_${item.status}`)}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </SpotlightCard>
  );
}
