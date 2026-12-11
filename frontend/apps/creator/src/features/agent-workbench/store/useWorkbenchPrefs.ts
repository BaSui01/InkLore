import { useCallback, useEffect, useState } from "react";
import type { CreatorAgentPreference } from "@inklore/contracts";
import type { AgentMotionPack, ModelCapabilitySpec, ServiceTier, ThinkingEffort, ToolPermissionPolicy } from "../types";

export interface AgentModelOverridePref {
  modelId: string;
  thinkingEffort: ThinkingEffort | "";
  serviceTier: ServiceTier | "";
}

export interface WorkbenchPrefs {
  navWidth: number;
  sideWidth: number;
  navOpen: boolean;
  editorOpen: boolean;
  assistantOpen: boolean;
  agentFirst: boolean;
  agentFullWidth: boolean;
  editorSize: "14.5px" | "16px" | "18px";
  editorLineHeight: "1.85" | "2.1" | "2.35";
  editorIndent: boolean;
  animPack: AgentMotionPack;
  permissionPolicy: ToolPermissionPolicy;
  modelId: string;
  thinkingEffort: ThinkingEffort;
  serviceTier: ServiceTier;
  agentModelPrefs: Record<string, AgentModelOverridePref>;
  autoCompact: boolean;
  chapterMinWords: number;
  chapterTargetWords: number;
  chapterMaxWords: number;
  dark: boolean;
  lang: "zh" | "en";
}

const STORAGE_KEY = "inklore.workbench.prefs.v1";
const PREFS_SYNC_EVENT = "inklore:workbench-prefs-updated";

const VALID_THINKING_EFFORTS = new Set<ThinkingEffort>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const DEFAULT_WORKBENCH_PREFS: WorkbenchPrefs = {
  navWidth: 252,
  sideWidth: 480,
  navOpen: true,
  editorOpen: true,
  assistantOpen: true,
  agentFirst: false,
  agentFullWidth: false,
  editorSize: "16px",
  editorLineHeight: "2.1",
  editorIndent: true,
  animPack: "ink_flow",
  permissionPolicy: "ask_risk",
  modelId: "",
  thinkingEffort: "medium",
  serviceTier: "standard",
  agentModelPrefs: {},
  autoCompact: true,
  chapterMinWords: 1500,
  chapterTargetWords: 2500,
  chapterMaxWords: 4000,
  dark: false,
  lang: "zh",
};

function clampWidth(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function sanitizeAgentModelPrefs(
  raw: unknown
): Record<string, AgentModelOverridePref> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, AgentModelOverridePref> = {};
  for (const [defId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!defId || !val || typeof val !== "object" || Array.isArray(val)) continue;
    const item = val as Partial<AgentModelOverridePref>;
    const modelId = typeof item.modelId === "string" ? item.modelId : "";
    const thinkingEffort =
      typeof item.thinkingEffort === "string" &&
      VALID_THINKING_EFFORTS.has(item.thinkingEffort as ThinkingEffort)
        ? (item.thinkingEffort as ThinkingEffort)
        : "";
    const serviceTier =
      item.serviceTier === "standard" ||
      item.serviceTier === "fast" ||
      item.serviceTier === "ultrafast"
        ? item.serviceTier
        : "";
    if (!modelId && !thinkingEffort && !serviceTier) continue;
    result[defId] = { modelId, thinkingEffort, serviceTier };
  }
  return result;
}

export function mergeServerAgentPrefs(
  items: CreatorAgentPreference[]
): Record<string, AgentModelOverridePref> {
  const next: Record<string, AgentModelOverridePref> = {};
  for (const item of items) {
    if (!item?.definition_id) continue;
    const modelId = typeof item.model_id === "string" ? item.model_id : "";
    const rawEffort = item.reasoning_effort ?? "";
    const thinkingEffort = VALID_THINKING_EFFORTS.has(rawEffort as ThinkingEffort)
      ? (rawEffort as ThinkingEffort)
      : item.thinking_enabled === false
        ? "off"
        : "";
    const serviceTier =
      item.service_tier === "standard" ||
      item.service_tier === "fast" ||
      item.service_tier === "ultrafast"
        ? item.service_tier
        : "";
    if (!modelId && !thinkingEffort && !serviceTier) continue;
    next[item.definition_id] = { modelId, thinkingEffort, serviceTier };
  }
  return next;
}

