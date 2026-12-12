import React from "react";
import type { AgentMotionPack, AgentSessionData } from "../types";
import { AgentMotionIcon } from "./AgentMotionIcons";

export interface AgentSessionStreamProps {
  session: AgentSessionData;
  animPack: AgentMotionPack;
  openSubagentLabel?: string;
  citeLabel?: string;
  onOpenSubagent?: (subagentId: string) => void;
  onCite?: (text: string) => void;
}

export const AgentSessionStream: React.FC<AgentSessionStreamProps> = ({
  session,
  animPack,
  openSubagentLabel = "进入子代理完整会话",
  citeLabel = "+ 引用",
  onOpenSubagent,
  onCite,
}) => {
  const isRunning = session.status === "running" || session.status === "pending";

  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-4">
      {session.role === "subagent" ? (
        <div className="rounded-xl bg-[var(--action-primary)]/10 px-3 py-2.5 text-xs leading-relaxed text-[var(--text-primary)]">
          <div className="mb-1 text-[10.5px] font-bold text-[var(--action-primary)]">{session.name}</div>
          <div>{session.goalPrompt}</div>
          {session.contextSummary ? (
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">{session.contextSummary}</div>
          ) : null}
        </div>
      ) : (
        <div className="self-end max-w-[86%] rounded-2xl rounded-br-sm bg-[var(--action-primary)] px-3.5 py-2 text-xs leading-relaxed text-[var(--action-on-primary)]">
          {session.goalPrompt}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        {session.thinkingLines.length > 0 ? (
          <div className="flex flex-col">
            <div className="flex items-center gap-2 py-1 text-xs font-semibold text-[var(--text-primary)]">
              <AgentMotionIcon kind="think" pack={animPack} />
              <span className={isRunning ? "ink-shimmer-text" : ""}>{session.name}</span>
            </div>
            <div className="pl-5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <div className="rounded-lg bg-[var(--bg-surface)]/70 px-3 py-2">
                {session.thinkingLines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {session.subagents && session.subagents.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 py-1">
            {session.subagents.map((sa) => (
              <button
                key={sa.id}
                type="button"
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--action-primary)]/12"
                onClick={() => onOpenSubagent?.(sa.id)}
                title={openSubagentLabel}
              >
                {sa.status === "running" ? <AgentMotionIcon kind="run" pack={animPack} /> : null}
                {sa.status === "pending" ? <AgentMotionIcon kind="spawn" pack={animPack} /> : null}
                <span>{sa.name}</span>
              </button>
            ))}
          </div>
        ) : null}

        {session.toolSteps.map((step) => (
          <div key={step.id} className="flex flex-col">
            <div className="flex items-center justify-between gap-2 py-1 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                {step.status === "dispatching" ? <AgentMotionIcon kind="radar" pack={animPack} /> : null}
                {step.status === "prepared" ? <AgentMotionIcon kind="run" pack={animPack} /> : null}
                <span className={step.status === "dispatching" ? "ink-shimmer-text" : ""}>{step.toolName}</span>
              </div>
              {step.meta ? <span className="text-[11px] text-[var(--text-muted)]">{step.meta}</span> : null}
            </div>
            <div className="flex flex-col gap-2 pl-5 text-xs text-[var(--text-secondary)]">
              {step.status === "dispatching" ? (
                <div className="ink-sweep-track"><div className="ink-sweep-bar" /></div>
              ) : null}
              <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11.5px]">
                {step.parameters.map(([k, v], i) => (
                  <React.Fragment key={i}>
                    <span className="font-semibold text-[var(--text-muted)]">{k}</span>
                    <span className="text-[var(--text-primary)]">{v}</span>
                  </React.Fragment>
                ))}
              </div>
              {step.sources && step.sources.length > 0 ? (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {step.sources.map((src) => (
                    <div key={src.num} className="w-56 shrink-0 rounded-lg bg-[var(--bg-surface)]/80 p-2.5">
                      <div className="flex items-center justify-between gap-1 text-[10.5px] text-[var(--text-muted)]">
                        <span>{`${src.num}. ${src.domain}`}</span>
                        <button type="button" className="font-semibold text-[var(--action-primary)]" onClick={() => onCite?.(src.cite)}>
                          {citeLabel}
                        </button>
                      </div>
                      <div className="mt-1 text-[11.5px] font-semibold text-[var(--text-primary)]">{src.title}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">{src.snippet}</div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {session.handoffText ? (
        <div className="text-xs font-semibold leading-relaxed text-[var(--action-primary)]">
          {`↳ ${session.handoffText}`}
        </div>
      ) : null}
    </div>
  );
};
