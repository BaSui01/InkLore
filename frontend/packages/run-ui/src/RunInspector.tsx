/**
 * @inklore/run-ui - 智能体运行检查器 (RunInspector)
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.5
 * 
 * 核心契约与红线：
 * 1. Props 采用严格判别联合：mode="owner" (创作者) vs mode="redacted-summary" (管理端审计)。
 * 2. 管理端仅接收脱敏元数据（node_count, duration_ms, cost_micros, error_code），绝不传递作者完整正文/节点细节。
 * 3. 创作者端呈现节点状态机、思考摘要、逐字增量正文与审批流。
 * 4. 纯净排版与零 Emoji 铁律。
 */

import React, { useState } from "react";
import {
  AgentRun,
  UsageUpdatedPayload,
  NodeUpdatedPayload,
} from "@inklore/contracts";
import {
  useTranslation,
  ModelIcon as Cpu,
  TerminalIcon as Terminal,
  StatusSuccessIcon,
  StatusDangerIcon,
  StatusWarningIcon,
  ActionRefreshIcon,
} from "@inklore/i18n";
import { Button, CopyButton, cn } from "@inklore/ui";

export interface OwnerRunInspectorProps {
  mode: "owner";
  runId: string;
  status: AgentRun["status"];
  textBuffer: string;
  reasoningSummary: string;
  nodes: NodeUpdatedPayload[];
  usage: UsageUpdatedPayload | null;
  onCancel?: () => void;
}

export interface AdminRunInspectorProps {
  mode: "redacted-summary";
  runId: string;
  taskKind: string;
  status: string;
  nodeCount: number;
  durationMs: number;
  costMicros?: number | null;
  errorCode?: string;
  onRefresh?: () => void;
}

export type RunInspectorProps = OwnerRunInspectorProps | AdminRunInspectorProps;

function getStatusBadgeClass(status: string): string {
  switch (status) {
    case "succeeded":
    case "completed":
      return "bg-[var(--status-success)]/15 text-[var(--status-success)] border-[var(--status-success)]/30";
    case "failed":
      return "bg-[var(--status-danger)]/15 text-[var(--status-danger)] border-[var(--status-danger)]/30";
    case "waiting_approval":
    case "waiting_clarification":
    case "retry_wait":
      return "bg-[var(--status-warning)]/15 text-[var(--status-warning)] border-[var(--status-warning)]/30";
    case "running":
      return "bg-[var(--action-primary)]/15 text-[var(--action-primary)] border-[var(--action-primary)]/30";
    default:
      return "bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-decorative)]";
  }
}

