import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ChevronUp, Clock, Gauge, Layers, Zap } from "lucide-react";
import type { UsageUpdatedPayload } from "@inklore/contracts";
import { cn, ModelBrandIcon } from "@inklore/ui";
import { formatCnyFromMicros } from "../../../api/llm";
import { formatTokenCount } from "../utils/modelSpecs";

export interface TelemetryNodeFallback {
  input_tokens?: number;
  output_tokens?: number;
  cost_micros?: number;
  model_used?: string | null;
}

export interface RunTelemetryStripProps {
  usage: UsageUpdatedPayload | null | undefined;
  usageRounds?: UsageUpdatedPayload[];
  llmRounds?: number;
  latestInputTokens?: number;
  totalSteps: number;
  contextWindow?: number;
  isRunning: boolean;
  streamChars?: number;
  firstEventOccurredAt?: number | null;
  firstTextOccurredAt?: number | null;
  lastEventOccurredAt?: number | null;
  terminalDurationMs?: number | null;
  runCreatedAt?: string | null;
  maxBudgetMicros?: number | null;
  fallbackNodes?: TelemetryNodeFallback[];
  resolveModelLabel?: (modelUsed?: string | null) => string | undefined;
  resolveNodeLabel?: (nodeKey?: string | null) => string | undefined;
  placement?: "inline" | "composer-footer";
  className?: string;
}

/** Smoothly animate numeric counters via requestAnimationFrame without re-rendering when idle. */
function useAnimatedNumber(target: number, durationMs = 260): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    const startVal = currentRef.current;
    if (startVal === target || !Number.isFinite(target)) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    let rafId = 0;
    const started = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - started) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = startVal + (target - startVal) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(step);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return display;
}

