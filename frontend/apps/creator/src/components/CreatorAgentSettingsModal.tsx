import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CatalogDefinition, CatalogWorkflow, LlmModel } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import {
  toModelCapabilitySpecs,
  useAgentModelPreferences,
  WorkbenchSettingsModal,
} from "../features/agent-workbench";

export interface CreatorAgentSettingsModalProps {
  open: boolean;
  onClose: () => void;
  models?: LlmModel[];
  definitions?: CatalogDefinition[];
  workflows?: CatalogWorkflow[];
}

export const CreatorAgentSettingsModal: React.FC<CreatorAgentSettingsModalProps> = ({
  open,
  onClose,
  models: propModels,
  definitions: propDefinitions,
  workflows: propWorkflows,
}) => {
  const {
    prefs,
    updatePrefs,
    resetColumnWidths,
    loading: prefsLoading,
    saving: prefsSaving,
    saved: prefsSaved,
    error: prefsError,
    clearSaved,
    loadPreferences,
    savePreferences,
  } = useAgentModelPreferences();

  const [fetchedModels, setFetchedModels] = useState<LlmModel[]>([]);
  const [fetchedDefs, setFetchedDefs] = useState<CatalogDefinition[]>([]);
  const [fetchedWorkflows, setFetchedWorkflows] = useState<CatalogWorkflow[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const fetchGenRef = useRef(0);

  const loadAll = useCallback(async () => {
    const gen = ++fetchGenRef.current;
    setCatalogLoading(true);
    setCatalogError(null);
    const api = getApiSDK();
    try {
      const [modelsRes, defsRes, wfRes] = await Promise.allSettled([
        propModels && propModels.length > 0 ? Promise.resolve(propModels) : api.llm.listModels({ limit: 50 }),
        propDefinitions && propDefinitions.length > 0
          ? Promise.resolve(propDefinitions)
          : api.agent.listCatalogDefinitions(),
        propWorkflows && propWorkflows.length > 0
          ? Promise.resolve(propWorkflows)
          : api.agent.listCatalogWorkflows(),
        loadPreferences(),
      ]);
      if (gen !== fetchGenRef.current) return;
      if (modelsRes.status === "fulfilled") setFetchedModels(modelsRes.value);
      else setCatalogError(modelsRes.reason);
      if (defsRes.status === "fulfilled") setFetchedDefs(defsRes.value);
      else if (modelsRes.status === "fulfilled") setCatalogError(defsRes.reason);
      if (wfRes.status === "fulfilled") setFetchedWorkflows(wfRes.value);
    } finally {
      if (gen === fetchGenRef.current) {
        setCatalogLoading(false);
      }
    }
  }, [propModels, propDefinitions, propWorkflows, loadPreferences]);

  useEffect(() => {
    if (!open) return;
    clearSaved();
    void loadAll();
  }, [open, clearSaved, loadAll]);

  const effectiveModels = useMemo(
    () => toModelCapabilitySpecs(propModels && propModels.length > 0 ? propModels : fetchedModels),
    [propModels, fetchedModels]
  );
  const selectedModel = useMemo(
    () => effectiveModels.find((m) => m.id === prefs.modelId) ?? null,
    [effectiveModels, prefs.modelId]
  );
  const effectiveDefs =
    propDefinitions && propDefinitions.length > 0 ? propDefinitions : fetchedDefs;
  const effectiveWorkflows =
    propWorkflows && propWorkflows.length > 0 ? propWorkflows : fetchedWorkflows;

  return (
    <WorkbenchSettingsModal
      open={open}
      prefs={prefs}
      initialTab="agent"
      models={effectiveModels}
      selectedModel={selectedModel}
      selectionInvalid={
        effectiveModels.length > 0 && Boolean(prefs.modelId) && !selectedModel
      }
      definitions={effectiveDefs}
      workflows={effectiveWorkflows}
      agentPrefsLoading={prefsLoading || catalogLoading}
      agentPrefsSaving={prefsSaving}
      agentPrefsSaved={prefsSaved}
      agentPrefsError={prefsError ?? catalogError}
      onSaveAgentPrefs={savePreferences}
      onUpdate={updatePrefs}
      onResetWidths={resetColumnWidths}
      onClose={onClose}
    />
  );
};
