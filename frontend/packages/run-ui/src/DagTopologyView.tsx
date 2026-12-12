import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@inklore/ui";

export interface DagTopologyNodeInput {
  id: string;
  key: string;
  title: string;
  dependsOn: string[];
  stageOverride?: number;
  status?: "pending" | "ready" | "queued" | "running" | "retry_wait" | "waiting_approval" | "waiting_clarification" | "succeeded" | "completed" | "failed" | "cancelled" | "skipped" | string;
  selected?: boolean;
  disabled?: boolean;
  tooltip?: string;
  leadingIcon?: React.ReactNode;
  statusIcon?: React.ReactNode;
  footerLeft?: React.ReactNode;
  footerRight?: React.ReactNode;
}

interface PositionedEdge {
  id: string;
  d: string;
  active: boolean;
  done: boolean;
  failed: boolean;
}

export interface DagTopologyViewProps {
  title?: string;
  subtitle?: string;
  nodes: DagTopologyNodeInput[];
  stageLabel?: (stageNumber: number) => string;
  onNodeClick?: (nodeId: string) => void;
  className?: string;
}

function computeStageColumns(nodes: DagTopologyNodeInput[]): DagTopologyNodeInput[][] {
  if (nodes.length === 0) return [];
  const byId = new Map<string, DagTopologyNodeInput>();
  for (const n of nodes) byId.set(n.id, n);

  const depthMap = new Map<string, number>();
  const visiting = new Set<string>();

  const getDepth = (node: DagTopologyNodeInput): number => {
    if (typeof node.stageOverride === "number" && Number.isFinite(node.stageOverride)) {
      return Math.max(0, node.stageOverride);
    }
    const cached = depthMap.get(node.id);
    if (cached !== undefined) return cached;
    if (visiting.has(node.id)) return 0;
    visiting.add(node.id);

    let maxParent = -1;
    for (const depId of node.dependsOn) {
      const parent = byId.get(depId);
      if (parent) {
        maxParent = Math.max(maxParent, getDepth(parent));
      }
    }
    visiting.delete(node.id);
    const stage = maxParent + 1;
    depthMap.set(node.id, stage);
    return stage;
  };

  const columns = new Map<number, DagTopologyNodeInput[]>();
  for (const n of nodes) {
    const stage = getDepth(n);
    const list = columns.get(stage) ?? [];
    list.push(n);
    columns.set(stage, list);
  }

  return Array.from(columns.keys())
    .sort((a, b) => a - b)
    .map((k) => columns.get(k)!);
}