export function resolveEffectiveAgentModel(
  prefs: Pick<WorkbenchPrefs, "modelId" | "thinkingEffort" | "serviceTier" | "agentModelPrefs">,
  definitionId: string,
  models: ModelCapabilitySpec[]
): {
  model: ModelCapabilitySpec | null;
  modelId: string;
  thinkingEffort: ThinkingEffort;
  serviceTier: ServiceTier;
  isCustomModel: boolean;
  isCustomThinking: boolean;
} {
  const custom = definitionId ? prefs.agentModelPrefs?.[definitionId] : undefined;
  const candidateModelId = custom?.modelId || prefs.modelId;
  const model = models.find((m) => m.id === candidateModelId) ?? null;
  const desiredThinking = (custom?.thinkingEffort || prefs.thinkingEffort || "medium") as ThinkingEffort;
  const desiredTier = (custom?.serviceTier || prefs.serviceTier || "standard") as ServiceTier;
  const thinkingEffort = model
    ? model.supportedThinkingEfforts.includes(desiredThinking)
      ? desiredThinking
      : model.defaultThinkingEffort &&
          model.supportedThinkingEfforts.includes(model.defaultThinkingEffort)
        ? model.defaultThinkingEffort
        : model.supportedThinkingEfforts.includes("medium")
          ? "medium"
          : (model.supportedThinkingEfforts[0] ?? "off")
    : desiredThinking;
  const serviceTier = model
    ? model.supportedServiceTiers.includes(desiredTier)
      ? desiredTier
      : model.defaultServiceTier &&
          model.supportedServiceTiers.includes(model.defaultServiceTier)
        ? model.defaultServiceTier
        : (model.supportedServiceTiers[0] ?? "standard")
    : desiredTier;
  return {
    model,
    modelId: model?.id ?? candidateModelId,
    thinkingEffort,
    serviceTier,
    isCustomModel: Boolean(custom?.modelId),
    isCustomThinking: Boolean(custom?.thinkingEffort),
  };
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
      modelId: typeof parsed.modelId === "string" ? parsed.modelId : DEFAULT_WORKBENCH_PREFS.modelId,
      thinkingEffort: VALID_THINKING_EFFORTS.has(parsed.thinkingEffort as ThinkingEffort)
        ? (parsed.thinkingEffort as ThinkingEffort)
        : DEFAULT_WORKBENCH_PREFS.thinkingEffort,
      agentModelPrefs: sanitizeAgentModelPrefs(parsed.agentModelPrefs),
      agentFullWidth: Boolean(parsed.agentFullWidth),
      chapterMinWords:
        typeof parsed.chapterMinWords === "number" && parsed.chapterMinWords >= 200
          ? Math.round(parsed.chapterMinWords)
          : DEFAULT_WORKBENCH_PREFS.chapterMinWords,
      chapterTargetWords:
        typeof parsed.chapterTargetWords === "number" && parsed.chapterTargetWords >= 300
          ? Math.round(parsed.chapterTargetWords)
          : DEFAULT_WORKBENCH_PREFS.chapterTargetWords,
      chapterMaxWords:
        typeof parsed.chapterMaxWords === "number" && parsed.chapterMaxWords >= 500
          ? Math.round(parsed.chapterMaxWords)
          : DEFAULT_WORKBENCH_PREFS.chapterMaxWords,
      navWidth: clampWidth(parsed.navWidth ?? DEFAULT_WORKBENCH_PREFS.navWidth, 210, 380),
      sideWidth: clampWidth(parsed.sideWidth ?? DEFAULT_WORKBENCH_PREFS.sideWidth, 360, 2400),
    };
  } catch {
    return DEFAULT_WORKBENCH_PREFS;
  }
}

function applyPrefsSideEffects(prefs: WorkbenchPrefs) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.anim = prefs.animPack;
  document.documentElement.style.setProperty("--editor-size", prefs.editorSize);
  document.documentElement.style.setProperty("--editor-lh", prefs.editorLineHeight);
  document.documentElement.style.setProperty("--editor-indent", prefs.editorIndent ? "2em" : "0");
}

export function useWorkbenchPrefs() {
  const [prefs, setPrefs] = useState<WorkbenchPrefs>(readInitialPrefs);

  useEffect(() => {
    applyPrefsSideEffects(prefs);
  }, [prefs]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleSync = () => {
      const next = readInitialPrefs();
      setPrefs((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    window.addEventListener(PREFS_SYNC_EVENT, handleSync);
    window.addEventListener("storage", handleSync);
    return () => {
      window.removeEventListener(PREFS_SYNC_EVENT, handleSync);
      window.removeEventListener("storage", handleSync);
    };
  }, []);

  const updatePrefs = useCallback((patch: Partial<WorkbenchPrefs>) => {
    setPrefs((prev) => {
      const next: WorkbenchPrefs = {
        ...prev,
        ...patch,
        navWidth: patch.navWidth !== undefined ? clampWidth(patch.navWidth, 210, 380) : prev.navWidth,
        sideWidth: patch.sideWidth !== undefined ? clampWidth(patch.sideWidth, 360, 2400) : prev.sideWidth,
      };
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          queueMicrotask(() => {
            window.dispatchEvent(new CustomEvent(PREFS_SYNC_EVENT));
          });
        } catch {
          // Ignore storage quota or private browsing errors
        }
      }
      return next;
    });
  }, []);

  const resetColumnWidths = useCallback(() => {
    updatePrefs({
      navWidth: DEFAULT_WORKBENCH_PREFS.navWidth,
      sideWidth: DEFAULT_WORKBENCH_PREFS.sideWidth,
      navOpen: true,
      editorOpen: true,
      assistantOpen: true,
      agentFullWidth: false,
    });
  }, [updatePrefs]);

  return { prefs, updatePrefs, resetColumnWidths };
}
