import { useMemo } from "react";
import { Workflow, Plus, Check, Crown, GitBranch } from "lucide-react";
import { AgentAvatarIcon, Badge, Button, CopyButton, ErrorPresenter, Input, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { AgentDefinitionView, AgentToolView, AgentWorkflowView } from "../api/adminApi";
import { WorkflowManifestEditor } from "./WorkflowManifestEditor";
import { getLocalizedToolName } from "./agentLabels";

export interface StandardTaskKindOption {
  value: string;
}

// The input enum is fixed by the Agent contract; the displayed labels come from i18n.
export const STANDARD_TASK_KINDS: StandardTaskKindOption[] = [
  { value: "chapter_draft" },
  { value: "chapter_rewrite" },
  { value: "outline_suggest" },
  { value: "worldview_suggest" },
  { value: "inspiration_analyze" },
  { value: "compliance_audit" },
  { value: "compliance_rewrite" },
];

export interface InspectModalProps {
  open: boolean;
  onClose: () => void;
  inspectItem: { title: string; type: "definition" | "workflow"; data: any } | null;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
}

export function AgentInspectModal({ open, onClose, inspectItem, onCopy }: InspectModalProps) {
  const { t } = useTranslation();
  const definitionDisplayFields = [
    "id",
    "revision",
    "definition_key",
    "title",
    "enabled",
    "node_role",
    "is_orchestrator",
    "is_default_orchestrator",
    "default_workflow_id",
    "can_delegate",
    "task_kinds",
    "tool_version_ids",
    "current_version_id",
    "version",
    "publication_status",
    "system_instruction",
    "created_at",
    "updated_at",
  ];
  const safeData =
    inspectItem?.type === "definition" && inspectItem.data
      ? Object.fromEntries(
          definitionDisplayFields
            .filter((key) => key in inspectItem.data)
            .map((key) => [key, inspectItem.data[key]])
        )
      : inspectItem?.data;

  const jsonPayload = useMemo(() => JSON.stringify(safeData ?? {}, null, 2), [safeData]);
  const itemKey =
    inspectItem?.type === "definition"
      ? inspectItem.data?.definition_key
      : inspectItem?.data?.workflow_key;
  const versionLabel =
    inspectItem?.data?.version != null
      ? t(
          inspectItem.type === "definition"
            ? "admin.agents.version_label"
            : "admin.agents.workflow_version_label",
          inspectItem.data.version
        )
      : undefined;

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="2xl"
      title={
        <div className="flex items-center gap-2.5 min-w-0">
          {inspectItem?.type === "definition" && (
            <AgentAvatarIcon
              definitionKey={inspectItem.data?.definition_key}
              taskKinds={inspectItem.data?.task_kinds}
              className="w-6 h-6 shrink-0"
            />
          )}
          {inspectItem?.type === "workflow" && (
            <Workflow className="w-4 h-4 text-[var(--status-success)] shrink-0" />
          )}
          <span className="truncate">{inspectItem?.title || t("admin.agents.contract_details")}</span>
        </div>
      }
      subtitle={
        itemKey || versionLabel
          ? [itemKey, versionLabel].filter(Boolean).join(" · ")
          : t("admin.agents.safe_projection_notice")
      }
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <CopyButton
            text={jsonPayload}
            label={t("admin.agents.copy_config")}
            copiedLabel={t("admin.agents.copied")}
            size="sm"
            variant="outline"
            disabled={!safeData}
            onCopied={() => safeData && onCopy(jsonPayload, "modal-copied")}
          />
          <Button variant="primary" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        {(itemKey || inspectItem?.data?.id) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {itemKey && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)]">
                <div className="min-w-0">
                  <span className="block text-[11px] text-[var(--text-muted)]">
                    {t("admin.agents.key_label")}
                  </span>
                  <code className="block text-xs font-mono text-[var(--text-primary)] truncate">
                    {itemKey}
                  </code>
                </div>
                <CopyButton text={String(itemKey)} size="icon" variant="ghost" className="h-7 w-7 shrink-0" />
              </div>
            )}
            {inspectItem?.data?.id && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)]">
                <div className="min-w-0">
                  <span className="block text-[11px] text-[var(--text-muted)]">ID</span>
                  <code className="block text-xs font-mono text-[var(--text-primary)] truncate tabular-nums">
                    {inspectItem.data.id}
                  </code>
                </div>
                <CopyButton text={String(inspectItem.data.id)} size="icon" variant="ghost" className="h-7 w-7 shrink-0" />
              </div>
            )}
          </div>
        )}

        {inspectItem?.type === "definition" && inspectItem.data?.system_instruction && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-xs text-[var(--text-secondary)]">
                {t("admin.agents.instruction_admin_only")}
              </span>
              <CopyButton
                text={String(inspectItem.data.system_instruction)}
                size="sm"
                variant="ghost"
              />
            </div>
            <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] text-xs text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap max-h-56 overflow-y-auto font-mono">
              {inspectItem.data.system_instruction}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <p className="text-[var(--text-secondary)] text-xs">{t("admin.agents.safe_projection_notice")}</p>
          {inspectItem?.data?.revision != null && (
            <Badge size="sm" variant="secondary" className="font-mono tabular-nums shrink-0">
              rev {inspectItem.data.revision}
            </Badge>
          )}
        </div>

        <pre className="p-4 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] text-[var(--text-primary)] overflow-x-auto text-xs font-mono leading-relaxed max-h-[420px] tabular-nums">
          {jsonPayload}
        </pre>
      </div>
    </Modal>
  );
}