export const DagTopologyView: React.FC<DagTopologyViewProps> = ({
  title,
  subtitle,
  nodes,
  stageLabel = (idx) => `Stage ${idx}`,
  onNodeClick,
  className,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const [edges, setEdges] = useState<PositionedEdge[]>([]);
  const [svgBox, setSvgBox] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const columns = useMemo(() => computeStageColumns(nodes), [nodes]);

  const measureEdges = useCallback(() => {
    const root = containerRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    if (rootRect.width === 0 || rootRect.height === 0) return;

    const statusById = new Map<string, string>();
    for (const item of nodes) statusById.set(item.id, item.status ?? "");

    const nextEdges: PositionedEdge[] = [];
    for (const item of nodes) {
      const targetEl = nodeRefs.current.get(item.id);
      if (!targetEl) continue;
      const tRect = targetEl.getBoundingClientRect();
      const tx = tRect.left - rootRect.left + root.scrollLeft;
      const ty = tRect.top - rootRect.top + tRect.height / 2 + root.scrollTop;

      for (const depId of item.dependsOn) {
        const sourceEl = nodeRefs.current.get(depId);
        if (!sourceEl) continue;
        const sRect = sourceEl.getBoundingClientRect();
        const sx = sRect.right - rootRect.left + root.scrollLeft;
        const sy = sRect.top - rootRect.top + sRect.height / 2 + root.scrollTop;
        const dx = Math.max(16, (tx - sx) * 0.5);
        const d = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`;
        const targetStatus = item.status ?? "";
        const sourceStatus = statusById.get(depId) ?? "";
        nextEdges.push({
          id: `${depId}->${item.id}`,
          d,
          active:
            targetStatus === "running" ||
            targetStatus === "retry_wait" ||
            targetStatus === "waiting_approval" ||
            targetStatus === "waiting_clarification",
          done:
            (targetStatus === "succeeded" || targetStatus === "completed") &&
            (sourceStatus === "succeeded" || sourceStatus === "completed"),
          failed: targetStatus === "failed" || targetStatus === "cancelled",
        });
      }
    }

    setSvgBox({ width: root.scrollWidth, height: root.scrollHeight });
    setEdges(nextEdges);
  }, [nodes]);

  useLayoutEffect(() => {
    measureEdges();
    if (typeof ResizeObserver === "undefined" || !containerRef.current) return;
    const observer = new ResizeObserver(() => measureEdges());
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [measureEdges]);

  if (columns.length === 0) return null;

  return (
    <section
      aria-label={title}
      className={cn(
        "rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5",
        className
      )}
    >
      {(title || subtitle) && (
        <div className="mb-2 flex items-center justify-between gap-2 px-0.5 text-[11px]">
          {title ? <span className="font-semibold text-[var(--text-secondary)]">{title}</span> : <span />}
          {subtitle ? (
            <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
              {subtitle}
            </span>
          ) : null}
        </div>
      )}

      <div ref={containerRef} className="relative flex items-start gap-6 overflow-x-auto px-1 py-1.5">
        {svgBox.width > 0 && svgBox.height > 0 && edges.length > 0 ? (
          <svg
            aria-hidden="true"
            width={svgBox.width}
            height={svgBox.height}
            className="pointer-events-none absolute inset-0"
          >
            {edges.map((edge) => (
              <path
                key={edge.id}
                d={edge.d}
                fill="none"
                strokeWidth={1.6}
                strokeDasharray={edge.active ? "4 3" : undefined}
                className={cn(
                  "transition-colors duration-200",
                  edge.failed
                    ? "stroke-[var(--status-danger)]/60"
                    : edge.active
                      ? "stroke-[var(--action-primary)]"
                      : edge.done
                        ? "stroke-[var(--status-success)]/65"
                        : "stroke-[var(--border-decorative)]"
                )}
              />
            ))}
          </svg>
        ) : null}

        {columns.map((stageNodes, stageIdx) => (
          <div key={stageIdx} className="relative z-10 flex shrink-0 flex-col gap-2">
            <span className="text-[10px] font-medium text-[var(--text-muted)]">
              {stageLabel(stageIdx + 1)}
            </span>
            <div className="flex flex-col gap-2">
              {stageNodes.map((node) => {
                const isRunning =
                  node.status === "running" ||
                  node.status === "retry_wait" ||
                  node.status === "queued";
                const isFail = node.status === "failed" || node.status === "cancelled";
                const isWarn =
                  node.status === "waiting_approval" || node.status === "waiting_clarification";
                const interactive = Boolean(onNodeClick && !node.disabled);

                return (
                  <button
                    key={node.id}
                    ref={(el) => {
                      nodeRefs.current.set(node.id, el);
                    }}
                    type="button"
                    disabled={!interactive}
                    onClick={() => interactive && onNodeClick?.(node.id)}
                    title={node.tooltip || node.title}
                    className={cn(
                      "flex min-w-[146px] max-w-[196px] flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition-all",
                      interactive
                        ? "cursor-pointer hover:border-[var(--action-primary)]/50"
                        : "cursor-default",
                      node.selected
                        ? "border-[var(--action-primary)] bg-[var(--bg-surface)] shadow-sm"
                        : isRunning
                          ? "border-[var(--action-primary)]/45 bg-[var(--bg-surface)]"
                          : isFail
                            ? "border-[var(--status-danger)]/45 bg-[var(--status-danger-bg)]/55"
                            : isWarn
                              ? "border-[var(--status-warning)]/45 bg-[var(--status-warning-bg)]/55"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/88"
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {node.leadingIcon}
                        <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                          {node.title}
                        </span>
                      </span>
                      {node.statusIcon ? <span className="shrink-0">{node.statusIcon}</span> : null}
                    </div>

                    {(node.footerLeft || node.footerRight) ? (
                      <div className="flex items-center justify-between gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                        <span className="min-w-0 truncate">{node.footerLeft}</span>
                        {node.footerRight ? <span className="shrink-0">{node.footerRight}</span> : null}
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
