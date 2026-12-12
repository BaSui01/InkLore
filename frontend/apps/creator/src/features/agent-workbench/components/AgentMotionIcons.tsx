import React from "react";
import type { AgentMotionPack } from "../types";

export type MotionIconKind =
  | "queued"
  | "think"
  | "radar"
  | "nib"
  | "outline"
  | "link"
  | "guard"
  | "image"
  | "spawn"
  | "clarify"
  | "retry"
  | "delete"
  | "observe"
  | "run"
  | "orbit"
  | "warn";

export type CanonicalMotionKind =
  | "queued"
  | "think"
  | "radar"
  | "nib"
  | "outline"
  | "link"
  | "guard"
  | "image"
  | "spawn"
  | "clarify"
  | "retry"
  | "delete";

export interface MotionStageSpec {
  kind: CanonicalMotionKind;
  titleZh: string;
  titleEn: string;
  scopeZh: string;
  scopeEn: string;
}

export const MOTION_STAGE_CATALOG: MotionStageSpec[] = [
  {
    kind: "queued",
    titleZh: "排队待命",
    titleEn: "Queued / Ready",
    scopeZh: "queued · pending · ready",
    scopeEn: "queued · pending · ready",
  },
  {
    kind: "think",
    titleZh: "深度推演",
    titleEn: "Deep Reasoning",
    scopeZh: "think 阶段 · 汇总推理",
    scopeEn: "think phase · reasoning",
  },
  {
    kind: "radar",
    titleZh: "检索考据",
    titleEn: "Retrieval & Web",
    scopeZh: "目录 · 设定 · 知识库 · 联网",
    scopeEn: "catalog · lore · docs · web",
  },
  {
    kind: "nib",
    titleZh: "正文撰稿",
    titleEn: "Prose Drafting",
    scopeZh: "起草 · 改写 · 建书 · 笔记",
    scopeEn: "draft · rewrite · project",
  },
  {
    kind: "outline",
    titleZh: "大纲编排",
    titleEn: "Plot & Beats",
    scopeZh: "卷章规划 · 场景 · 伏笔",
    scopeEn: "outline · scenes · clues",
  },
  {
    kind: "link",
    titleZh: "角色图谱",
    titleEn: "Entity Graph",
    scopeZh: "角色卡 · 词条 · 关系连线",
    scopeEn: "characters · lore · relations",
  },
  {
    kind: "guard",
    titleZh: "代审校核",
    titleEn: "Guard & Audit",
    scopeZh: "AI 代审 · 事实校验 · 合规",
    scopeEn: "decision guard · canon · audit",
  },
  {
    kind: "image",
    titleZh: "视觉绘梦",
    titleEn: "Image Art",
    scopeZh: "封面生成 · 角色立绘插画",
    scopeEn: "cover · character art",
  },
  {
    kind: "spawn",
    titleZh: "子代理协作",
    titleEn: "Subagent Mesh",
    scopeZh: "查询 · 委派 · 多代理并行",
    scopeEn: "list · delegate · subagents",
  },
  {
    kind: "clarify",
    titleZh: "澄清审批",
    titleEn: "Approval / Ask",
    scopeZh: "人工审批 · 向作者提问",
    scopeEn: "approval · ask_user · clarify",
  },
  {
    kind: "retry",
    titleZh: "自愈重试",
    titleEn: "RSI & Retry",
    scopeZh: "retry_wait · RSI 反思重写",
    scopeEn: "retry_wait · RSI refinement",
  },
  {
    kind: "delete",
    titleZh: "高危删除",
    titleEn: "Destructive / Cancel",
    scopeZh: "删章 · 删关系 · 取消中止",
    scopeEn: "delete · unlink · cancelling",
  },
];

function normalizeMotionKind(kind: MotionIconKind): CanonicalMotionKind {
  switch (kind) {
    case "warn":
      return "clarify";
    case "observe":
    case "run":
      return "think";
    case "orbit":
      return "spawn";
    default:
      return kind;
  }
}