const NODE_ROLES = ["supervisor", "structure", "writer", "polisher", "reviewer", "tool"] as const;
const WORKFLOW_SCENES = ["general", "workspace", "chapter"] as const;

export interface EditModalProps {
  open: boolean;
  onClose: () => void;
  activeTab: "definitions" | "workflows";
  editingItem: any | null;
  submitting: boolean;
  modalFormError: unknown;
  formTitle: string;
  setFormTitle: (v: string) => void;
  formEnabled: boolean;
  setFormEnabled: (v: boolean) => void;
  formInstruction: string;
  setFormInstruction: (v: string) => void;
  formTaskKinds: string[];
  setFormTaskKinds: (v: string[]) => void;
  formNodeRole: string;
  setFormNodeRole: (v: string) => void;
  formIsOrchestrator: boolean;
  setFormIsOrchestrator: (v: boolean) => void;
  formIsDefaultOrchestrator: boolean;
  setFormIsDefaultOrchestrator: (v: boolean) => void;
  formDefaultWorkflowId: string;
  setFormDefaultWorkflowId: (v: string) => void;
  availableDefinitions?: AgentDefinitionView[];
  availableWorkflows?: AgentWorkflowView[];
  availableTools?: AgentToolView[];
  formToolVersionIds: string[];
  setFormToolVersionIds: (v: string[]) => void;
  formWorkflowManifest: string;
  setFormWorkflowManifest: (v: string) => void;
  formWorkflowScene: string;
  setFormWorkflowScene: (v: string) => void;
  formWorkflowIsDefault: boolean;
  setFormWorkflowIsDefault: (v: boolean) => void;
  onSave: () => void;
}

const editorClass =
  "w-full rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3 text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] leading-relaxed font-mono";

