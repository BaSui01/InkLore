import type { CatalogDefinition, CatalogWorkflow } from "@inklore/contracts";

export type OrchestrationScene = "workspace" | "chapter";
export type OrchestrationSelectionMode = "auto" | "workflow" | "manual";

const WORKSPACE_TASK_KINDS = new Set([
  "outline_suggest",
  "worldview_suggest",
  "inspiration_analyze",
]);

const CHAPTER_TASK_KINDS = new Set([
  "chapter_draft",
  "chapter_rewrite",
  "compliance_audit",
  "compliance_rewrite",
]);

export function isWorkspaceCapableDefinition(
  def: Pick<CatalogDefinition, "task_kinds">
): boolean {
  return (def.task_kinds || []).some((kind) => WORKSPACE_TASK_KINDS.has(kind));
}

export function isChapterCapableDefinition(
  def: Pick<CatalogDefinition, "task_kinds">
): boolean {
  return (def.task_kinds || []).some((kind) => CHAPTER_TASK_KINDS.has(kind));
}

export function isDefinitionCompatibleWithScene(
  def: Pick<CatalogDefinition, "task_kinds">,
  scene: OrchestrationScene
): boolean {
  if (scene === "chapter") return true;
  return isWorkspaceCapableDefinition(def);
}

export function isOrchestratorDefinition(
  def: Pick<
    CatalogDefinition,
    "is_orchestrator" | "is_default_orchestrator" | "can_delegate" | "node_role"
  >
): boolean {
  return Boolean(
    def.is_default_orchestrator ||
      def.is_orchestrator ||
      def.can_delegate ||
      def.node_role === "supervisor"
  );
}

export function isWorkflowCompatibleWithScene(
  wf: Pick<CatalogWorkflow, "scene" | "task_kinds">,
  scene: OrchestrationScene
): boolean {
  if (scene === "chapter") return true;
  if (wf.scene === "workspace") return true;
  if (wf.scene === "chapter") return false;
  const kinds = wf.task_kinds || [];
  if (kinds.length === 0) return true;
  return kinds.some((kind) => WORKSPACE_TASK_KINDS.has(kind));
}

export function resolveDefaultOrchestrator(
  definitions: CatalogDefinition[],
  scene: OrchestrationScene
): CatalogDefinition | null {
  if (definitions.length === 0) return null;
  const compatible = definitions.filter((def) =>
    isDefinitionCompatibleWithScene(def, scene)
  );
  const pool = compatible.length > 0 ? compatible : definitions;

  return (
    pool.find((def) => def.definition_key === "chief_orchestrator") ??
    pool.find((def) => def.is_default_orchestrator) ??
    pool.find((def) => def.is_orchestrator) ??
    pool.find((def) => def.can_delegate || def.node_role === "supervisor") ??
    pool[0] ??
    definitions.find((def) => def.definition_key === "chief_orchestrator") ??
    definitions.find((def) => def.is_default_orchestrator) ??
    definitions[0] ??
    null
  );
}

export function resolveDefaultWorkflow(
  workflows: CatalogWorkflow[],
  orchestrator: CatalogDefinition | null,
  scene: OrchestrationScene
): CatalogWorkflow | null {
  if (workflows.length === 0) return null;
  if (orchestrator?.default_workflow_id) {
    const bound = workflows.find(
      (wf) =>
        wf.id === orchestrator.default_workflow_id &&
        isWorkflowCompatibleWithScene(wf, scene)
    );
    if (bound) return bound;
  }

  // Dedicated Lead Orchestrator (e.g. chief_orchestrator) orchestrates dynamically
  // via list_subagents + delegate_subagent unless bound to an explicit default_workflow_id.
  if (orchestrator?.is_default_orchestrator || orchestrator?.can_delegate) {
    return null;
  }

  const exactSceneDefault = workflows.find(
    (wf) =>
      wf.is_default &&
      wf.scene === scene &&
      isWorkflowCompatibleWithScene(wf, scene)
  );
  if (exactSceneDefault) return exactSceneDefault;

  const generalDefault = workflows.find(
    (wf) =>
      wf.is_default &&
      (!wf.scene || wf.scene === "general") &&
      isWorkflowCompatibleWithScene(wf, scene)
  );
  return generalDefault ?? null;
}

export function sortCatalogDefinitions(
  definitions: CatalogDefinition[],
  scene: OrchestrationScene
): CatalogDefinition[] {
  return [...definitions].sort((a, b) => {
    const aCompat = isDefinitionCompatibleWithScene(a, scene) ? 0 : 1;
    const bCompat = isDefinitionCompatibleWithScene(b, scene) ? 0 : 1;
    if (aCompat !== bCompat) return aCompat - bCompat;

    const aDefault = a.is_default_orchestrator ? 0 : isOrchestratorDefinition(a) ? 1 : 2;
    const bDefault = b.is_default_orchestrator ? 0 : isOrchestratorDefinition(b) ? 1 : 2;
    if (aDefault !== bDefault) return aDefault - bDefault;

    if (scene === "chapter") {
      const aChapter = a.node_role === "writer" || isChapterCapableDefinition(a) ? 0 : 1;
      const bChapter = b.node_role === "writer" || isChapterCapableDefinition(b) ? 0 : 1;
      if (aChapter !== bChapter) return aChapter - bChapter;
    }

    return 0;
  });
}

export function sortCatalogWorkflows(
  workflows: CatalogWorkflow[],
  scene: OrchestrationScene
): CatalogWorkflow[] {
  return [...workflows].sort((a, b) => {
    const aCompat = isWorkflowCompatibleWithScene(a, scene) ? 0 : 1;
    const bCompat = isWorkflowCompatibleWithScene(b, scene) ? 0 : 1;
    if (aCompat !== bCompat) return aCompat - bCompat;

    const aScore = a.is_default && a.scene === scene ? 0 : a.is_default ? 1 : a.scene === scene ? 2 : 3;
    const bScore = b.is_default && b.scene === scene ? 0 : b.is_default ? 1 : b.scene === scene ? 2 : 3;
    return aScore - bScore;
  });
}
