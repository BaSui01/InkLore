import { useMemo } from "react";
import { Cpu, Workflow, Plus, Check } from "lucide-react";
import { Badge, Button, CopyButton, ErrorPresenter, Input, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";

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
            <Cpu className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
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

export interface EditModalProps {
  open: boolean;
  onClose: () => void;
  activeTab: "definitions" | "workflows";
  editingItem: any | null;
  submitting: boolean;
  modalFormError: unknown;
  formTitle: string;
  setFormTitle: (v: string) => void;
  formKey: string;
  setFormKey: (v: string) => void;
  formEnabled: boolean;
  setFormEnabled: (v: boolean) => void;
  formInstruction: string;
  setFormInstruction: (v: string) => void;
  formTaskKinds: string[];
  setFormTaskKinds: (v: string[]) => void;
  formWorkflowManifest: string;
  setFormWorkflowManifest: (v: string) => void;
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
    formKey,
    setFormKey,
    formEnabled,
    setFormEnabled,
    formInstruction,
    setFormInstruction,
    formTaskKinds,
    setFormTaskKinds,
    formWorkflowManifest,
    setFormWorkflowManifest,
    onSave,
  } = props;

  const isDirty = useMemo(() => {
    if (!open) return false;
    if (editingItem) {
      if (formTitle !== (editingItem.title ?? "") || formEnabled !== Boolean(editingItem.enabled)) {
        return true;
      }
      if (activeTab === "definitions") {
        const origKinds = [...(editingItem.task_kinds || [])].sort().join(",");
        const currKinds = [...formTaskKinds].sort().join(",");
        return (
          formInstruction !== (editingItem.system_instruction || "") ||
          origKinds !== currKinds
        );
      }
      return (
        formWorkflowManifest !==
        JSON.stringify(editingItem.manifest ?? { nodes: [] }, null, 2)
      );
    }

    if (formTitle.trim() || formKey.trim() || formEnabled) return true;
    if (activeTab === "definitions") {
      return (
        formInstruction.trim().length > 0 ||
        formTaskKinds.length !== 1 ||
        formTaskKinds[0] !== "outline_suggest"
      );
    }
    return formWorkflowManifest !== JSON.stringify({ nodes: [] }, null, 2);
  }, [
    open,
    editingItem,
    activeTab,
    formTitle,
    formKey,
    formEnabled,
    formInstruction,
    formTaskKinds,
    formWorkflowManifest,
  ]);

  let previewNodes: Array<{ node_key?: string; role?: string; depends_on?: string[] }> = [];
  if (activeTab === "workflows") {
    try {
      const parsed = JSON.parse(formWorkflowManifest);
      if (Array.isArray(parsed?.nodes)) previewNodes = parsed.nodes;
    } catch {
      /* JSON parse feedback is presented on save; do not replace server DAG validation. */
    }
  }

  const titleKey = activeTab === "definitions" ? "admin.agents.tab_definitions" : "admin.agents.tab_workflows";

  const toggleTaskKind = (val: string) => {
    if (formTaskKinds.includes(val)) {
      setFormTaskKinds(formTaskKinds.filter((k) => k !== val));
    } else {
      if (formTaskKinds.length >= 7) return;
      setFormTaskKinds([...formTaskKinds, val]);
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
      subtitle={
        editingItem
          ? `${formKey} · ${t("admin.agents.future_runs_only")}`
          : t("admin.agents.future_runs_only")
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

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-[var(--text-secondary)]">
            {t("admin.agents.key_label")}
          </label>
          <div className="flex items-center gap-2">
            <Input
              value={formKey}
              onChange={(e) => setFormKey(e.target.value)}
              disabled={!!editingItem}
              placeholder={t("admin.agents.key_placeholder")}
              className="font-mono"
            />
            {editingItem && formKey && (
              <CopyButton text={formKey} size="icon" variant="outline" className="shrink-0" />
            )}
          </div>
        </div>

        {activeTab === "definitions" && (
          <>
            {/* 任务类型选择器 (支持多选 1~7 项，清晰展示合法创作类型) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">
                  {t("admin.agents.task_kinds_select")}
                </label>
                <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                  {t("admin.agents.selected_task_kinds", formTaskKinds.length, STANDARD_TASK_KINDS.length)}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {STANDARD_TASK_KINDS.map((opt) => {
                  const checked = formTaskKinds.includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => toggleTaskKind(opt.value)}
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
                        <span className="font-semibold text-xs sm:text-sm text-[var(--text-primary)]">
                          {t(`admin.agents.task_kind.${opt.value}`)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <p className="text-xs text-[var(--text-muted)]">
              {t("admin.agents.definition_tool_binding_readonly")}
            </p>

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
            <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
              <div className="flex items-center justify-between">
                <span>{t("admin.agents.workflow_manifest_json")}</span>
                <CopyButton text={formWorkflowManifest} size="sm" variant="ghost" />
              </div>
              <textarea
                value={formWorkflowManifest}
                onChange={(e) => setFormWorkflowManifest(e.target.value)}
                rows={12}
                spellCheck={false}
                className={editorClass}
              />
            </label>
            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] p-3.5 space-y-2">
              <strong className="text-xs font-semibold text-[var(--text-primary)] block">
                {t("admin.agents.workflow_preview")}
              </strong>
              {previewNodes.length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">{t("admin.agents.no_preview_nodes")}</p>
              ) : (
                <div className="space-y-1.5">
                  {previewNodes.map((node, index) => (
                    <div
                      key={`${node.node_key ?? "node"}-${index}`}
                      className="text-xs font-mono tabular-nums px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
                    >
                      <span>
                        {node.node_key ?? "?"} · {node.role ?? "?"} ← {(node.depends_on ?? []).join(", ") || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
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
