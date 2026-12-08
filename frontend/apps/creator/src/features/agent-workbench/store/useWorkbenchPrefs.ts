import { useCallback, useEffect, useState } from "react";
import type { AgentMotionPack, ServiceTier, ThinkingEffort, ToolPermissionPolicy } from "../types";

export interface WorkbenchPrefs {
  navWidth: number;
  sideWidth: number;
  navOpen: boolean;
  editorOpen: boolean;
  assistantOpen: boolean;
  agentFirst: boolean;
  editorSize: "14.5px" | "16px" | "18px";
  editorLineHeight: "1.85" | "2.1" | "2.35";
  editorIndent: boolean;
  animPack: AgentMotionPack;
  permissionPolicy: ToolPermissionPolicy;
  modelId: string;
  thinkingEffort: ThinkingEffort;
  serviceTier: ServiceTier;
  autoCompact: boolean;
  dark: boolean;
  lang: "zh" | "en";
}

const STORAGE_KEY = "inklore.workbench.prefs.v1";

export const DEFAULT_WORKBENCH_PREFS: WorkbenchPrefs = {
  navWidth: 252,
  sideWidth: 440,
  navOpen: true,
  editorOpen: true,
  assistantOpen: true,
  agentFirst: true,
  editorSize: "16px",
  editorLineHeight: "2.1",
  editorIndent: true,
  animPack: "ink_flow",
  permissionPolicy: "ask_risk",
  modelId: "claude",
  thinkingEffort: "medium",
  serviceTier: "standard",
  autoCompact: true,
  dark: false,
  lang: "zh",
};

function clampWidth(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function readInitialPrefs(): WorkbenchPrefs {
  if (typeof window === "undefined") return DEFAULT_WORKBENCH_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WORKBENCH_PREFS;
    const parsed = JSON.parse(raw) as Partial<WorkbenchPrefs>;
    return {
      ...DEFAULT_WORKBENCH_PREFS,
      ...parsed,
      navWidth: clampWidth(parsed.navWidth ?? DEFAULT_WORKBENCH_PREFS.navWidth, 210, 380),
      sideWidth: clampWidth(parsed.sideWidth ?? DEFAULT_WORKBENCH_PREFS.sideWidth, 320, 680),
    };
  } catch {
    return DEFAULT_WORKBENCH_PREFS;
  }
}

export function useWorkbenchPrefs() {
  const [prefs, setPrefs] = useState<WorkbenchPrefs>(readInitialPrefs);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota or private browsing errors
    }
    document.documentElement.dataset.anim = prefs.animPack;
    document.documentElement.style.setProperty("--editor-size", prefs.editorSize);
    document.documentElement.style.setProperty("--editor-lh", prefs.editorLineHeight);
    document.documentElement.style.setProperty("--editor-indent", prefs.editorIndent ? "2em" : "0");
  }, [prefs]);

  const updatePrefs = useCallback((patch: Partial<WorkbenchPrefs>) => {
    setPrefs((prev) => ({
      ...prev,
      ...patch,
      navWidth: patch.navWidth !== undefined ? clampWidth(patch.navWidth, 210, 380) : prev.navWidth,
      sideWidth: patch.sideWidth !== undefined ? clampWidth(patch.sideWidth, 320, 680) : prev.sideWidth,
    }));
  }, []);

  const resetColumnWidths = useCallback(() => {
    updatePrefs({
      navWidth: DEFAULT_WORKBENCH_PREFS.navWidth,
      sideWidth: DEFAULT_WORKBENCH_PREFS.sideWidth,
      navOpen: true,
      editorOpen: true,
      assistantOpen: true,
    });
  }, [updatePrefs]);

  return { prefs, updatePrefs, resetColumnWidths };
}