function getKindColor(kind: CanonicalMotionKind): { primary: string; secondary: string } {
  switch (kind) {
    case "queued":
      return { primary: "var(--text-muted)", secondary: "var(--action-primary)" };
    case "think":
      return { primary: "var(--accent-gold)", secondary: "var(--action-primary)" };
    case "radar":
      return { primary: "var(--status-info)", secondary: "var(--action-primary)" };
    case "nib":
      return { primary: "var(--accent-gold)", secondary: "var(--action-primary)" };
    case "outline":
      return { primary: "var(--status-info)", secondary: "var(--accent-gold)" };
    case "link":
      return { primary: "var(--action-primary)", secondary: "var(--accent-gold)" };
    case "guard":
      return { primary: "var(--status-success)", secondary: "var(--action-primary)" };
    case "image":
      return { primary: "var(--accent-gold)", secondary: "var(--status-info)" };
    case "spawn":
      return { primary: "var(--action-primary)", secondary: "var(--accent-gold)" };
    case "clarify":
      return { primary: "var(--status-warning)", secondary: "var(--accent-gold)" };
    case "retry":
      return { primary: "var(--accent-gold)", secondary: "var(--status-warning)" };
    case "delete":
      return { primary: "var(--status-danger)", secondary: "var(--text-muted)" };
  }
}

