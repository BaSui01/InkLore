import { useCallback, useEffect, useState } from "react";
import type { CreatorAgentPreference, CreatorWorkspacePreferences } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import {
  mergeServerAgentPrefs,
  useWorkbenchPrefs,
  type AgentModelOverridePref,
} from "./useWorkbenchPrefs";
import type { ServiceTier, ThinkingEffort } from "../types";

export type PreferenceScopeMode = "global" | "novel";

export const DEFAULT_WORKSPACE_PREFS: CreatorWorkspacePreferences = {
  decision_model_id: "",
  approval_mode: "decision_auto",
  web_search_enabled: true,
  mcp_enabled: true,
  temperature: null,
  max_budget_micros: null,
  chapter_min_words: 1500,
  chapter_target_words: 2500,
  chapter_max_words: 4000,
};

function toServerAgentPrefs(
  map: Record<string, AgentModelOverridePref>
): CreatorAgentPreference[] {
  const result: CreatorAgentPreference[] = [];
  for (const [definition_id, ov] of Object.entries(map)) {
    if (!definition_id) continue;
    const model_id = ov.modelId ? ov.modelId : null;
    const reasoning_effort = ov.thinkingEffort || undefined;
    const thinking_enabled =
      ov.thinkingEffort !== "" ? ov.thinkingEffort !== "off" : null;
    const service_tier = ov.serviceTier || undefined;
    if (!model_id && !reasoning_effort && !service_tier) continue;
    result.push({
      definition_id,
      model_id,
      thinking_enabled,
      reasoning_effort: reasoning_effort as CreatorAgentPreference["reasoning_effort"],
      service_tier: service_tier as CreatorAgentPreference["service_tier"],
    });
  }
  return result;
}

export interface UseAgentModelPreferencesOptions {
  novelId?: string | null;
}

/**
 * Bridges local workbench prefs with backend /v1/agents/preferences persistence
 * across global and optional per-novel inheritance scopes.
 */