export function AgentEditModal(props: EditModalProps) {
  const { t } = useTranslation();
  const {
    open,
    onClose,
    activeTab,
    editingItem,
    submitting,
    modalFormError,
    formTitle,
    setFormTitle,
    formEnabled,
    setFormEnabled,
    formInstruction,
    setFormInstruction,
    formTaskKinds,
    setFormTaskKinds,
    formNodeRole,
    setFormNodeRole,
    formIsOrchestrator,
    setFormIsOrchestrator,
    formIsDefaultOrchestrator,
    setFormIsDefaultOrchestrator,
    formDefaultWorkflowId,
    setFormDefaultWorkflowId,
    availableDefinitions = [],
    availableWorkflows = [],
    availableTools = [],
    formToolVersionIds,
    setFormToolVersionIds,
    formWorkflowManifest,
    setFormWorkflowManifest,
    formWorkflowScene,
    setFormWorkflowScene,
    formWorkflowIsDefault,
    setFormWorkflowIsDefault,
    onSave,
  } = props;

  const isDirty = useMemo(() => {
    if (!open) return false;
    if (editingItem) {
      if (formTitle !== (editingItem.title ?? "") || formEnabled !== Boolean(editingItem.enabled)) {
        return true;
      }
      if (activeTab === "definitions") {
        const origTools = [...(editingItem.tool_version_ids || [])].sort().join(",");
        const currTools = [...formToolVersionIds].sort().join(",");
        const origKinds = [...(editingItem.task_kinds || [])].sort().join(",");
        const currKinds = [...formTaskKinds].sort().join(",");
        return (
          formInstruction !== (editingItem.system_instruction || "") ||
          formNodeRole !== (editingItem.node_role || "writer") ||
          formIsOrchestrator !== Boolean(editingItem.is_orchestrator) ||
          formIsDefaultOrchestrator !== Boolean(editingItem.is_default_orchestrator) ||
          formDefaultWorkflowId !== (editingItem.default_workflow_id || "") ||
          origKinds !== currKinds ||
          origTools !== currTools
        );
      }
      return (
        formWorkflowScene !== (editingItem.scene || "general") ||
        formWorkflowIsDefault !== Boolean(editingItem.is_default) ||
        formWorkflowManifest !==
        JSON.stringify(editingItem.manifest ?? { nodes: [] }, null, 2)
      );
    }

    if (formTitle.trim() || formEnabled) return true;
    if (activeTab === "definitions") {
      return (
        formInstruction.trim().length > 0 ||
        formToolVersionIds.length > 0 ||
        formIsOrchestrator ||
        formIsDefaultOrchestrator ||
        Boolean(formDefaultWorkflowId)
      );
    }
    return (
      formWorkflowScene !== "general" ||
      formWorkflowIsDefault ||
      formWorkflowManifest !== JSON.stringify({ nodes: [] }, null, 2)
    );
  }, [
    open,
    editingItem,
    activeTab,
    formTitle,
    formEnabled,
    formInstruction,
    formTaskKinds,
    formNodeRole,
    formIsOrchestrator,
    formIsDefaultOrchestrator,
    formDefaultWorkflowId,
    formToolVersionIds,
    formWorkflowManifest,
    formWorkflowScene,
    formWorkflowIsDefault,
  ]);

  const titleKey = activeTab === "definitions" ? "admin.agents.tab_definitions" : "admin.agents.tab_workflows";

  const selectableTools = useMemo(
    () =>
      availableTools.filter(
        (tool) =>
          (tool.enabled && tool.execution_status === "available") ||
          formToolVersionIds.includes(tool.current_version_id),
      ),
    [availableTools, formToolVersionIds],
  );

  const delegationTool = useMemo(
    () =>
      selectableTools.find((tool) => tool.tool_key === "delegate_subagent") ??
      availableTools.find((tool) => tool.tool_key === "delegate_subagent") ??
      null,
    [selectableTools, availableTools],
  );
  const hasDelegationToolBound = Boolean(
    delegationTool && formToolVersionIds.includes(delegationTool.current_version_id),
  );

  const toggleTaskKind = (kind: string) => {
    if (formTaskKinds.includes(kind)) {
      if (formTaskKinds.length <= 1) return;
      setFormTaskKinds(formTaskKinds.filter((k) => k !== kind));
    } else {
      setFormTaskKinds([...formTaskKinds, kind]);
    }
  };

  const toggleToolVersion = (versionId: string) => {
    if (!versionId) return;
    if (formToolVersionIds.includes(versionId)) {
      setFormToolVersionIds(formToolVersionIds.filter((id) => id !== versionId));
    } else {
      setFormToolVersionIds([...formToolVersionIds, versionId]);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      maxWidth="2xl"
      dirty={!submitting && isDirty}
      title={
        <div className="flex items-center gap-2.5">
          <Plus className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <span>
            {t(editingItem ? "admin.agents.edit" : "admin.agents.create")} {t(titleKey)}
          </span>
        </div>
      }
      footer={
        <div className="flex items-center justify-end gap-2.5 w-full">
          <Button
            variant="outline"
            size="sm"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[44px] sm:min-h-0"
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={submitting}
            onClick={onSave}
            className="min-h-[44px] sm:min-h-0"
          >
            {submitting ? t("admin.agents.saving") : t("common.save")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        {modalFormError != null &&
          (typeof modalFormError === "string" ? (
            <p
              role="alert"
              className="text-xs sm:text-sm text-[var(--status-danger)] p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 font-medium"
            >
              {modalFormError}
            </p>
          ) : (
            <ErrorPresenter error={modalFormError} variant="inline" />
          ))}

        <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
          <span>{t("admin.agents.title_label")}</span>
          <Input
            value={formTitle}
            onChange={(e) => setFormTitle(e.target.value)}
            placeholder={t("admin.agents.title_placeholder")}
          />
        </label>

        {activeTab === "definitions" && (
          <>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">
                  {t("admin.agents.task_kinds_select")}
                </label>
                <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                  {t("admin.agents.selected_task_kinds", formTaskKinds.length, STANDARD_TASK_KINDS.length)}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {STANDARD_TASK_KINDS.map((tk) => {
                  const checked = formTaskKinds.includes(tk.value);
                  return (
                    <button
                      key={tk.value}
                      type="button"
                      onClick={() => toggleTaskKind(tk.value)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        checked
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                          : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                      }`}
                    >
                      <span>{t(`admin.agents.task_kind.${tk.value}`)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/55 p-3.5">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[var(--text-secondary)]">
                  {t("admin.agents.role_label")}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {NODE_ROLES.map((role) => {
                    const active = formNodeRole === role;
                    return (
                      <button
                        key={role}
                        type="button"
                        onClick={() => setFormNodeRole(role)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                            : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                        }`}
                      >
                        {t(`admin.agents.node_role.${role}`)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="flex items-start gap-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formIsOrchestrator}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setFormIsOrchestrator(next);
                      if (next && formNodeRole !== "supervisor") {
                        setFormNodeRole("supervisor");
                      }
                      if (!next) {
                        setFormIsDefaultOrchestrator(false);
                      }
                    }}
                    className="mt-0.5 h-4 w-4 rounded accent-[var(--action-primary)]"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <GitBranch className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                      <span>{t("admin.agents.is_orchestrator")}</span>
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
                      {t("admin.agents.is_orchestrator_desc")}
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formIsDefaultOrchestrator}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setFormIsDefaultOrchestrator(next);
                      if (next) {
                        setFormIsOrchestrator(true);
                        setFormNodeRole("supervisor");
                      }
                    }}
                    className="mt-0.5 h-4 w-4 rounded accent-[var(--action-primary)]"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <Crown className="w-3.5 h-3.5 text-[var(--accent-gold)] shrink-0" />
                      <span>{t("admin.agents.is_default_orchestrator")}</span>
                    </span>
                  </span>
                </label>
              </div>

              {formIsOrchestrator && (
                <div className="space-y-2">
                  <label className="block space-y-1 text-xs font-semibold text-[var(--text-secondary)]">
                    <span>{t("admin.agents.default_workflow_label")}</span>
                    <select
                      value={formDefaultWorkflowId}
                      onChange={(e) => setFormDefaultWorkflowId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                    >
                      <option value="">{t("admin.agents.default_workflow_none")}</option>
                      {availableWorkflows.map((wf) => (
                        <option key={wf.id} value={wf.id}>
                          {wf.title} ({wf.manifest?.nodes?.length ?? 0})
                        </option>
                      ))}
                    </select>
                  </label>

                  {delegationTool && !hasDelegationToolBound && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]">
                      <span>{t("admin.agents.delegate_tool_hint")}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (!formToolVersionIds.includes(delegationTool.current_version_id)) {
                            setFormToolVersionIds([...formToolVersionIds, delegationTool.current_version_id]);
                          }
                        }}
                      >
                        {t("admin.agents.bind_delegate_quick")}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">
                  {t("admin.agents.tools_select")}
                </label>
                <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                  {t("admin.agents.selected_tools", formToolVersionIds.length, selectableTools.length)}
                </span>
              </div>
              {selectableTools.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/60">
                  {t("admin.agents.no_bound_tenant_tools")}
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
                  {selectableTools.map((tool) => {
                    const checked = formToolVersionIds.includes(tool.current_version_id);
                    const disabledOrUnbound = !tool.enabled || tool.execution_status !== "available";
                    const displayTitle = getLocalizedToolName(tool.tool_key, tool.title, t);
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        onClick={() => toggleToolVersion(tool.current_version_id)}
                        className={`min-h-[44px] sm:min-h-0 flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                          checked
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--text-primary)]"
                            : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                            checked
                              ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)]"
                              : "border-[var(--border-control)] bg-[var(--bg-canvas)]"
                          }`}
                        >
                          {checked && <Check className="w-3 h-3 stroke-[3]" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-xs text-[var(--text-primary)] truncate">
                              {displayTitle}
                            </span>
                            {disabledOrUnbound && (
                              <Badge size="sm" variant="secondary">
                                {t("admin.agents.tool_not_bound")}
                              </Badge>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">
                  {t("admin.agents.instruction_admin_only")}
                </label>
                <span
                  className={`text-xs font-mono tabular-nums ${
                    formInstruction.length > 8000
                      ? "text-[var(--status-danger)] font-bold"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {t("admin.agents.instruction_length", formInstruction.length, 8000)}
                </span>
              </div>
              <textarea
                value={formInstruction}
                onChange={(e) => setFormInstruction(e.target.value)}
                rows={6}
                placeholder={t("admin.agents.instruction_placeholder")}
                className={editorClass}
              />
            </div>
          </>
        )}

        {activeTab === "workflows" && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/55 p-3.5">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[var(--text-secondary)]">
                  {t("admin.agents.workflow_scene_label")}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {WORKFLOW_SCENES.map((scene) => {
                    const active = formWorkflowScene === scene;
                    return (
                      <button
                        key={scene}
                        type="button"
                        onClick={() => setFormWorkflowScene(scene)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                            : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                        }`}
                      >
                        {t(`admin.agents.workflow_scene.${scene}`)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="flex items-center gap-2.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 py-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={formWorkflowIsDefault}
                  onChange={(e) => setFormWorkflowIsDefault(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--action-primary)]"
                />
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {t("admin.agents.workflow_is_default")}
                </span>
              </label>
            </div>

            <WorkflowManifestEditor
              value={formWorkflowManifest}
              onChange={setFormWorkflowManifest}
              availableDefinitions={availableDefinitions}
              availableTools={availableTools}
            />
            <p className="text-xs text-[var(--text-secondary)]">{t("admin.agents.server_dag_validation")}</p>
          </>
        )}

        <label className="flex items-center gap-2.5 p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] cursor-pointer select-none min-h-[44px]">
          <input
            type="checkbox"
            checked={formEnabled}
            onChange={(e) => setFormEnabled(e.target.checked)}
            className="h-4 w-4 rounded accent-[var(--action-primary)]"
          />
          <span className="font-semibold text-xs sm:text-sm text-[var(--text-primary)]">
            {t("admin.agents.enabled")}
          </span>
        </label>
      </div>
    </Modal>
  );
}
