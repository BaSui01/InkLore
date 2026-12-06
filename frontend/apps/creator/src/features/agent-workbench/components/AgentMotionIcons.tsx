import React from "react";
import type { AgentMotionPack } from "../types";

export type MotionIconKind = "think" | "spawn" | "run" | "radar" | "orbit" | "nib" | "warn";

export interface AgentMotionIconProps {
  kind: MotionIconKind;
  pack: AgentMotionPack;
}

export const AgentMotionIcon: React.FC<AgentMotionIconProps> = ({ kind, pack }) => {
  if (kind === "nib") {
    return (
      <svg className="ink-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent-gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <g className="ink-svg-nib">
          <path d="M12 19l7-7 3 3-7 7-3-3z" />
          <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
        </g>
      </svg>
    );
  }
  if (kind === "warn") {
    return (
      <svg className="ink-ico" width="14" height="14" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="7.5" stroke="var(--status-warning)" strokeWidth="1.6" className="ink-svg-radar" />
        <circle cx="12" cy="12" r="3.2" fill="var(--status-warning)" />
      </svg>
    );
  }
  if (pack === "minimal_pulse") {
    if (kind === "think") {
      return (
        <svg className="ink-ico" width="14" height="14" viewBox="0 0 24 24" fill="none">
          <circle cx="6" cy="12" r="2" fill="var(--action-primary)" className="ink-svg-dot-1" />
          <circle cx="12" cy="12" r="2" fill="var(--action-primary)" className="ink-svg-dot-2" />
          <circle cx="18" cy="12" r="2" fill="var(--action-primary)" className="ink-svg-dot-3" />
        </svg>
      );
    }
    return (
      <svg className="ink-ico" width="13" height="13" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="4" fill="var(--accent-gold)" className="ink-svg-spawn" />
        <circle cx="12" cy="12" r="8" stroke="var(--accent-gold)" strokeWidth="1.5" opacity="0.35" />
      </svg>
    );
  }
  if (pack === "orbital_radar") {
    if (kind === "think") {
      return (
        <svg className="ink-ico" width="14" height="14" viewBox="0 0 24 24" fill="none">
          <g className="ink-svg-spin"><circle cx="12" cy="12" r="9" stroke="var(--action-primary)" strokeWidth="1.7" strokeDasharray="10 8" /></g>
          <g className="ink-svg-spin-rev"><circle cx="12" cy="12" r="5" stroke="var(--accent-gold)" strokeWidth="1.7" strokeDasharray="7 6" /></g>
          <circle cx="12" cy="12" r="1.8" fill="var(--accent-gold)" />
        </svg>
      );
    }
    return (
      <svg className="ink-ico" width="14" height="14" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="8.5" stroke="var(--accent-gold)" strokeWidth="1.5" className="ink-svg-radar" />
        <g className="ink-svg-spin"><path d="M12 12L12 3.5A8.5 8.5 0 0 1 19.4 7.8Z" fill="color-mix(in srgb, var(--action-primary) 38%, transparent)" /></g>
        <circle cx="12" cy="12" r="2" fill="var(--action-primary)" />
      </svg>
    );
  }
  if (pack === "reduced") {
    return (
      <svg className="ink-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent-gold)" strokeWidth="2">
        <circle cx="12" cy="12" r="7" />
        <circle cx="12" cy="12" r="2.2" fill="var(--accent-gold)" />
      </svg>
    );
  }
  if (kind === "think") {
    return (
      <svg className="ink-ico" width="14" height="14" viewBox="0 0 24 24" fill="none">
        <g className="ink-svg-spin-slow"><circle cx="12" cy="12" r="8.5" stroke="var(--accent-gold)" strokeWidth="1.6" strokeDasharray="6 4" opacity="0.65" /></g>
        <circle cx="7.5" cy="12" r="1.6" fill="var(--accent-gold)" className="ink-svg-dot-1" />
        <circle cx="12" cy="12" r="1.6" fill="var(--accent-gold)" className="ink-svg-dot-2" />
        <circle cx="16.5" cy="12" r="1.6" fill="var(--accent-gold)" className="ink-svg-dot-3" />
      </svg>
    );
  }
  if (kind === "spawn") {
    return (
      <svg className="ink-ico" width="13" height="13" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="8" stroke="var(--text-muted)" strokeWidth="1.8" strokeDasharray="4 3" className="ink-svg-spin-slow" />
        <circle cx="12" cy="12" r="3" fill="var(--accent-gold)" className="ink-svg-spawn" />
      </svg>
    );
  }
  if (kind === "orbit") {
    return (
      <svg className="ink-ico" width="14" height="14" viewBox="0 0 24 24" fill="none">
        <g className="ink-svg-spin"><circle cx="12" cy="12" r="8.5" stroke="var(--accent-gold)" strokeWidth="1.8" strokeDasharray="14 38" strokeLinecap="round" /></g>
        <g className="ink-svg-spin-rev"><circle cx="12" cy="12" r="5" stroke="var(--action-primary)" strokeWidth="1.8" strokeDasharray="10 22" strokeLinecap="round" /></g>
        <circle cx="12" cy="12" r="1.7" fill="var(--accent-gold)" />
      </svg>
    );
  }
  return (
    <svg className="ink-ico" width="13" height="13" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2" opacity="0.22" />
      <path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" stroke="var(--accent-gold)" strokeWidth="2.2" strokeLinecap="round" className="ink-svg-spin" />
    </svg>
  );
};