export function formatDurationLabel(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0.0s";
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m${rem.toString().padStart(2, "0")}s`;
}

export interface ComputedTelemetryStats {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  costMicros: number;
  rounds: number;
  elapsedSec: number;
  genSpeed: number | null;
  ttftMs: number | null;
}

export function computeRunTelemetryStats(params: {
  usage: UsageUpdatedPayload | null | undefined;
  llmRounds?: number;
  fallbackNodes?: TelemetryNodeFallback[];
  isRunning?: boolean;
  firstEventOccurredAt?: number | null;
  firstTextOccurredAt?: number | null;
  lastEventOccurredAt?: number | null;
  terminalDurationMs?: number | null;
  runCreatedAt?: string | null;
  nowMs?: number;
}): ComputedTelemetryStats {
  const {
    usage,
    llmRounds = 0,
    fallbackNodes = [],
    isRunning = false,
    firstEventOccurredAt,
    firstTextOccurredAt,
    lastEventOccurredAt,
    terminalDurationMs,
    runCreatedAt,
    nowMs = Date.now(),
  } = params;

  let fallbackAgg: {
    input_tokens: number;
    output_tokens: number;
    cost_micros: number;
    rounds: number;
  } | null = null;

  if (!usage && fallbackNodes.length > 0) {
    let input = 0;
    let output = 0;
    let cost = 0;
    let modelCount = 0;
    for (const n of fallbackNodes) {
      input += n.input_tokens ?? 0;
      output += n.output_tokens ?? 0;
      cost += n.cost_micros ?? 0;
      if ((n.input_tokens ?? 0) + (n.output_tokens ?? 0) > 0 || n.model_used) {
        modelCount += 1;
      }
    }
    if (input > 0 || output > 0 || cost > 0) {
      fallbackAgg = { input_tokens: input, output_tokens: output, cost_micros: cost, rounds: modelCount };
    }
  }

  const inputTokens = usage?.input_tokens ?? fallbackAgg?.input_tokens ?? 0;
  const outputTokens = usage?.output_tokens ?? fallbackAgg?.output_tokens ?? 0;
  const cachedTokens = usage?.cached_tokens ?? 0;
  const reasoningTokens = usage?.reasoning_tokens ?? 0;
  const costMicros = usage?.cost_micros ?? fallbackAgg?.cost_micros ?? 0;
  const rounds = llmRounds > 0 ? llmRounds : fallbackAgg?.rounds ?? (usage ? 1 : 0);

  const parsedCreatedMs = runCreatedAt ? Date.parse(runCreatedAt) : NaN;
  const createdMs = Number.isFinite(parsedCreatedMs) ? parsedCreatedMs : null;

  let elapsedSec = 0;
  if (terminalDurationMs != null && terminalDurationMs > 0) {
    elapsedSec = terminalDurationMs / 1000;
  } else if (isRunning) {
    const start = firstEventOccurredAt ?? createdMs;
    if (start && nowMs > start) elapsedSec = (nowMs - start) / 1000;
  } else if (firstEventOccurredAt && lastEventOccurredAt && lastEventOccurredAt > firstEventOccurredAt) {
    elapsedSec = (lastEventOccurredAt - firstEventOccurredAt) / 1000;
  }

  let genSpeed: number | null = null;
  if (outputTokens > 0) {
    const genWindow =
      firstTextOccurredAt && lastEventOccurredAt && lastEventOccurredAt > firstTextOccurredAt
        ? (lastEventOccurredAt - firstTextOccurredAt) / 1000
        : elapsedSec;
    const denom = genWindow >= 0.2 ? genWindow : elapsedSec;
    if (denom >= 0.2) genSpeed = outputTokens / denom;
  }

  const ttftMs =
    firstEventOccurredAt && firstTextOccurredAt && firstTextOccurredAt >= firstEventOccurredAt
      ? firstTextOccurredAt - firstEventOccurredAt
      : null;

  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    costMicros,
    rounds,
    elapsedSec,
    genSpeed,
    ttftMs,
  };
}

function ContextRing({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 5.2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  const strokeColor =
    clamped >= 90
      ? "var(--status-danger)"
      : clamped >= 70
        ? "var(--status-warning)"
        : "var(--action-primary)";

  return (
    <svg width="14" height="14" viewBox="0 0 14 14" className="shrink-0 -rotate-90" aria-hidden="true">
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="var(--border-subtle)"
        strokeWidth="1.8"
      />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        style={{ transition: "stroke-dashoffset 240ms ease, stroke 200ms ease" }}
      />
    </svg>
  );
}

export const RunTelemetryStrip: React.FC<RunTelemetryStripProps> = ({
  usage,
  usageRounds = [],
  llmRounds = 0,
  latestInputTokens = 0,
  totalSteps,
  contextWindow,
  isRunning,
  streamChars = 0,
  firstEventOccurredAt,
  firstTextOccurredAt,
  lastEventOccurredAt,
  terminalDurationMs,
  runCreatedAt,
  maxBudgetMicros,
  fallbackNodes = [],
  resolveModelLabel,
  resolveNodeLabel,
  placement = "inline",
  className,
}) => {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const containerRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isFooter = placement === "composer-footer";
  const expanded = isFooter ? pinned || hovered : pinned;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  const handleMouseEnter = useCallback(() => {
    if (!isFooter) return;
    clearCloseTimer();
    setHovered(true);
  }, [isFooter, clearCloseTimer]);

  const handleMouseLeave = useCallback(() => {
    if (!isFooter) return;
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      closeTimerRef.current = null;
    }, 180);
  }, [isFooter, clearCloseTimer]);

  useEffect(() => {
    if (!isFooter || !expanded) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPinned(false);
        setHovered(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setHovered(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [isFooter, expanded]);

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [isRunning]);

  const stats = useMemo(
    () =>
      computeRunTelemetryStats({
        usage,
        llmRounds,
        fallbackNodes,
        isRunning,
        firstEventOccurredAt,
        firstTextOccurredAt,
        lastEventOccurredAt,
        terminalDurationMs,
        runCreatedAt,
        nowMs,
      }),
    [
      usage,
      llmRounds,
      fallbackNodes,
      isRunning,
      firstEventOccurredAt,
      firstTextOccurredAt,
      lastEventOccurredAt,
      terminalDurationMs,
      runCreatedAt,
      nowMs,
    ]
  );

  const {
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    costMicros,
    rounds,
    elapsedSec,
    genSpeed,
    ttftMs,
  } = stats;

  const contextTokens = latestInputTokens > 0 ? latestInputTokens : inputTokens;
  const contextPct =
    contextWindow && contextWindow > 0 && contextTokens > 0
      ? Math.min(100, (contextTokens / contextWindow) * 100)
      : null;
  const cachePct =
    inputTokens > 0 ? Math.min(100, Math.round((cachedTokens / inputTokens) * 100)) : null;
  const budgetPct =
    maxBudgetMicros && maxBudgetMicros > 0 && costMicros > 0
      ? Math.min(999, (costMicros / maxBudgetMicros) * 100)
      : null;

  const animatedInput = useAnimatedNumber(inputTokens);
  const animatedOutput = useAnimatedNumber(outputTokens);
  const animatedCost = useAnimatedNumber(costMicros);

  const hasAnyData =
    isRunning ||
    inputTokens > 0 ||
    outputTokens > 0 ||
    costMicros > 0 ||
    rounds > 0 ||
    totalSteps > 0;

  if (!hasAnyData) return null;

  const contextPctBarWidth = contextPct !== null ? Math.max(contextPct > 0 ? 1.5 : 0, Math.min(100, contextPct)) : 0;
  const contextFillColor =
    contextPct !== null && contextPct >= 90
      ? "bg-[var(--status-danger)]"
      : contextPct !== null && contextPct >= 70
        ? "bg-[var(--status-warning)]"
        : "bg-[var(--action-primary)]";

  const breakdownCard = expanded ? (
    <div
      role={isFooter ? "dialog" : undefined}
      aria-label={isFooter ? "运行用量明细" : undefined}
      className={cn(
        "space-y-2.5 text-[10.5px]",
        isFooter
          ? "max-h-72 overflow-y-auto rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/96 p-3 shadow-[0_16px_40px_-10px_rgba(20,25,21,0.24)] backdrop-blur-xl"
          : "ml-1 mt-2 border-l border-[var(--border-subtle)]/80 pl-2.5 py-0.5"
      )}
    >
      {contextWindow && contextPct !== null ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="font-sans font-semibold text-[var(--text-muted)]">上下文窗口占用</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {contextTokens.toLocaleString()} / {contextWindow.toLocaleString()} (
              {contextPct < 1 ? contextPct.toFixed(1) : Math.round(contextPct)}%)
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]/65">
            <div
              className={cn("h-full rounded-full transition-all duration-300", contextFillColor)}
              style={{ width: `${contextPctBarWidth}%` }}
            />
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
        <div className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-2 py-1">
          <div className="text-[9.5px] font-sans text-[var(--text-muted)]">输入 / 输出 Token</div>
          <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
            ↑{inputTokens.toLocaleString()} · ↓{outputTokens.toLocaleString()}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-2 py-1">
          <div className="text-[9.5px] font-sans text-[var(--text-muted)]">缓存命中率</div>
          <div
            className={cn(
              "mt-0.5 font-mono text-[11px] font-semibold whitespace-nowrap",
              cachePct && cachePct > 0 ? "text-[var(--action-primary)]" : "text-[var(--text-primary)]"
            )}
          >
            {cachedTokens.toLocaleString()}
            {cachePct !== null ? ` (${cachePct}%)` : ""}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-2 py-1">
          <div className="text-[9.5px] font-sans text-[var(--text-muted)]">吞吐速率 · 首字延迟</div>
          <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
            {genSpeed !== null ? `${genSpeed.toFixed(1)} tok/s` : "—"}
            {ttftMs !== null
              ? ` · ${ttftMs < 1000 ? `${Math.round(ttftMs)}ms` : `${(ttftMs / 1000).toFixed(2)}s`}`
              : ""}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-2 py-1">
          <div className="text-[9.5px] font-sans text-[var(--text-muted)]">调用轮次 · 工具步数</div>
          <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
            {rounds} 轮 · {totalSteps} 步{elapsedSec > 0 ? ` · ${formatDurationLabel(elapsedSec)}` : ""}
          </div>
        </div>
        {reasoningTokens > 0 ? (
          <div className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-2 py-1">
            <div className="text-[9.5px] font-sans text-[var(--text-muted)]">深度思考 Token</div>
            <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
              {reasoningTokens.toLocaleString()}
            </div>
          </div>
        ) : null}
        {costMicros > 0 ? (
          <div className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-2 py-1">
            <div className="text-[9.5px] font-sans text-[var(--text-muted)]">本次实际花费</div>
            <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
              {formatCnyFromMicros(costMicros)}
              {maxBudgetMicros && maxBudgetMicros > 0
                ? ` / ${formatCnyFromMicros(maxBudgetMicros)}`
                : ""}
            </div>
          </div>
        ) : null}
      </div>

      {(() => {
        const visibleRounds = usageRounds.filter(
          (r) => (r.input_tokens ?? 0) > 0 || (r.output_tokens ?? 0) > 0 || (r.cost_micros ?? 0) > 0
        );
        if (visibleRounds.length === 0) return null;
        return (
          <div className="space-y-1 pt-0.5">
            <div className="text-[10px] font-sans font-semibold text-[var(--text-muted)]">
              分轮次用量明细 ({visibleRounds.length})
            </div>
            <div className="space-y-1">
              {visibleRounds.map((round, idx) => {
                const rCache =
                  round.input_tokens > 0 && round.cached_tokens != null
                    ? Math.round((round.cached_tokens / round.input_tokens) * 100)
                    : 0;
                const modelLabel =
                  resolveModelLabel?.(round.model_used) ??
                  (round.model_used && !/^[0-9a-f]{8}-/i.test(round.model_used)
                    ? round.model_used
                    : undefined);
                const nodeLabel = resolveNodeLabel?.(round.node_key) ?? round.node_key;
                return (
                  <div
                    key={`${round.node_id ?? "r"}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded-md bg-[var(--bg-surface)]/65 px-2 py-1 text-[10px] text-[var(--text-secondary)]"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <span className="font-mono font-semibold text-[var(--text-muted)]">#{idx + 1}</span>
                      {modelLabel ? (
                        <span className="inline-flex items-center gap-1 truncate max-w-[140px] font-sans font-medium text-[var(--text-primary)]">
                          <ModelBrandIcon name={modelLabel} size={11} />
                          <span className="truncate">{modelLabel}</span>
                        </span>
                      ) : null}
                      {nodeLabel ? (
                        <span className="truncate max-w-[140px] rounded bg-[var(--bg-canvas)] px-1.5 py-px font-sans text-[9.5px] font-medium text-[var(--text-secondary)]">
                          {nodeLabel}
                        </span>
                      ) : null}
                    </span>
                    <span className="inline-flex items-center gap-2 shrink-0 font-mono tabular-nums">
                      <span>
                        ↑{formatTokenCount(round.input_tokens)} ↓{formatTokenCount(round.output_tokens)}
                      </span>
                      <span className={rCache > 0 ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"}>
                        缓存 {rCache}%
                      </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatCnyFromMicros(round.cost_micros)}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}
    </div>
  ) : null;

  const breakdownNode =
    breakdownCard && isFooter ? (
      <div className="absolute bottom-full inset-x-0 z-40 pb-2">{breakdownCard}</div>
    ) : (
      breakdownCard
    );

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={cn(
        isFooter
          ? "relative rounded-b-2xl border-t border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-3 py-1.5 text-[10.5px] font-mono tabular-nums text-[var(--text-muted)]"
          : "mt-2 border-t border-[var(--border-subtle)]/55 pt-1.5 text-[10.5px] font-mono tabular-nums text-[var(--text-muted)]",
        className
      )}
    >
      {isFooter ? breakdownNode : null}
      <button
        type="button"
        onClick={() => {
          clearCloseTimer();
          if (isFooter) {
            if (pinned) {
              setPinned(false);
              setHovered(false);
            } else {
              setPinned(true);
            }
          } else {
            setPinned((v) => !v);
          }
        }}
        aria-expanded={expanded}
        className="group/tel flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md text-left transition-colors hover:text-[var(--text-secondary)] cursor-pointer"
        title={isFooter ? "悬停或点击查看轮次用量明细" : "点击查看或收起轮次用量明细"}
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
          {contextPct !== null ? (
            <span
              className="inline-flex items-center gap-1"
              title={`当前上下文 ${contextTokens.toLocaleString()} / ${contextWindow!.toLocaleString()}`}
            >
              <ContextRing pct={contextPct} />
              <span className="text-[var(--text-secondary)]">
                {formatTokenCount(contextTokens)}/{formatTokenCount(contextWindow!)}
              </span>
              <span
                className={cn(
                  "rounded px-1 py-px text-[9.5px] font-semibold",
                  contextPct >= 90
                    ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                    : contextPct >= 70
                      ? "bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
                      : "bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                )}
              >
                {contextPct < 1 ? contextPct.toFixed(1) : Math.round(contextPct)}%
              </span>
            </span>
          ) : contextTokens > 0 ? (
            <span className="text-[var(--text-secondary)]">上下文 {formatTokenCount(contextTokens)}</span>
          ) : null}

          {cachePct !== null ? (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 rounded px-1 py-px text-[9.5px]",
                cachePct > 0
                  ? "bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                  : "text-[var(--text-muted)]"
              )}
              title={`缓存命中 ${cachedTokens.toLocaleString()} / 输入 ${inputTokens.toLocaleString()} tokens`}
            >
              <Zap size={9.5} aria-hidden="true" />
              <span>缓存 {cachePct}%</span>
            </span>
          ) : null}

          {inputTokens > 0 || outputTokens > 0 ? (
            <span
              className="hidden sm:inline-block h-2.5 w-px bg-[var(--border-subtle)]/90"
              aria-hidden="true"
            />
          ) : null}

          {inputTokens > 0 || outputTokens > 0 ? (
            <span
              className="inline-flex items-center gap-1 text-[var(--text-secondary)]"
              title={`输入 ${inputTokens.toLocaleString()} · 输出 ${outputTokens.toLocaleString()}`}
            >
              <span>↑{formatTokenCount(Math.round(animatedInput))}</span>
              <span>↓{formatTokenCount(Math.round(animatedOutput))}</span>
            </span>
          ) : null}

          {genSpeed !== null ? (
            <span
              className="inline-flex items-center gap-0.5 text-[var(--text-secondary)]"
              title="平均输出吞吐速率"
            >
              <Gauge size={10} className="text-[var(--text-muted)]" aria-hidden="true" />
              <span>{genSpeed.toFixed(1)} tok/s</span>
            </span>
          ) : isRunning ? (
            <span className="inline-flex items-center gap-1 text-[var(--accent-gold-text)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-gold)] animate-pulse" />
              <span>{streamChars > 0 ? "生成中" : "执行中"}</span>
            </span>
          ) : null}

          {elapsedSec > 0 ? (
            <span className="inline-flex items-center gap-0.5" title="运行总耗时">
              <Clock size={9.5} aria-hidden="true" />
              <span>{formatDurationLabel(elapsedSec)}</span>
            </span>
          ) : null}

          {rounds > 0 || totalSteps > 0 ? (
            <span className="inline-flex items-center gap-0.5" title="LLM 调用轮次与工具步数">
              <Layers size={9.5} aria-hidden="true" />
              <span>
                {rounds > 0 ? `${rounds}轮` : ""}
                {rounds > 0 && totalSteps > 0 ? "·" : ""}
                {totalSteps > 0 ? `${totalSteps}步` : ""}
              </span>
            </span>
          ) : null}
        </span>

        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
          {costMicros > 0 ? (
            <span
              className="rounded-md border border-[var(--border-subtle)]/85 bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]"
              title="实时折算费用"
            >
              {formatCnyFromMicros(Math.round(animatedCost))}
              {usage?.estimated ? "~" : ""}
              {budgetPct !== null ? ` (${budgetPct.toFixed(0)}%)` : ""}
            </span>
          ) : null}
          {isFooter ? (
            <ChevronUp
              size={12}
              aria-hidden="true"
              className={cn(
                "shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover/tel:text-[var(--text-secondary)]",
                expanded && "rotate-180"
              )}
            />
          ) : (
            <ChevronRight
              size={11}
              aria-hidden="true"
              className={cn(
                "shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover/tel:text-[var(--text-secondary)]",
                expanded && "rotate-90"
              )}
            />
          )}
        </span>
      </button>

      {!isFooter ? breakdownNode : null}
    </div>
  );
};
