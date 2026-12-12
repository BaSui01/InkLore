import {
  Activity,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Circle,
  Compass,
  Feather,
  Globe,
  Layers,
  Library,
  Sparkles,
  X,
} from "lucide-react";
import {
  type AgentApprovalMode,
  type CatalogDefinition,
  type CatalogWorkflow,
  type LlmModel,
  type Novel,
} from "@inklore/contracts";
import { Button, SegmentedControl, isImeComposing } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import {
  isDefinitionCompatibleWithScene,
  isOrchestratorDefinition,
  isWorkflowCompatibleWithScene,
  ModelCapabilityCascade,
  resolveDefaultOrchestrator,
  resolveEffectiveAgentModel,
  RunPipelineTrack,
  sortCatalogDefinitions,
  sortCatalogWorkflows,
  THINK_LABELS,
  TIER_LABELS,
  toDecisionModelSpecs,
  toModelCapabilitySpecs,
  useWorkbenchPrefs,
  WorkbenchOrchestratorDropdown,
  type OrchestrationSelectionMode,
} from "../../features/agent-workbench";
import { HomeApprovalModeDropdown } from "./HomeComposerDropdowns";

export interface HomeWorkspaceHubProps {
  displayName: string;
  idea: string;
  onIdeaChange: (idea: string) => void;
  onStartWriter: () => void;
  onOpenDirectCreate: (role?: "architect" | "writer") => void;
  onOpenDocs: () => void;
  latestNovel?: Novel;
  novelsCount: number;
  loading: boolean;
  unavailable: boolean;
  offline: boolean;
  showChecklist: boolean;
  onToggleChecklist: (visible: boolean) => void;
  onOpenNovel: (novelId: string) => void;
  onOpenTool: (view: "outline" | "worldview" | "analysis" | "knowledge", novelId?: string) => void;
  models: LlmModel[];
  modelsLoaded?: boolean;
  modelsError?: unknown;
  definitions: CatalogDefinition[];
  workflows?: CatalogWorkflow[];
  orchestrationMode: OrchestrationSelectionMode;
  selectedDefinitionId: string;
  selectedWorkflowId: string;
  onSelectAutoMode: () => void;
  onSelectDefinition: (id: string) => void;
  onSelectWorkflow: (id: string) => void;
  approvalMode: AgentApprovalMode;
  onSelectApprovalMode: (mode: AgentApprovalMode) => void;
  onOpenAgentSettings?: () => void;
}