export function RunInspector(props: RunInspectorProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<"text" | "reasoning" | "nodes">("text");

  // 管理端脱敏展示模式
  if (props.mode === "redacted-summary") {
    return (
      <div className="run-inspector-admin rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-4 text-[var(--text-primary)] break-words">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Cpu size={18} className="text-[var(--action-primary)] shrink-0" />
            <span className="font-semibold text-sm">{t("agentAudit.title")}</span>
            <span className="font-mono text-xs text-[var(--text-muted)] break-all tabular-nums">
              {props.runId}
            </span>
            <CopyButton
              text={props.runId}
              size="icon"
              variant="ghost"
              className="h-7 w-7"
            />
          </div>

          {props.onRefresh && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              icon={<ActionRefreshIcon size={13} />}
              onClick={props.onRefresh}
              className="h-7 px-2.5 text-xs"
            >
              {t("common.refresh")}
            </Button>
          )}
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3 text-xs sm:text-[13px]">
          <div className="space-y-0.5">
            <span className="text-[var(--text-muted)] block text-[11px]">{t("agentAudit.taskKind")}</span>
            <span className="font-medium text-[var(--text-primary)]">{props.taskKind}</span>
          </div>
          <div className="space-y-0.5">
            <span className="text-[var(--text-muted)] block text-[11px]">{t("agentAudit.status")}</span>
            <span className={cn("inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-medium", getStatusBadgeClass(props.status))}>
              {t(`agentState.${props.status}`)}
            </span>
          </div>
          <div className="space-y-0.5">
            <span className="text-[var(--text-muted)] block text-[11px]">{t("agentAudit.nodes")}</span>
            <span className="font-medium font-mono tabular-nums text-[var(--text-primary)]">{props.nodeCount}</span>
          </div>
          <div className="space-y-0.5">
            <span className="text-[var(--text-muted)] block text-[11px]">{t("agentAudit.duration")}</span>
            <span className="font-medium font-mono tabular-nums text-[var(--text-primary)]">{props.durationMs}ms</span>
          </div>
          {props.costMicros !== undefined && (
            <div className="space-y-0.5">
              <span className="text-[var(--text-muted)] block text-[11px]">{t("agentAudit.cost")}</span>
              <span className="font-medium font-mono tabular-nums text-[var(--text-primary)]">
                {props.costMicros === null ? t("agentAudit.costUnknown") : props.costMicros}
              </span>
            </div>
          )}
          {props.errorCode && (
            <div className="space-y-0.5">
              <span className="text-[var(--status-danger)] block text-[11px]">{t("agentAudit.errorCode")}</span>
              <span className="font-mono text-xs text-[var(--status-danger)] break-all">{props.errorCode}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 创作者端完整模式
  const isRunning = props.status === "running";
  const tabIndex = activeTab === "text" ? 0 : activeTab === "reasoning" ? 1 : 2;

  return (
    <div className="run-inspector-owner rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-primary)] overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-2 px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-decorative)]">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold min-w-0">
          {isRunning ? (
            <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--action-primary)] opacity-75 motion-reduce:animate-none" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--action-primary)]" />
            </span>
          ) : (
            <Terminal size={16} className="text-[var(--text-secondary)] shrink-0" />
          )}

          <span className="font-mono text-xs sm:text-sm break-all min-w-0 tabular-nums">
            {props.runId}
          </span>

          <CopyButton
            text={props.runId}
            size="icon"
            variant="ghost"
            className="h-7 w-7"
          />

          <span
            className={cn(
              "text-xs font-medium px-2 py-0.5 rounded-md border",
              getStatusBadgeClass(props.status)
            )}
          >
            {t(`agentState.${props.status}`)}
          </span>
        </div>

        {isRunning && props.onCancel && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onCancel}
            className="h-7 px-2.5 text-xs border-[var(--status-danger)]/50 text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 hover:border-[var(--status-danger)]"
          >
            {t("creator.stop_generation")}
          </Button>
        )}
      </div>

      {/* Sliding Tab Buttons */}
      <div
        role="tablist"
        className="relative grid grid-cols-3 p-1 bg-[var(--bg-subtle)] border-b border-[var(--border-decorative)] text-xs sm:text-[13px]"
      >
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-md bg-[var(--bg-surface)] shadow-2xs border border-[var(--border-subtle)] transition-transform duration-200 ease-[var(--ease-fluid)]",
            tabIndex === 0 && "translate-x-0",
            tabIndex === 1 && "translate-x-full",
            tabIndex === 2 && "translate-x-[200%]"
          )}
        />
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "text"}
          onClick={() => setActiveTab("text")}
          className={cn(
            "relative z-10 py-1.5 px-2 rounded-md text-center truncate transition-colors cursor-pointer",
            activeTab === "text"
              ? "font-semibold text-[var(--text-primary)]"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          )}
        >
          {t("creator.chapter_body")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "reasoning"}
          onClick={() => setActiveTab("reasoning")}
          className={cn(
            "relative z-10 py-1.5 px-2 rounded-md text-center truncate transition-colors cursor-pointer",
            activeTab === "reasoning"
              ? "font-semibold text-[var(--text-primary)]"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          )}
        >
          {t("creator.ai_flavor_detection")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "nodes"}
          onClick={() => setActiveTab("nodes")}
          className={cn(
            "relative z-10 py-1.5 px-2 rounded-md text-center truncate transition-colors cursor-pointer tabular-nums",
            activeTab === "nodes"
              ? "font-semibold text-[var(--text-primary)]"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          )}
        >
          {t("admin.workflows")} ({props.nodes.length})
        </button>
      </div>

      {/* Tab Content */}
      <div className="p-4 min-h-[200px] max-h-[400px] overflow-y-auto text-sm">
        {activeTab === "text" && (
          <div className="whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
            {props.textBuffer || (isRunning ? t("creator.generate_stream") : t("common.empty"))}
          </div>
        )}

        {activeTab === "reasoning" && (
          <div className="text-[var(--text-secondary)] italic whitespace-pre-wrap leading-relaxed">
            {props.reasoningSummary || t("common.empty")}
          </div>
        )}

        {activeTab === "nodes" && (
          props.nodes.length === 0 ? (
            <div className="py-8 text-center text-sm text-[var(--text-muted)]">
              {t("common.empty")}
            </div>
          ) : (
            <div className="space-y-2">
              {props.nodes.map((node, idx) => {
                const isNodeRunning = node.status === "running";
                const hasNext = idx < props.nodes.length - 1;
                const translatedStatus = t(`agentState.${node.status}`);
                const statusLabel =
                  translatedStatus === `agentState.${node.status}`
                    ? node.status
                    : translatedStatus;

                return (
                  <div key={node.node_id} className="relative pl-6">
                    {hasNext && (
                      <span
                        aria-hidden="true"
                        className="absolute left-[7px] top-5 -bottom-3 w-px bg-[var(--border-decorative)]"
                      />
                    )}

                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-2.5 flex h-4 w-4 items-center justify-center bg-[var(--bg-surface)]"
                    >
                      {isNodeRunning ? (
                        <span className="relative flex h-2.5 w-2.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--action-primary)] opacity-75 motion-reduce:animate-none" />
                          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--action-primary)]" />
                        </span>
                      ) : node.status === "succeeded" ? (
                        <StatusSuccessIcon size={15} className="text-[var(--status-success)]" />
                      ) : node.status === "failed" ? (
                        <StatusDangerIcon size={15} className="text-[var(--status-danger)]" />
                      ) : node.status === "waiting_approval" ||
                        node.status === "waiting_clarification" ||
                        node.status === "retry_wait" ? (
                        <StatusWarningIcon size={15} className="text-[var(--status-warning)]" />
                      ) : (
                        <span className="h-2.5 w-2.5 rounded-full border-2 border-[var(--border-control)] bg-[var(--bg-surface)]" />
                      )}
                    </span>

                    <div
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs sm:text-[13px]",
                        isNodeRunning
                          ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/5"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50"
                      )}
                    >
                      <span className="font-mono text-[var(--text-primary)] break-all">
                        {node.node_id}
                      </span>
                      <span
                        className={cn(
                          "text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0",
                          getStatusBadgeClass(node.status)
                        )}
                      >
                        {statusLabel}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}
      </div>

      {/* Usage Footer */}
      {props.usage && (
        <div className="px-4 py-2 bg-[var(--bg-subtle)] border-t border-[var(--border-decorative)] text-xs text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-2 tabular-nums">
          <span>
            {t("agentAudit.inputTokens")}:{" "}
            <strong className="font-mono font-medium text-[var(--text-secondary)]">
              {props.usage.input_tokens}
            </strong>
          </span>
          <span>
            {t("agentAudit.outputTokens")}:{" "}
            <strong className="font-mono font-medium text-[var(--text-secondary)]">
              {props.usage.output_tokens}
            </strong>
          </span>
          <span>
            {t("agentAudit.cost")}:{" "}
            <strong className="font-mono font-medium text-[var(--text-secondary)]">
              {props.usage.cost_micros} {props.usage.currency} / 1,000,000
            </strong>{" "}
            {props.usage.estimated ? t("agentAudit.estimated") : ""}
          </span>
        </div>
      )}
    </div>
  );
}
