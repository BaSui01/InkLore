import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { UsageUpdatedPayload } from "@inklore/contracts";
import { cn } from "@inklore/ui";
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

function formatDurationLabel(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0.0s";
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m${rem.toString().padStart(2, "0")}s`;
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
  placement = "inline",
  className,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [isRunning]);

  const fallbackAgg = useMemo(() => {
    if (usage || fallbackNodes.length === 0) return null;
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
    if (input === 0 && output === 0 && cost === 0) return null;
    return {
      input_tokens: input,
      output_tokens: output,
      cached_tokens: 0,
      reasoning_tokens: 0,
      cost_micros: cost,
      rounds: modelCount,
    };
  }, [usage, fallbackNodes]);

  const inputTokens = usage?.input_tokens ?? fallbackAgg?.input_tokens ?? 0;
  const outputTokens = usage?.output_tokens ?? fallbackAgg?.output_tokens ?? 0;
  const cachedTokens = usage?.cached_tokens ?? fallbackAgg?.cached_tokens ?? 0;
  const reasoningTokens = usage?.reasoning_tokens ?? fallbackAgg?.reasoning_tokens ?? 0;
  const costMicros = usage?.cost_micros ?? fallbackAgg?.cost_micros ?? 0;
  const rounds = llmRounds > 0 ? llmRounds : fallbackAgg?.rounds ?? (usage ? 1 : 0);

  const createdMs = useMemo(() => {
    if (!runCreatedAt) return null;
    const parsed = Date.parse(runCreatedAt);
    return Number.isFinite(parsed) ? parsed : null;
  }, [runCreatedAt]);

  const elapsedSec = useMemo(() => {
    if (terminalDurationMs != null && terminalDurationMs > 0) {
      return terminalDurationMs / 1000;
    }
    if (isRunning) {
      const start = firstEventOccurredAt ?? createdMs;
      if (start && nowMs > start) {
        return (nowMs - start) / 1000;
      }
      return 0;
    }
    if (
      firstEventOccurredAt &&
      lastEventOccurredAt &&
      lastEventOccurredAt > firstEventOccurredAt
    ) {
      return (lastEventOccurredAt - firstEventOccurredAt) / 1000;
    }
    return 0;
  }, [terminalDurationMs, isRunning, firstEventOccurredAt, lastEventOccurredAt, createdMs, nowMs]);

  const genSpeed = useMemo(() => {
    if (outputTokens <= 0) return null;
    const genWindow =
      firstTextOccurredAt && lastEventOccurredAt && lastEventOccurredAt > firstTextOccurredAt
        ? (lastEventOccurredAt - firstTextOccurredAt) / 1000
        : elapsedSec;
    const denom = genWindow >= 0.2 ? genWindow : elapsedSec;
    if (denom < 0.2) return null;
    return outputTokens / denom;
  }, [outputTokens, firstTextOccurredAt, lastEventOccurredAt, elapsedSec]);

  const ttftMs = useMemo(() => {
    if (
      firstEventOccurredAt &&
      firstTextOccurredAt &&
      firstTextOccurredAt >= firstEventOccurredAt
    ) {
      return firstTextOccurredAt - firstEventOccurredAt;
    }
    return null;
  }, [firstEventOccurredAt, firstTextOccurredAt]);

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

  const isFooter = placement === "composer-footer";

  const breakdownNode = expanded ? (
    <div
      className={cn(
        "space-y-2 border-l border-[var(--border-subtle)]/80 pl-2.5 py-0.5 text-[10.5px]",
        isFooter
          ? "mb-1.5 max-h-48 overflow-y-auto"
          : "ml-1 mt-1.5"
      )}
    >
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 text-[var(--text-secondary)]">
        <div>
          <span className="text-[var(--text-muted)]">输入 Token：</span>
          <span className="text-[var(--text-primary)]">{inputTokens.toLocaleString()}</span>
        </div>
        <div>
          <span className="text-[var(--text-muted)]">输出 Token：</span>
          <span className="text-[var(--text-primary)]">{outputTokens.toLocaleString()}</span>
        </div>
        <div>
          <span className="text-[var(--text-muted)]">缓存命中：</span>
          <span className={cachePct && cachePct > 0 ? "text-[var(--action-primary)]" : "text-[var(--text-primary)]"}>
            {cachedTokens.toLocaleString()}
            {cachePct !== null ? ` (${cachePct}%)` : ""}
          </span>
        </div>
        {reasoningTokens > 0 ? (
          <div>
            <span className="text-[var(--text-muted)]">思考 Token：</span>
            <span className="text-[var(--text-primary)]">{reasoningTokens.toLocaleString()}</span>
          </div>
        ) : null}
        {contextWindow ? (
          <div>
            <span className="text-[var(--text-muted)]">上下文占用：</span>
            <span className="text-[var(--text-primary)]">
              {contextTokens.toLocaleString()} / {formatTokenCount(contextWindow)}
            </span>
          </div>
        ) : null}
        {ttftMs !== null ? (
          <div>
            <span className="text-[var(--text-muted)]">首字延迟：</span>
            <span className="text-[var(--text-primary)]">
              {ttftMs < 1000 ? `${Math.round(ttftMs)}ms` : `${(ttftMs / 1000).toFixed(2)}s`}
            </span>
          </div>
        ) : null}
        {genSpeed !== null ? (
          <div>
            <span className="text-[var(--text-muted)]">输出速度：</span>
            <span className="text-[var(--text-primary)]">{genSpeed.toFixed(1)} tok/s</span>
          </div>
        ) : null}
        {elapsedSec > 0 ? (
          <div>
            <span className="text-[var(--text-muted)]">执行耗时：</span>
            <span className="text-[var(--text-primary)]">{formatDurationLabel(elapsedSec)}</span>
          </div>
        ) : null}
        <div>
          <span className="text-[var(--text-muted)]">轮次 / 步数：</span>
          <span className="text-[var(--text-primary)]">
            {rounds} 轮 · {totalSteps} 步
          </span>
        </div>
        {costMicros > 0 ? (
          <div>
            <span className="text-[var(--text-muted)]">本次花费：</span>
            <span className="text-[var(--text-primary)]">
              {formatCnyFromMicros(costMicros)}
              {maxBudgetMicros && maxBudgetMicros > 0
                ? ` / 上限 ${formatCnyFromMicros(maxBudgetMicros)}`
                : ""}
            </span>
          </div>
        ) : null}
      </div>

      {usageRounds.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[10px] font-sans font-semibold text-[var(--text-muted)]">
            分轮次用量明细 ({usageRounds.length})
          </div>
          <div className="space-y-0.5">
            {usageRounds.map((round, idx) => {
              const rCache =
                round.input_tokens > 0 && round.cached_tokens != null
                  ? Math.round((round.cached_tokens / round.input_tokens) * 100)
                  : 0;
              return (
                <div
                  key={`${round.node_id ?? "r"}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-x-2 text-[10px] text-[var(--text-secondary)]"
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="text-[var(--text-muted)]">#{idx + 1}</span>
                    {round.model_used ? (
                      <span className="truncate max-w-[140px] text-[var(--text-primary)]">
                        {round.model_used}
                      </span>
                    ) : null}
                    {round.node_key ? (
                      <span className="truncate max-w-[110px] text-[var(--text-muted)]">
                        · {round.node_key}
                      </span>
                    ) : null}
                  </span>
                  <span className="inline-flex items-center gap-2 shrink-0">
                    <span>
                      ↑{formatTokenCount(round.input_tokens)} ↓{formatTokenCount(round.output_tokens)}
                    </span>
                    <span className={rCache > 0 ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"}>
                      缓存 {rCache}%
                    </span>
                    <span>{formatCnyFromMicros(round.cost_micros)}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  ) : null;

  return (
    <div
      className={cn(
        isFooter
          ? "border-t border-[var(--border-subtle)]/65 bg-[var(--bg-canvas)]/45 px-2.5 py-1 text-[10.5px] font-mono tabular-nums text-[var(--text-muted)]"
          : "mt-2 border-t border-[var(--border-subtle)]/55 pt-1.5 text-[10.5px] font-mono tabular-nums text-[var(--text-muted)]",
        className
      )}
    >
      {isFooter ? breakdownNode : null}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="group/tel flex w-full flex-wrap items-center justify-between gap-x-2.5 gap-y-1 rounded py-0.5 text-left transition-colors hover:text-[var(--text-secondary)] cursor-pointer"
        title="点击查看或收起轮次用量明细"
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
          {contextPct !== null ? (
            <span className="inline-flex items-center gap-1" title={`当前上下文 ${contextTokens.toLocaleString()} / ${contextWindow!.toLocaleString()}`}>
              <ContextRing pct={contextPct} />
              <span>
                上下文 {formatTokenCount(contextTokens)}/{formatTokenCount(contextWindow!)} (
                {contextPct < 1 ? contextPct.toFixed(1) : Math.round(contextPct)}%)
              </span>
            </span>
          ) : contextTokens > 0 ? (
            <span>上下文 {formatTokenCount(contextTokens)}</span>
          ) : null}

          {cachePct !== null ? (
            <span
              className={cn(
                "inline-flex items-center gap-1",
                cachePct > 0 ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"
              )}
              title={`缓存命中 ${cachedTokens.toLocaleString()} / 输入 ${inputTokens.toLocaleString()} tokens`}
            >
              <span>· 缓存 {cachePct}%</span>
            </span>
          ) : null}

          {inputTokens > 0 || outputTokens > 0 ? (
            <span title={`输入 ${inputTokens.toLocaleString()} · 输出 ${outputTokens.toLocaleString()}`}>
              · ↑{formatTokenCount(Math.round(animatedInput))} ↓
              {formatTokenCount(Math.round(animatedOutput))}
            </span>
          ) : null}

          {genSpeed !== null ? (
            <span title="平均输出吞吐速率">· {genSpeed.toFixed(1)} tok/s</span>
          ) : isRunning && streamChars > 0 ? (
            <span className="text-[var(--accent-gold-text)]">· 生成中</span>
          ) : null}

          {elapsedSec > 0 ? (
            <span title="运行总耗时">· {formatDurationLabel(elapsedSec)}</span>
          ) : null}

          {rounds > 0 || totalSteps > 0 ? (
            <span title="LLM 调用轮次与工具步数">
              · {rounds > 0 ? `${rounds} 轮` : ""}
              {rounds > 0 && totalSteps > 0 ? " · " : ""}
              {totalSteps > 0 ? `${totalSteps} 步` : ""}
            </span>
          ) : null}

          {costMicros > 0 ? (
            <span className="text-[var(--text-secondary)]" title="实时折算费用">
              · {formatCnyFromMicros(Math.round(animatedCost))}
              {usage?.estimated ? " (预估)" : ""}
              {budgetPct !== null ? ` (${budgetPct.toFixed(0)}%)` : ""}
            </span>
          ) : null}
        </span>

        <ChevronRight
          size={11}
          aria-hidden="true"
          className={cn(
            "shrink-0 text-[var(--text-muted)]/75 transition-transform duration-150 group-hover/tel:text-[var(--text-secondary)]",
            isFooter ? (expanded ? "-rotate-90" : "rotate-0") : expanded && "rotate-90"
          )}
        />
      </button>

      {!isFooter ? breakdownNode : null}
    </div>
  );
};