export function HomeWorkspaceHub({
  displayName,
  idea,
  onIdeaChange,
  onStartWriter,
  onOpenDirectCreate,
  onOpenDocs,
  latestNovel,
  novelsCount,
  loading,
  unavailable,
  offline,
  showChecklist,
  onToggleChecklist,
  onOpenNovel,
  onOpenTool,
  models,
  modelsLoaded = true,
  modelsError = null,
  definitions,
  workflows = [],
  orchestrationMode,
  selectedDefinitionId,
  selectedWorkflowId,
  onSelectAutoMode,
  onSelectDefinition,
  onSelectWorkflow,
  approvalMode,
  onSelectApprovalMode,
  onOpenAgentSettings,
}: HomeWorkspaceHubProps) {
  const { t, locale } = useI18n();
  const { prefs, updatePrefs } = useWorkbenchPrefs();
  const modelSpecs = toModelCapabilitySpecs(models);
  const decisionModelSpecs = toDecisionModelSpecs(models);
  const autoModelDef = resolveDefaultOrchestrator(definitions, "workspace");
  const autoModelDefId = autoModelDef?.id ?? "";
  const effectiveModelDefId =
    orchestrationMode === "manual" && selectedDefinitionId
      ? selectedDefinitionId
      : autoModelDefId;
  const effectiveSelection = resolveEffectiveAgentModel(
    prefs,
    effectiveModelDefId,
    modelSpecs
  );
  const selectedModel = effectiveSelection.model;
  const effectiveModelId = effectiveSelection.modelId;
  const noModelsAvailable = modelsLoaded && modelSpecs.length === 0;
  const selectionInvalid =
    modelsLoaded && modelSpecs.length > 0 && Boolean(effectiveSelection.modelId) && !selectedModel;
  const number = new Intl.NumberFormat(locale);
  const homeScene = latestNovel?.id ? "chapter" : "workspace";
  const selectedWorkflow =
    orchestrationMode === "workflow" && selectedWorkflowId
      ? workflows.find((w) => w.id === selectedWorkflowId) ?? null
      : null;

  const handleHomeModeSwitch = (nextMode: OrchestrationSelectionMode) => {
    if (nextMode === orchestrationMode) return;
    if (nextMode === "auto") {
      onSelectAutoMode();
      return;
    }
    if (nextMode === "manual") {
      const sorted = sortCatalogDefinitions(definitions, homeScene);
      const spec =
        sorted.find((d) => !isOrchestratorDefinition(d) && isDefinitionCompatibleWithScene(d, homeScene)) ??
        sorted.find((d) => !isOrchestratorDefinition(d)) ??
        sorted[0];
      if (spec) onSelectDefinition(spec.id);
      return;
    }
    const sortedWfs = sortCatalogWorkflows(workflows, homeScene);
    const wf =
      sortedWfs.find((w) => w.id === selectedWorkflowId && isWorkflowCompatibleWithScene(w, homeScene)) ??
      sortedWfs.find((w) => w.is_default && isWorkflowCompatibleWithScene(w, homeScene)) ??
      sortedWfs.find((w) => isWorkflowCompatibleWithScene(w, homeScene)) ??
      sortedWfs[0];
    if (wf) onSelectWorkflow(wf.id);
  };

  const hasBook = novelsCount > 0;
  const pct =
    latestNovel && latestNovel.target_words > 0
      ? Math.min(100, Math.round((latestNovel.word_count / latestNovel.target_words) * 100))
      : null;

  return (
    <section className="home-hub home-container" aria-labelledby="home-hub-title">
      <div className="home-hub-grid">
        <div className="home-hub-command">
          <div className="home-hub-head">
            <div>
              <h1 id="home-hub-title">{t("home.hub.greeting", displayName)}</h1>
            </div>
            <div className="home-hub-head-actions">
              {!showChecklist && (
                <button type="button" className="home-chip-btn" onClick={() => onToggleChecklist(true)}>
                  <Compass size={14} aria-hidden="true" />
                  {t("home.hub.showChecklist")}
                </button>
              )}
            </div>
          </div>

          <div className="home-composer home-composer--compact">
            <div className="home-composer-heading">
              <Feather size={16} aria-hidden="true" />
              <label htmlFor="home-idea">{t("home.ideaLabel")}</label>
              <span>{t("home.ideaBadge")}</span>
              <div className="ml-auto">
                <SegmentedControl
                  size="sm"
                  ariaLabel={t("agentWorkbench.modeSwitcherLabel")}
                  value={orchestrationMode}
                  onChange={handleHomeModeSwitch}
                  options={[
                    { value: "auto", label: t("agentWorkbench.modeAutoShort") },
                    {
                      value: "manual",
                      label: t("agentWorkbench.modeManualShort"),
                      disabled: offline || definitions.length === 0,
                    },
                    {
                      value: "workflow",
                      label: t("agentWorkbench.modeWorkflowShort"),
                      disabled: offline || workflows.length === 0,
                    },
                  ]}
                />
              </div>
            </div>
            <textarea
              id="home-idea"
              value={idea}
              onChange={(event) => onIdeaChange(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                  event.preventDefault();
                  if (!offline) onStartWriter();
                }
              }}
              rows={2}
              placeholder={t("home.ideaPlaceholder")}
            />
            <div className="home-composer-footer">
              <div className="home-composer-controls">
                <WorkbenchOrchestratorDropdown
                  definitions={definitions}
                  workflows={workflows}
                  mode={orchestrationMode}
                  definitionId={selectedDefinitionId || autoModelDefId}
                  workflowId={selectedWorkflowId}
                  models={modelSpecs}
                  agentModelPrefs={prefs.agentModelPrefs}
                  hasChapterResource={Boolean(latestNovel?.id)}
                  preferredPlacement="down"
                  disabled={offline}
                  onSelectAutoMode={onSelectAutoMode}
                  onSelectDefinition={onSelectDefinition}
                  onSelectWorkflow={onSelectWorkflow}
                />
                <HomeApprovalModeDropdown
                  approvalMode={approvalMode}
                  onSelectApprovalMode={onSelectApprovalMode}
                  disabled={offline}
                  hasPlatformDecisionModel={decisionModelSpecs.length > 0}
                  onOpenReviewerSettings={onOpenAgentSettings}
                />
                <ModelCapabilityCascade
                  models={modelSpecs}
                  selectedModelId={effectiveModelId}
                  selectedThinking={effectiveSelection.thinkingEffort}
                  selectedTier={effectiveSelection.serviceTier}
                  thinkTitle="思考强度"
                  tierTitle="响应档位"
                  thinkLabels={THINK_LABELS}
                  tierLabels={TIER_LABELS}
                  selectionInvalid={selectionInvalid}
                  loading={!modelsLoaded && !modelsError}
                  preferredPlacement="down"
                  onSelect={({ modelId, thinkingEffort, serviceTier }) => {
                    if (effectiveModelDefId && prefs.agentModelPrefs?.[effectiveModelDefId]) {
                      updatePrefs({
                        agentModelPrefs: {
                          ...prefs.agentModelPrefs,
                          [effectiveModelDefId]: { modelId, thinkingEffort, serviceTier },
                        },
                      });
                    } else {
                      updatePrefs({ modelId, thinkingEffort, serviceTier });
                    }
                  }}
                />
                {noModelsAvailable ? (
                  <span className="text-[11px] font-medium text-[var(--status-warning)]" role="status">
                    {t("agentWorkbench.noModelsAvailable")}
                  </span>
                ) : selectionInvalid ? (
                  <span className="text-[11px] font-medium text-[var(--status-danger)]" role="status">
                    {t("agentWorkbench.modelSelectionInvalid")}
                  </span>
                ) : null}
              </div>
              <div className="home-hub-create-pair">
                <Button
                  type="button"
                  className="home-button home-button-secondary home-hub-action-btn"
                  onClick={() => onOpenDirectCreate("architect")}
                  disabled={offline}
                  title={offline ? t("home.offlineActionTip") : t("home.quickCreateTip")}
                  icon={<Compass size={15} />}
                >
                  {t("home.quickCreate")}
                </Button>
                <Button
                  type="button"
                  className="home-button home-button-primary home-hub-action-btn"
                  onClick={onStartWriter}
                  disabled={offline}
                  title={offline ? t("home.offlineActionTip") : t("home.newBookTip")}
                  icon={<Sparkles size={15} />}
                >
                  {t("home.startWorkspaceRun")}
                </Button>
              </div>
            </div>
            {selectedWorkflow?.nodes && selectedWorkflow.nodes.length > 0 ? (
              <div className="mt-2 pt-2 border-t border-[var(--border-subtle)]/75">
                <RunPipelineTrack
                  isBlueprint
                  workflow={selectedWorkflow}
                  nodes={[]}
                  definitions={definitions}
                  modelSpecs={modelSpecs}
                  defaultModel={selectedModel}
                  agentModelPrefs={prefs.agentModelPrefs}
                  animPack={prefs.animPack}
                />
              </div>
            ) : null}
          </div>
        </div>

        <aside className="home-hub-resume" aria-busy={loading}>
          <div className="home-hub-resume-top">
            <span className="home-latest-icon" aria-hidden="true">
              <BookOpen size={16} />
            </span>
            <span>{t("home.hub.resumeLabel")}</span>
          </div>

          {loading ? (
            <div className="home-hub-resume-loading" role="status">
              <div className="home-skeleton-line is-lg" />
              <div className="home-skeleton-line is-md" />
              <div className="home-skeleton-line is-sm" />
            </div>
          ) : unavailable ? (
            <div className="home-hub-resume-empty">
              <h2>{t("home.error.title")}</h2>
              <p>{t("home.previewError")}</p>
            </div>
          ) : latestNovel ? (
            <>
              <div className="home-hub-resume-body">
                <h2>{latestNovel.title}</h2>
                <p>{latestNovel.logline?.trim() || latestNovel.summary || t("home.noSummary")}</p>
              </div>

              <div className="home-hub-progress">
                <span>
                  {pct !== null
                    ? t(
                        "home.hub.goalPct",
                        String(pct),
                        number.format(latestNovel.word_count),
                        number.format(latestNovel.target_words)
                      )
                    : t("home.hub.noGoal", number.format(latestNovel.word_count))}
                </span>
                {pct !== null && (
                  <div className="home-hub-progress-track" aria-hidden="true">
                    <div className="home-hub-progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                )}
              </div>

              <div className="home-hub-resume-actions">
                <Button
                  type="button"
                  className="home-button home-button-primary home-button-sm"
                  onClick={() => onOpenNovel(latestNovel.id)}
                  icon={<Feather size={15} />}
                >
                  {t("home.continue")}
                  <ArrowRight size={14} aria-hidden="true" />
                </Button>
                <div className="home-hub-mini-tools">
                  <button
                    type="button"
                    onClick={() => onOpenTool("outline", latestNovel.id)}
                    title={t("home.tool.outline")}
                  >
                    <Layers size={14} aria-hidden="true" />
                    {t("home.tool.outline")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenTool("worldview", latestNovel.id)}
                    title={t("home.tool.worldview")}
                  >
                    <Globe size={14} aria-hidden="true" />
                    {t("home.tool.worldview")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenTool("knowledge", latestNovel.id)}
                    title={t("home.tool.knowledge")}
                  >
                    <Library size={14} aria-hidden="true" />
                    {t("home.nav.knowledge")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenTool("analysis", latestNovel.id)}
                    title={t("home.tool.analysis")}
                  >
                    <Activity size={14} aria-hidden="true" />
                    {t("home.tool.analysis")}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="home-hub-resume-empty">
              <h2>{t("home.firstBook")}</h2>
              <p>{t("home.firstBookHint")}</p>
              <div className="home-hub-resume-actions">
                <Button
                  type="button"
                  className="home-button home-button-primary home-button-sm"
                  onClick={() => onOpenDirectCreate("architect")}
                  disabled={offline}
                >
                  {t("home.quickCreate")}
                </Button>
                <button type="button" className="home-text-button" onClick={onOpenDocs}>
                  {t("home.hub.onboarding.openDocs")}
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>

      {showChecklist && (
        <div className="home-onboarding" role="region" aria-label={t("home.hub.onboarding.title")}>
          <div className="home-onboarding-head">
            <div>
              <h2>{t("home.hub.onboarding.title")}</h2>
            </div>
            <div className="home-onboarding-controls">
              <button type="button" className="home-text-button" onClick={onOpenDocs}>
                {t("home.hub.onboarding.openDocs")}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="home-chip-btn"
                onClick={() => onToggleChecklist(false)}
                aria-label={t("home.hub.onboarding.collapse")}
              >
                <X size={13} aria-hidden="true" />
                {t("home.hub.onboarding.collapse")}
              </button>
            </div>
          </div>

          <ol className="home-onboarding-steps">
            <li className={hasBook ? "is-done" : ""}>
              <button
                type="button"
                onClick={hasBook ? () => onOpenNovel(latestNovel!.id) : () => onOpenDirectCreate("architect")}
                disabled={!hasBook && offline}
              >
                {hasBook ? <CheckCircle2 size={16} aria-hidden="true" /> : <Circle size={16} aria-hidden="true" />}
                <span>{t("home.hub.onboarding.step1")}</span>
              </button>
            </li>
            <li>
              <button type="button" onClick={() => onOpenTool("outline", latestNovel?.id)}>
                <Circle size={16} aria-hidden="true" />
                <span>{t("home.hub.onboarding.step2")}</span>
              </button>
            </li>
            <li>
              <button type="button" onClick={() => onOpenTool("worldview", latestNovel?.id)}>
                <Circle size={16} aria-hidden="true" />
                <span>{t("home.hub.onboarding.step3")}</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => (latestNovel ? onOpenNovel(latestNovel.id) : onOpenDirectCreate("writer"))}
                disabled={!latestNovel && offline}
              >
                <Circle size={16} aria-hidden="true" />
                <span>{t("home.hub.onboarding.step4")}</span>
              </button>
            </li>
          </ol>
        </div>
      )}
    </section>
  );
}