export function useAgentModelPreferences(options?: UseAgentModelPreferencesOptions) {
  const novelId = options?.novelId?.trim() || undefined;
  const { prefs, updatePrefs, resetColumnWidths } = useWorkbenchPrefs();
  const [scopeMode, setScopeMode] = useState<PreferenceScopeMode>(novelId ? "novel" : "global");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [workspacePrefs, setWorkspacePrefs] = useState<CreatorWorkspacePreferences>(
    DEFAULT_WORKSPACE_PREFS
  );
  const [effectiveWorkspacePrefs, setEffectiveWorkspacePrefs] = useState<CreatorWorkspacePreferences>(
    DEFAULT_WORKSPACE_PREFS
  );

  useEffect(() => {
    if (!novelId && scopeMode === "novel") {
      setScopeMode("global");
    }
  }, [novelId, scopeMode]);

  const applyEffectiveGlobalPatch = useCallback(
    (effectiveWs: CreatorWorkspacePreferences | undefined, itemsMap: Record<string, AgentModelOverridePref>) => {
      const patch: Parameters<typeof updatePrefs>[0] = {
        agentModelPrefs: itemsMap,
      };
      if (effectiveWs?.lead_model_id) {
        patch.modelId = effectiveWs.lead_model_id;
      }
      if (effectiveWs?.reasoning_effort) {
        patch.thinkingEffort = effectiveWs.reasoning_effort as ThinkingEffort;
      }
      if (effectiveWs?.service_tier) {
        patch.serviceTier = effectiveWs.service_tier as ServiceTier;
      }
      if (typeof effectiveWs?.chapter_min_words === "number" && effectiveWs.chapter_min_words >= 200) {
        patch.chapterMinWords = Math.round(effectiveWs.chapter_min_words);
      }
      if (typeof effectiveWs?.chapter_target_words === "number" && effectiveWs.chapter_target_words >= 300) {
        patch.chapterTargetWords = Math.round(effectiveWs.chapter_target_words);
      }
      if (typeof effectiveWs?.chapter_max_words === "number" && effectiveWs.chapter_max_words >= 500) {
        patch.chapterMaxWords = Math.round(effectiveWs.chapter_max_words);
      }
      updatePrefs(patch);
    },
    [updatePrefs]
  );

  const loadPreferences = useCallback(
    async (overrideScope?: PreferenceScopeMode) => {
      const activeScope = overrideScope ?? scopeMode;
      const queryNovelId = activeScope === "novel" && novelId ? novelId : undefined;
      setLoading(true);
      setError(null);
      try {
        const bundle = await getApiSDK().agent.listPreferencesBundle(queryNovelId);
        const mergedMap = mergeServerAgentPrefs(bundle.effective_items ?? bundle.items ?? []);
        const ws = bundle.workspace ?? DEFAULT_WORKSPACE_PREFS;
        const effectiveWs = bundle.effective_workspace ?? ws ?? DEFAULT_WORKSPACE_PREFS;
        setWorkspacePrefs({ ...DEFAULT_WORKSPACE_PREFS, ...ws });
        setEffectiveWorkspacePrefs({ ...DEFAULT_WORKSPACE_PREFS, ...effectiveWs });
        applyEffectiveGlobalPatch(effectiveWs, mergedMap);
        return bundle;
      } catch (err) {
        setError(err);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [applyEffectiveGlobalPatch, novelId, scopeMode]
  );

  const savePreferencesBundle = useCallback(
    async (
      nextMap: Record<string, AgentModelOverridePref>,
      nextWorkspace?: CreatorWorkspacePreferences,
      overrideScope?: PreferenceScopeMode
    ) => {
      const activeScope = overrideScope ?? scopeMode;
      const targetNovelId = activeScope === "novel" && novelId ? novelId : undefined;
      setSaving(true);
      setSaved(false);
      setError(null);
      try {
        const payload = toServerAgentPrefs(nextMap);
        const wsPayload: CreatorWorkspacePreferences = {
          ...(nextWorkspace ?? workspacePrefs),
        };
        const bundle = await getApiSDK().agent.savePreferencesBundle({
          ...(targetNovelId ? { novel_id: targetNovelId } : {}),
          items: payload,
          workspace: wsPayload,
        });
        const mergedMap = mergeServerAgentPrefs(bundle.effective_items ?? bundle.items ?? []);
        const ws = bundle.workspace ?? wsPayload;
        const effectiveWs = bundle.effective_workspace ?? ws ?? DEFAULT_WORKSPACE_PREFS;
        setWorkspacePrefs({ ...DEFAULT_WORKSPACE_PREFS, ...ws });
        setEffectiveWorkspacePrefs({ ...DEFAULT_WORKSPACE_PREFS, ...effectiveWs });
        applyEffectiveGlobalPatch(effectiveWs, mergedMap);
        setSaved(true);
        return bundle;
      } catch (err) {
        setError(err);
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [applyEffectiveGlobalPatch, novelId, scopeMode, workspacePrefs]
  );

  const savePreferences = useCallback(
    async (nextMap: Record<string, AgentModelOverridePref>) => {
      return savePreferencesBundle(nextMap);
    },
    [savePreferencesBundle]
  );

  const resetToPlatformDefault = useCallback(async () => {
    const cleanWs: CreatorWorkspacePreferences = {
      ...DEFAULT_WORKSPACE_PREFS,
      lead_model_id: "",
      reasoning_effort: "",
      service_tier: "",
      thinking_enabled: undefined,
    };
    return savePreferencesBundle({}, cleanWs);
  }, [savePreferencesBundle]);

  const changeScopeMode = useCallback(
    (nextScope: PreferenceScopeMode) => {
      setScopeMode(nextScope);
      setSaved(false);
      void loadPreferences(nextScope);
    },
    [loadPreferences]
  );

  const clearSaved = useCallback(() => {
    setSaved(false);
    setError(null);
  }, []);

  return {
    prefs,
    updatePrefs,
    resetColumnWidths,
    scopeMode,
    setScopeMode: changeScopeMode,
    workspacePrefs,
    effectiveWorkspacePrefs,
    loading,
    saving,
    saved,
    error,
    clearSaved,
    loadPreferences,
    savePreferences,
    savePreferencesBundle,
    resetToPlatformDefault,
  };
}
