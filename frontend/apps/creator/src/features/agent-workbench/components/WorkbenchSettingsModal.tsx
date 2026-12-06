import React, { useState } from "react";
import type { AgentMotionPack } from "../types";
import type { WorkbenchPrefs } from "../store/useWorkbenchPrefs";
import { AgentMotionIcon } from "./AgentMotionIcons";

export interface WorkbenchSettingsModalProps {
  open: boolean;
  prefs: WorkbenchPrefs;
  onUpdate: (patch: Partial<WorkbenchPrefs>) => void;
  onResetWidths: () => void;
  onClose: () => void;
}

type SettingsTab = "layout" | "editor" | "agent" | "appearance";

const MOTION_PACKS: Array<{ id: AgentMotionPack; nameZh: string; nameEn: string; descZh: string; descEn: string }> = [
  { id: "ink_flow", nameZh: "墨韵流光（默认）", nameEn: "Ink Flow (Default)", descZh: "暖金双弧旋转、流光标题与扫频进度条", descEn: "Warm-gold dual arcs, shimmer titles, and sweep bar" },
  { id: "minimal_pulse", nameZh: "极简呼吸", nameEn: "Minimal Pulse", descZh: "克制单色呼吸光点，关闭文字流光", descEn: "Calm breathing dots with no text shimmer" },
  { id: "orbital_radar", nameZh: "星轨雷达", nameEn: "Orbital Radar", descZh: "双轨星环与雷达扫描扇面，强化多代理感知", descEn: "Counter-rotating rings and radar sweep" },
  { id: "reduced", nameZh: "静默无障碍", nameEn: "Reduced Motion", descZh: "静态线性图标，关闭所有连续动画", descEn: "Static icons with continuous motion disabled" },
];

export const WorkbenchSettingsModal: React.FC<WorkbenchSettingsModalProps> = ({
  open,
  prefs,
  onUpdate,
  onResetWidths,
  onClose,
}) => {
  const [tab, setTab] = useState<SettingsTab>("layout");
  if (!open) return null;
  const zh = prefs.lang === "zh";

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: "layout", label: zh ? "布局与分栏" : "Layout & Panes" },
    { id: "editor", label: zh ? "写作与排版" : "Writing & Typography" },
    { id: "agent", label: zh ? "模型与代理" : "Models & Agent" },
    { id: "appearance", label: zh ? "外观与动效" : "Theme & Motion" },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="flex h-[min(520px,88vh)] w-[min(700px,96vw)] flex-col overflow-hidden rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
          <span className="text-xs font-bold text-[var(--text-primary)]">{zh ? "工作台全局设置" : "Workspace Settings"}</span>
          <button type="button" className="rounded-md px-2 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]" onClick={onClose}>
            {zh ? "关闭" : "Close"}
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[168px_1fr]">
          <div className="flex flex-col gap-1 border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`w-full rounded-lg px-2.5 py-2 text-left text-xs font-semibold ${tab === item.id ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs" : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-4 overflow-y-auto p-5">
            {tab === "layout" ? (
              <>
                <div className="flex flex-col gap-2">
                  <div className="text-xs font-bold text-[var(--text-primary)]">{zh ? "主工作区位置切换（智能助手与正文可互换）" : "Swap Center Column"}</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button type="button" className={`rounded-xl border p-3 text-left ${prefs.agentFirst ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8" : "border-[var(--border-decorative)] bg-[var(--bg-paper)]"}`} onClick={() => onUpdate({ agentFirst: true })}>
                      <div className="text-xs font-bold text-[var(--action-primary)]">{zh ? "智能助手居中（协同优先）" : "Assistant-First"}</div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">{zh ? "主/子代理与工具流占中心主视野" : "Agent stream takes center stage"}</div>
                    </button>
                    <button type="button" className={`rounded-xl border p-3 text-left ${!prefs.agentFirst ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8" : "border-[var(--border-decorative)] bg-[var(--bg-paper)]"}`} onClick={() => onUpdate({ agentFirst: false })}>
                      <div className="text-xs font-bold text-[var(--action-primary)]">{zh ? "正文编辑居中（传统写作）" : "Manuscript-First"}</div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">{zh ? "正文居中沉浸写作，助手在右侧" : "Distraction-free writing center"}</div>
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5">
                  <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                    {zh ? `当前已自动记忆：左栏 ${prefs.navWidth} px · 侧栏 ${prefs.sideWidth} px` : `Persisted: Nav ${prefs.navWidth} px · Side ${prefs.sideWidth} px`}
                  </span>
                  <button type="button" className="rounded-lg bg-[var(--action-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--action-on-primary)]" onClick={onResetWidths}>
                    {zh ? "恢复默认宽度" : "Reset Widths"}
                  </button>
                </div>
              </>
            ) : null}

            {tab === "editor" ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5">
                  <span className="text-xs font-bold text-[var(--text-primary)]">{zh ? "段落首行缩进两字符" : "First-line indent (2em)"}</span>
                  <button type="button" className="rounded-md border border-[var(--border-decorative)] px-2.5 py-1 text-xs font-semibold" onClick={() => onUpdate({ editorIndent: !prefs.editorIndent })}>
                    {prefs.editorIndent ? (zh ? "已开启" : "Enabled") : (zh ? "已关闭" : "Disabled")}
                  </button>
                </div>
              </div>
            ) : null}

            {tab === "agent" ? (
              <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5">
                <div>
                  <div className="text-xs font-bold text-[var(--text-primary)]">{zh ? "智能体上下文自动折叠" : "Auto-compact context"}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">{zh ? "接近上限 80% 时自动压缩早期中间结果" : "Compress older outputs at 80% budget"}</div>
                </div>
                <button type="button" className="rounded-md border border-[var(--border-decorative)] px-2.5 py-1 text-xs font-semibold" onClick={() => onUpdate({ autoCompact: !prefs.autoCompact })}>
                  {prefs.autoCompact ? (zh ? "已开启" : "Enabled") : (zh ? "已关闭" : "Disabled")}
                </button>
              </div>
            ) : null}

            {tab === "appearance" ? (
              <div className="flex flex-col gap-2.5">
                <div className="text-xs font-bold text-[var(--text-primary)]">{zh ? "智能体运行动效方案（实时切换）" : "Agent Motion Style"}</div>
                <div className="grid grid-cols-2 gap-2.5">
                  {MOTION_PACKS.map((pk) => (
                    <button
                      key={pk.id}
                      type="button"
                      className={`flex flex-col gap-1.5 rounded-xl border p-3 text-left ${prefs.animPack === pk.id ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8" : "border-[var(--border-decorative)] bg-[var(--bg-paper)]"}`}
                      onClick={() => onUpdate({ animPack: pk.id })}
                    >
                      <div className="flex items-center gap-2">
                        <AgentMotionIcon kind="think" pack={pk.id} />
                        <AgentMotionIcon kind="run" pack={pk.id} />
                        <AgentMotionIcon kind="spawn" pack={pk.id} />
                        <span className="text-xs font-bold text-[var(--action-primary)]">{zh ? pk.nameZh : pk.nameEn}</span>
                      </div>
                      <span className="text-[11px] text-[var(--text-muted)]">{zh ? pk.descZh : pk.descEn}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