function renderSemanticCore(
  kind: CanonicalMotionKind,
  primary: string,
  secondary: string,
  animated: boolean
): React.ReactNode {
  switch (kind) {
    case "queued":
      return (
        <>
          <circle cx="6.5" cy="12" r="1.7" fill={primary} className={animated ? "ink-svg-dot-1" : undefined} />
          <circle cx="12" cy="12" r="1.7" fill={secondary} className={animated ? "ink-svg-dot-2" : undefined} />
          <circle cx="17.5" cy="12" r="1.7" fill={primary} className={animated ? "ink-svg-dot-3" : undefined} />
        </>
      );
    case "think":
      return (
        <>
          <circle cx="12" cy="12" r="3.4" fill={primary} fillOpacity="0.22" stroke={primary} strokeWidth="1.6" className={animated ? "ink-svg-pulse" : undefined} />
          <circle cx="12" cy="12" r="1.5" fill={secondary} />
        </>
      );
    case "radar":
      return (
        <>
          <circle cx="10.5" cy="10.5" r="4.8" stroke={primary} strokeWidth="1.7" fill={primary} fillOpacity="0.1" />
          <path d="M14.2 14.2L19 19" stroke={secondary} strokeWidth="1.9" strokeLinecap="round" className={animated ? "ink-svg-float" : undefined} />
        </>
      );
    case "nib":
      return (
        <g className={animated ? "ink-svg-nib" : undefined}>
          <path d="M12.5 18.5L18.5 12.5L20.5 14.5L14.5 20.5L12.5 18.5Z" fill={primary} fillOpacity="0.2" stroke={primary} strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M17.5 13.5L16.2 7.2L4.8 4.8L7.2 16.2L13.5 17.5" stroke={secondary} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "outline":
      return (
        <g className={animated ? "ink-svg-float" : undefined}>
          <path d="M4.5 16L9.5 10.5L13.8 13.5L19.5 7.5" stroke={primary} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="9.5" cy="10.5" r="1.7" fill={secondary} />
          <circle cx="13.8" cy="13.5" r="1.7" fill={secondary} />
          <circle cx="19.5" cy="7.5" r="1.8" fill={primary} />
        </g>
      );
    case "link":
      return (
        <g className={animated ? "ink-svg-pulse" : undefined}>
          <path d="M6.8 16.2C7.8 10.8 11.2 7.8 17.2 7.8" stroke={primary} strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="6.5" cy="16.5" r="2.4" fill={secondary} fillOpacity="0.28" stroke={secondary} strokeWidth="1.5" />
          <circle cx="17.5" cy="7.5" r="2.4" fill={primary} />
        </g>
      );
    case "guard":
      return (
        <g className={animated ? "ink-svg-pulse" : undefined}>
          <path d="M12 4.2L18 6.8V11.8C18 15.6 15.4 18.6 12 19.8C8.6 18.6 6 15.6 6 11.8V6.8L12 4.2Z" fill={primary} fillOpacity="0.14" stroke={primary} strokeWidth="1.65" strokeLinejoin="round" />
          <path d="M9.4 12L11.2 13.8L14.8 10.2" stroke={secondary} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "image":
      return (
        <g className={animated ? "ink-svg-float" : undefined}>
          <rect x="4.5" y="5.5" width="15" height="13" rx="2.4" stroke={primary} strokeWidth="1.6" fill={primary} fillOpacity="0.08" />
          <circle cx="9.2" cy="9.8" r="1.6" fill={secondary} />
          <path d="M6.5 16.5L11 12.2L14 14.8L16.2 12.8L18.5 16.5" stroke={primary} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "spawn":
      return (
        <g className={animated ? "ink-svg-spawn" : undefined}>
          <circle cx="12" cy="5.5" r="2.2" fill={primary} />
          <path d="M12 7.8V11.8M12 11.8L6.5 16.8M12 11.8L17.5 16.8" stroke={secondary} strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="6.2" cy="17.5" r="2" fill={secondary} />
          <circle cx="17.8" cy="17.5" r="2" fill={secondary} />
        </g>
      );
    case "clarify":
      return (
        <g className={animated ? "ink-svg-pulse" : undefined}>
          <path d="M12 4.2L20 18.2H4L12 4.2Z" fill={primary} fillOpacity="0.14" stroke={primary} strokeWidth="1.65" strokeLinejoin="round" />
          <path d="M12 9.4V13.2" stroke={primary} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="15.8" r="1.1" fill={primary} />
        </g>
      );
    case "retry":
      return (
        <g className={animated ? "ink-svg-spin-slow" : undefined}>
          <path d="M18.2 9.2A7 7 0 0 0 6.5 7.4M5.8 14.8A7 7 0 0 0 17.5 16.6" stroke={primary} strokeWidth="1.8" strokeLinecap="round" />
          <path d="M15.6 9.5H18.8V6.3M8.4 14.5H5.2V17.7" stroke={secondary} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "delete":
      return (
        <g className={animated ? "ink-svg-tilt" : undefined}>
          <path d="M7 7L17 17M17 7L7 17" stroke={primary} strokeWidth="2" strokeLinecap="round" />
          <circle cx="12" cy="12" r="8.5" stroke={secondary} strokeWidth="1.2" opacity="0.45" />
        </g>
      );
  }
}

export interface AgentMotionIconProps {
  kind: MotionIconKind;
  pack: AgentMotionPack;
}

export const AgentMotionIcon: React.FC<AgentMotionIconProps> = ({ kind, pack }) => {
  const cKind = normalizeMotionKind(kind);
  const { primary, secondary } = getKindColor(cKind);
  const svgProps = {
    className: "ink-ico",
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    "aria-hidden": true as const,
  };

  // 1. Reduced (static accessibility)
  if (pack === "reduced") {
    return (
      <svg {...svgProps}>
        {renderSemanticCore(cKind, primary, secondary, false)}
      </svg>
    );
  }

  // 2. Minimal Pulse (clean pulsing center + quiet ring)
  if (pack === "minimal_pulse") {
    return (
      <svg {...svgProps}>
        <circle cx="12" cy="12" r="10.2" stroke={primary} strokeWidth="1.2" opacity="0.22" />
        {renderSemanticCore(cKind, primary, secondary, true)}
      </svg>
    );
  }

  // 3. Orbital Radar (outer rotating dashed arc + semantic core)
  if (pack === "orbital_radar") {
    return (
      <svg {...svgProps}>
        <g className={cKind === "retry" ? "ink-svg-spin" : "ink-svg-spin-slow"}>
          <circle
            cx="12"
            cy="12"
            r="10.3"
            stroke={primary}
            strokeWidth="1.35"
            strokeDasharray="11 9"
            opacity="0.72"
          />
        </g>
        <g className="ink-svg-spin-rev">
          <circle
            cx="12"
            cy="12"
            r="8.2"
            stroke={secondary}
            strokeWidth="1"
            strokeDasharray="4 10"
            opacity="0.45"
          />
        </g>
        <g transform="translate(3.6,3.6) scale(0.7)">
          {renderSemanticCore(cKind, primary, secondary, true)}
        </g>
      </svg>
    );
  }

  // 4. Brush Stroke (calligraphic curve framing each stage glyph)
  if (pack === "brush_stroke") {
    return (
      <svg {...svgProps}>
        <path
          d="M3.2 19.8C8.5 21.4 16.2 21 20.8 18.8"
          stroke={primary}
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.65"
        />
        <g transform="translate(2.4,1.2) scale(0.8)">
          {renderSemanticCore(cKind, primary, secondary, true)}
        </g>
      </svg>
    );
  }

  // 5. Prism Wave (spectrum equalizer framing or pure wave for idle/queued)
  if (pack === "prism_wave") {
    if (cKind === "queued" || cKind === "think" || cKind === "radar") {
      return (
        <svg {...svgProps}>
          <rect x="4" y="8" width="3" height="11" rx="1.5" fill={primary} className="ink-svg-wave-1" />
          <rect x="10.5" y="4.5" width="3" height="14.5" rx="1.5" fill={secondary} className="ink-svg-wave-2" />
          <rect x="17" y="7" width="3" height="12" rx="1.5" fill={primary} className="ink-svg-wave-3" />
        </svg>
      );
    }
    return (
      <svg {...svgProps}>
        <rect x="2.2" y="13" width="2.2" height="7" rx="1.1" fill={secondary} className="ink-svg-wave-1" opacity="0.7" />
        <rect x="19.6" y="12" width="2.2" height="8" rx="1.1" fill={primary} className="ink-svg-wave-2" opacity="0.7" />
        <g transform="translate(3,2.4) scale(0.75)">
          {renderSemanticCore(cKind, primary, secondary, true)}
        </g>
      </svg>
    );
  }

  // 6. Clockwork Astrolabe (stepped gear outer ring + semantic core)
  if (pack === "clockwork_astrolabe") {
    return (
      <svg {...svgProps}>
        <g className="ink-svg-gear">
          <circle
            cx="12"
            cy="12"
            r="10.2"
            stroke={primary}
            strokeWidth="1.8"
            strokeDasharray="2.8 2.8"
            opacity="0.8"
          />
        </g>
        <g transform="translate(3.6,3.6) scale(0.7)">
          {renderSemanticCore(cKind, primary, secondary, cKind === "nib" || cKind === "clarify")}
        </g>
      </svg>
    );
  }

  // 7. Zen Ripple (concentric spreading water ripples around each distinct stage glyph)
  if (pack === "zen_ripple") {
    return (
      <svg {...svgProps}>
        <circle cx="12" cy="12" r="9.2" stroke={primary} strokeWidth="1.35" className="ink-svg-ripple" />
        <circle cx="12" cy="12" r="9.2" stroke={secondary} strokeWidth="1.2" className="ink-svg-ripple-delay" />
        <g transform="translate(3.6,3.6) scale(0.7)">
          {renderSemanticCore(cKind, primary, secondary, false)}
        </g>
      </svg>
    );
  }

  // 8. Default: ink_flow (gold/ink dual arc halo + sharp semantic core)
  return (
    <svg {...svgProps}>
      <g className={cKind === "retry" ? "ink-svg-spin" : "ink-svg-spin-slow"}>
        <circle
          cx="12"
          cy="12"
          r="10.3"
          stroke={primary}
          strokeWidth="1.5"
          strokeDasharray="16 42"
          strokeLinecap="round"
          opacity="0.75"
        />
      </g>
      <g transform="translate(3,3) scale(0.75)">
        {renderSemanticCore(cKind, primary, secondary, true)}
      </g>
    </svg>
  );
};
