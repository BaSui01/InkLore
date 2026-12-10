import { useCallback, useRef, useState } from "react";
import type { CreatorAgentPreference } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import {
  mergeServerAgentPrefs,
  useWorkbenchPrefs,
  type AgentModelOverridePref,
} from "./useWorkbenchPrefs";

export function toCreatorPreferencePayload(
  map: Record<string, AgentModelOverridePref>
): CreatorAgentPreference[] {
  const items: CreatorAgentPreference[] = [];
  for (const [defId, val] of Object.entries(map)) {
    if (!defId || !val) continue;
    const modelId = val.modelId?.trim() || "";
    const thinking = val.thinkingEffort || "";
    const tier = val.serviceTier || "";
    if (!modelId && !thinking && !tier) continue;
    items.push({
      definition_id: defId,
      model_id: modelId || null,
      thinking_enabled: thinking === "off" ? false : thinking ? true : null,
      reasoning_effort: thinking,
      service_tier: tier,
    });
  }
  return items;
}

export function useAgentModelPreferences() {
  const { prefs, updatePrefs, resetColumnWidths } = useWorkbenchPrefs();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const loadGenRef = useRef(0);

  const loadPreferences = useCallback(async () => {
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const serverItems = await getApiSDK().agent.listPreferences();
      if (gen !== loadGenRef.current) return null;
      const merged = mergeServerAgentPrefs(serverItems);
      updatePrefs({ agentModelPrefs: merged });
      return merged;
    } catch (cause) {
      if (gen === loadGenRef.current) {
        setError(cause);
      }
      return null;
    } finally {
      if (gen === loadGenRef.current) {
        setLoading(false);
      }
    }
  }, [updatePrefs]);

  const savePreferences = useCallback(
    async (nextMap: Record<string, AgentModelOverridePref>) => {
      setSaving(true);
      setError(null);
      setSaved(false);
      try {
        const payload = toCreatorPreferencePayload(nextMap);
        const savedItems = await getApiSDK().agent.savePreferences(payload);
        const merged = mergeServerAgentPrefs(savedItems);
        updatePrefs({ agentModelPrefs: merged });
        setSaved(true);
      } catch (cause) {
        setError(cause);
        throw cause;
      } finally {
        setSaving(false);
      }
    },
    [updatePrefs]
  );

  const clearSaved = useCallback(() => setSaved(false), []);

  return {
    prefs,
    updatePrefs,
    resetColumnWidths,
    loading,
    saving,
    error,
    saved,
    clearSaved,
    loadPreferences,
    savePreferences,
  };
}
