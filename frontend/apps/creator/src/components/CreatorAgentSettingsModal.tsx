import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CatalogDefinition, CatalogWorkflow, LlmModel } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { getCreatorWalletSummary, type CreatorWalletSummary } from "../api/llm";
import {
  toDecisionModelSpecs,
  toModelCapabilitySpecs,
  useAgentModelPreferences,
  WorkbenchSettingsModal,
  type WorkbenchSettingsTab,
} from "../features/agent-workbench";

export interface CreatorAgentSettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: WorkbenchSettingsTab;
  novelId?: string | null;
  models?: LlmModel[];
  definitions?: CatalogDefinition[];
  workflows?: CatalogWorkflow[];
}

export const CreatorAgentSettingsModal: React.FC<CreatorAgentSettingsModalProps> = ({
  open,
  onClose,
  initialTab = "agent",
  novelId,
  models: propModels,
  definitions: propDefinitions,
  workflows: propWorkflows,
}) => {
  const {
    prefs,
    updatePrefs,
    resetColumnWidths,
    scopeMode,
    setScopeMode,
    workspacePrefs,
    loading: prefsLoading,
    saving: prefsSaving,
    saved: prefsSaved,
    error: prefsError,
    clearSaved,
    loadPreferences,
    savePreferences,
    savePreferencesBundle,
    resetToPlatformDefault,
  } = useAgentModelPreferences({ novelId });

  const [fetchedModels, setFetchedModels] = useState<LlmModel[]>([]);
  const [fetchedDefs, setFetchedDefs] = useState<CatalogDefinition[]>([]);
  const [fetchedWorkflows, setFetchedWorkflows] = useState<CatalogWorkflow[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);

  const [wallet, setWallet] = useState<CreatorWalletSummary | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState<unknown>(null);

  const fetchGenRef = useRef(0);

  const refreshWallet = useCallback(async () => {
    setWalletLoading(true);
    setWalletError(null);
    try {
      const summary = await getCreatorWalletSummary();
      setWallet(summary);
    } catch (err) {
      setWalletError(err);
    } finally {
      setWalletLoading(false);
    }
  }, []);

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
        refreshWallet(),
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
  }, [propModels, propDefinitions, propWorkflows, loadPreferences, refreshWallet]);

  useEffect(() => {
    if (!open) return;
    clearSaved();
    void loadAll();
  }, [open, clearSaved, loadAll]);

  const rawModels = useMemo(
    () => (propModels && propModels.length > 0 ? propModels : fetchedModels),
    [propModels, fetchedModels]
  );
  const effectiveModels = useMemo(() => toModelCapabilitySpecs(rawModels), [rawModels]);
  const decisionModels = useMemo(() => toDecisionModelSpecs(rawModels), [rawModels]);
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
      initialTab={initialTab}
      novelId={novelId}
      prefScope={scopeMode}
      onChangePrefScope={setScopeMode}
      models={effectiveModels}
      decisionModels={decisionModels}
      selectedModel={selectedModel}
      selectionInvalid={
        effectiveModels.length > 0 && Boolean(prefs.modelId) && !selectedModel
      }
      definitions={effectiveDefs}
      workflows={effectiveWorkflows}
      workspacePrefs={workspacePrefs}
      agentPrefsLoading={prefsLoading || catalogLoading}
      agentPrefsSaving={prefsSaving}
      agentPrefsSaved={prefsSaved}
      agentPrefsError={prefsError ?? catalogError}
      onSaveAgentPrefs={savePreferences}
      onSavePreferencesBundle={savePreferencesBundle}
      onResetPlatformDefaults={resetToPlatformDefault}
      wallet={wallet}
      walletLoading={walletLoading}
      walletError={walletError}
      onRefreshWallet={() => void refreshWallet()}
      onUpdate={updatePrefs}
      onResetWidths={resetColumnWidths}
      onClose={onClose}
    />
  );
};
