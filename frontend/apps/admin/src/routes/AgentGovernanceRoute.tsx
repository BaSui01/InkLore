/**
 * @inklore/admin-console - 7 业务域智能体矩阵 (TAO 状态机治理)
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩主题
 * 杜绝小字（全界面最小字体规范），前端 CRUD + 分页一次性通用复用
 * 数据 100% 来源于后端真实 REST API
 */

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Cpu,
  Workflow,
  RefreshCw,
  Wrench,
  Search,
  Eye,
  Plus,
  Edit2,
  Trash2,
  Power,
  Crown,
  GitBranch,
  Link2,
  ShieldAlert,
  Plug,
  Activity,
} from "lucide-react";
import {
  AgentAvatarIcon,
  Card,
  Badge,
  Button,
  Input,
  ConfirmDialog,
  SegmentedControl,
  SkeletonCard,
  UnifiedPagination,
  useToast,
} from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { AdminHeader } from "../components/AdminHeader";
import { AdminNotice } from "../components/AdminNotice";
import { EmptyState } from "../components/EmptyState";
import { StatusBadge } from "../components/StatusBadge";
import { useTranslation } from "@inklore/i18n";
import { useAdminSession } from "../context/AdminSessionContext";
import { AgentInspectModal, AgentEditModal, STANDARD_TASK_KINDS } from "./AgentGovernanceModals";
import { AgentRunAudit } from "./AgentRunAudit";
import { WorkflowCard } from "./AgentWorkflowCard";
import { AgentToolAvailability } from "./AgentToolAvailability";
import { AgentTaskPolicies } from "./AgentTaskPolicies";
import { AgentMcpServersPanel } from "./AgentMcpServersPanel";
import { getLocalizedToolName } from "./agentLabels";
import {
  AgentDefinitionView,
  AgentWorkflowView,
  AgentBuiltinToolView,
  AgentToolView,
  fetchAgentDefinitions,
  fetchAgentWorkflows,
  fetchAgentBuiltinTools,
  fetchAgentTools,
  createAgentDefinition,
  updateAgentDefinition,
  deleteAgentDefinition,
  createAgentWorkflow,
  updateAgentWorkflow,
  deleteAgentWorkflow,
} from "../api/adminApi";

type ActiveTab = "definitions" | "workflows" | "tools" | "policies" | "mcp" | "audit";

function generateGovernanceKey(prefix: "agent" | "workflow", title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  const rand = Math.random().toString(36).slice(2, 8).replace(/[^a-z0-9]/g, "") || "01";
  const base = slug ? `${prefix}_${slug}_${rand}` : `${prefix}_${rand}`;
  return base.slice(0, 64);
}

export function AgentGovernanceRoute() {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated } = useAdminSession();

  const [activeTab, setActiveTab] = useState<ActiveTab>("definitions");
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [toolLoading, setToolLoading] = useState(true);
  const [toolLoadedOnce, setToolLoadedOnce] = useState(false);
  const [toolLoadError, setToolLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [definitions, setDefinitions] = useState<AgentDefinitionView[]>([]);
  const [workflows, setWorkflows] = useState<AgentWorkflowView[]>([]);
  const [tools, setTools] = useState<AgentBuiltinToolView[]>([]);
  const [tenantTools, setTenantTools] = useState<AgentToolView[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [mcpCreateSignal, setMcpCreateSignal] = useState(0);
  const [mcpRefreshSignal, setMcpRefreshSignal] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Pagination state (reusable for each tab)
  const [defPage, setDefPage] = useState(1);
  const [defPageSize, setDefPageSize] = useState(6);

  const [wfPage, setWfPage] = useState(1);
  const [wfPageSize, setWfPageSize] = useState(6);

  // Inspector Modal State
  const [inspectModalOpen, setInspectModalOpen] = useState(false);
  const [inspectItem, setInspectItem] = useState<{
    title: string;
    type: "definition" | "workflow";
    data: any;
  } | null>(null);

  // Create / Edit Modal State
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [modalFormError, setModalFormError] = useState<unknown>(null);

  // Form Fields
  const [formKey, setFormKey] = useState("");
  const [formTitle, setFormTitle] = useState("");
  const [formEnabled, setFormEnabled] = useState(false);
  const [formInstruction, setFormInstruction] = useState("");
  const [formTaskKinds, setFormTaskKinds] = useState<string[]>([]);
  const [formNodeRole, setFormNodeRole] = useState("writer");
  const [formIsOrchestrator, setFormIsOrchestrator] = useState(false);
  const [formIsDefaultOrchestrator, setFormIsDefaultOrchestrator] = useState(false);
  const [formDefaultWorkflowId, setFormDefaultWorkflowId] = useState("");
  const [formToolVersionIds, setFormToolVersionIds] = useState<string[]>([]);
  const [formWorkflowManifest, setFormWorkflowManifest] = useState("");
  const [formWorkflowScene, setFormWorkflowScene] = useState("general");
  const [formWorkflowIsDefault, setFormWorkflowIsDefault] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setToolLoading(true);
    await Promise.all([
      (async () => {
        try {
          const [defs, wfs] = await Promise.all([fetchAgentDefinitions(), fetchAgentWorkflows()]);
          setDefinitions(defs);
          setWorkflows(wfs);
          setLoadedOnce(true);
          setLoadError(null);
        } catch (err) {
          setLoadError(err);
        } finally {
          setLoading(false);
        }
      })(),
      (async () => {
        try {
          const [builtinTools, boundTools] = await Promise.all([
            fetchAgentBuiltinTools(),
            fetchAgentTools(),
          ]);
          setTools(builtinTools);
          setTenantTools(boundTools);
          setToolLoadedOnce(true);
          setToolLoadError(null);
        } catch (err) {
          setToolLoadError(err);
          setToolLoadedOnce(false);
          setTools([]);
          setTenantTools([]);
        } finally {
          setToolLoading(false);
        }
      })(),
    ]);
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      loadData();
    }
  }, [loadData, isAuthenticated]);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Filtered lists
  const toolByVersionId = useMemo(() => {
    const map = new Map<string, AgentToolView>();
    for (const tool of tenantTools) {
      if (tool.current_version_id) map.set(tool.current_version_id, tool);
    }
    return map;
  }, [tenantTools]);

  const workflowById = useMemo(() => {
    const map = new Map<string, AgentWorkflowView>();
    for (const wf of workflows) {
      map.set(wf.id, wf);
    }
    return map;
  }, [workflows]);

  const workflowsByDefinitionId = useMemo(() => {
    const defIdByVerId = new Map<string, string>();
    for (const def of definitions) {
      if (def.current_version_id) {
        defIdByVerId.set(def.current_version_id, def.id);
      }
    }
    const map = new Map<string, AgentWorkflowView[]>();
    for (const wf of workflows) {
      const seenDef = new Set<string>();
      for (const node of wf.manifest?.nodes ?? []) {
        const defId = node.definition_version_id ? defIdByVerId.get(node.definition_version_id) : undefined;
        if (!defId || seenDef.has(defId)) continue;
        seenDef.add(defId);
        const list = map.get(defId) ?? [];
        list.push(wf);
        map.set(defId, list);
      }
    }
    return map;
  }, [definitions, workflows]);

  const filteredDefinitions = useMemo(() => {
    if (!searchQuery.trim()) return definitions;
    const q = searchQuery.toLowerCase();
    return definitions.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.definition_key.toLowerCase().includes(q) ||
        d.task_kinds.some((k) => k.toLowerCase().includes(q))
    );
  }, [definitions, searchQuery]);

  const filteredWorkflows = useMemo(() => {
    if (!searchQuery.trim()) return workflows;
    const q = searchQuery.toLowerCase();
    return workflows.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        w.workflow_key.toLowerCase().includes(q)
    );
  }, [workflows, searchQuery]);

  useEffect(() => {
    const defTotal = Math.max(1, Math.ceil(filteredDefinitions.length / defPageSize));
    if (defPage > defTotal) {
      setDefPage(defTotal);
    }
  }, [filteredDefinitions.length, defPageSize, defPage]);

  useEffect(() => {
    const wfTotal = Math.max(1, Math.ceil(filteredWorkflows.length / wfPageSize));
    if (wfPage > wfTotal) {
      setWfPage(wfTotal);
    }
  }, [filteredWorkflows.length, wfPageSize, wfPage]);

  // Paginated items
  const paginatedDefinitions = useMemo(() => {
    const start = (defPage - 1) * defPageSize;
    return filteredDefinitions.slice(start, start + defPageSize);
  }, [filteredDefinitions, defPage, defPageSize]);

  const paginatedWorkflows = useMemo(() => {
    const start = (wfPage - 1) * wfPageSize;
    return filteredWorkflows.slice(start, start + wfPageSize);
  }, [filteredWorkflows, wfPage, wfPageSize]);

  // --- CRUD Handlers ---

  const handleOpenCreateModal = () => {
    if (activeTab === "tools") return;
    setEditingItem(null);
    setModalFormError(null);
    setFormTitle("");
    setFormEnabled(false);

    if (activeTab === "definitions") {
      setFormKey("");
      setFormInstruction("");
      setFormTaskKinds(STANDARD_TASK_KINDS.map((k) => k.value));
      setFormNodeRole("writer");
      setFormIsOrchestrator(false);
      setFormIsDefaultOrchestrator(false);
      setFormDefaultWorkflowId("");
      setFormToolVersionIds([]);
    } else if (activeTab === "workflows") {
      setFormKey("");
      setFormWorkflowScene("general");
      setFormWorkflowIsDefault(false);
      setFormWorkflowManifest(JSON.stringify({ nodes: [] }, null, 2));
    }
    setCreateModalOpen(true);
  };

  const handleOpenEditModal = (item: any) => {
    if (activeTab === "tools") return;
    setEditingItem(item);
    setModalFormError(null);
    setFormTitle(item.title);
    setFormEnabled(item.enabled);

    if (activeTab === "definitions") {
      setFormKey(item.definition_key);
      setFormInstruction(item.system_instruction || "");
      setFormTaskKinds(
        item.task_kinds?.length ? item.task_kinds : STANDARD_TASK_KINDS.map((k) => k.value),
      );
      setFormNodeRole(item.node_role || (item.is_orchestrator ? "supervisor" : "writer"));
      setFormIsOrchestrator(Boolean(item.is_orchestrator));
      setFormIsDefaultOrchestrator(Boolean(item.is_default_orchestrator));
      setFormDefaultWorkflowId(item.default_workflow_id || "");
      setFormToolVersionIds(item.tool_version_ids || []);
    } else if (activeTab === "workflows") {
      setFormKey(item.workflow_key);
      setFormWorkflowScene(item.scene || "general");
      setFormWorkflowIsDefault(Boolean(item.is_default));
      setFormWorkflowManifest(JSON.stringify(item.manifest ?? { nodes: [] }, null, 2));
    }
    setCreateModalOpen(true);
  };

  const handleToggleEnabled = async (item: any, type: ActiveTab) => {
    try {
      setActionError(null);
      setActionSuccess(null);
      if (type === "definitions") {
        await updateAgentDefinition(item.id, {
          definition_key: item.definition_key,
          title: item.title,
          enabled: !item.enabled,
          node_role: item.node_role,
          is_orchestrator: Boolean(item.is_orchestrator),
          is_default_orchestrator: Boolean(item.is_default_orchestrator),
          default_workflow_id: item.default_workflow_id || null,
          system_instruction: item.system_instruction,
          tool_version_ids: item.tool_version_ids || [],
          task_kinds: item.task_kinds || [],
          expected_revision: item.revision,
        });
      } else if (type === "workflows") {
        await updateAgentWorkflow(item.id, {
          workflow_key: item.workflow_key,
          title: item.title,
          enabled: !item.enabled,
          is_default: Boolean(item.is_default),
          scene: item.scene || "general",
          manifest: item.manifest,
          expected_revision: item.revision,
        });
      }
      await loadData();
      const msg = t("common.success");
      setActionSuccess(msg);
      toast.success(msg);
    } catch (err: any) {
      setActionError(err);
    }
  };

  // Delete confirm state
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<{ item: any; type: ActiveTab } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handleDeleteItem = (item: any, type: ActiveTab) => {
    setItemToDelete({ item, type });
    setDeleteError(null);
    setDeleteConfirmOpen(true);
  };

  const executeDelete = async () => {
    if (!itemToDelete) return;
    setDeleting(true);
    setActionError(null);
    setActionSuccess(null);
    setDeleteError(null);
    try {
      const { item, type } = itemToDelete;
      if (type === "definitions") {
        await deleteAgentDefinition(item.id, item.revision);
      } else if (type === "workflows") {
        await deleteAgentWorkflow(item.id, item.revision);
      }
      setDeleteConfirmOpen(false);
      setItemToDelete(null);
      setDeleteError(null);
      await loadData();
      const msg = t("common.success");
      setActionSuccess(msg);
      toast.success(msg);
    } catch (err: any) {
      setDeleteError(safeErrorText(err, t));
      setActionError(err);
    } finally {
      setDeleting(false);
    }
  };

  const handleSaveModal = async () => {
    if (!formTitle.trim()) {
      setModalFormError(t("admin.agents.required_fields"));
      return;
    }

    const effectiveKey = editingItem
      ? formKey.trim()
      : generateGovernanceKey(activeTab === "definitions" ? "agent" : "workflow", formTitle.trim());

    setSubmitting(true);
    setModalFormError(null);
    setActionError(null);
    setActionSuccess(null);

    try {
      if (activeTab === "definitions") {
        const mappedKinds = formTaskKinds.map((k) => k.trim()).filter(Boolean);
        const kinds = mappedKinds.length > 0 ? mappedKinds : STANDARD_TASK_KINDS.map((k) => k.value);
        if (!formInstruction.trim()) {
          setModalFormError(t("admin.agents.instruction_required"));
          return;
        }
        if (formInstruction.trim().length > 8000) {
          setModalFormError(t("admin.agents.instruction_required"));
          return;
        }
        if (editingItem) {
          await updateAgentDefinition(editingItem.id, {
            definition_key: effectiveKey,
            title: formTitle.trim(),
            enabled: formEnabled,
            node_role: formNodeRole,
            is_orchestrator: formIsOrchestrator || formIsDefaultOrchestrator,
            is_default_orchestrator: formIsDefaultOrchestrator,
            default_workflow_id: formDefaultWorkflowId || null,
            system_instruction: formInstruction.trim(),
            tool_version_ids: formToolVersionIds,
            task_kinds: kinds,
            expected_revision: editingItem.revision,
          });
        } else {
          await createAgentDefinition({
            definition_key: effectiveKey,
            title: formTitle.trim(),
            enabled: formEnabled,
            node_role: formNodeRole,
            is_orchestrator: formIsOrchestrator || formIsDefaultOrchestrator,
            is_default_orchestrator: formIsDefaultOrchestrator,
            default_workflow_id: formDefaultWorkflowId || null,
            system_instruction: formInstruction.trim(),
            tool_version_ids: formToolVersionIds,
            task_kinds: kinds,
          });
        }
      } else if (activeTab === "workflows") {
        let manifest: AgentWorkflowView["manifest"];
        try {
          manifest = JSON.parse(formWorkflowManifest);
        } catch {
          throw new Error(t("admin.agents.invalid_manifest_json"));
        }
        if (!manifest || !Array.isArray(manifest.nodes)) {
          throw new Error(t("admin.agents.manifest_nodes_required"));
        }
        const payload = {
          workflow_key: effectiveKey,
          title: formTitle.trim(),
          enabled: formEnabled,
          is_default: formWorkflowIsDefault,
          scene: formWorkflowScene || "general",
          manifest,
        };
        if (editingItem) {
          await updateAgentWorkflow(editingItem.id, { ...payload, expected_revision: editingItem.revision });
        } else {
          await createAgentWorkflow(payload);
        }
      }
      setCreateModalOpen(false);
      await loadData();
      const msg = t("common.success");
      setActionSuccess(msg);
      toast.success(msg);
    } catch (err: unknown) {
      const localValidationMessages = [
        t("admin.agents.invalid_manifest_json"),
        t("admin.agents.manifest_nodes_required"),
      ];
      if (err instanceof Error && localValidationMessages.includes(err.message)) {
        setModalFormError(err.message);
      } else {
        setModalFormError(safeErrorText(err, t));
        setActionError(err);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col h-full min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={actionError ?? (activeTab === "tools" ? toolLoadError : loadError)}
        success={actionSuccess}
        onRetry={actionError == null && (activeTab === "tools" ? toolLoadError : loadError) != null ? () => void loadData() : undefined}
        onDismiss={() => { setActionError(null); setLoadError(null); setToolLoadError(null); setActionSuccess(null); }}
      />
      <AdminHeader
        title={t("admin.sidebar.nav_agents")}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading || toolLoading ? "animate-spin" : ""}`} />}
              onClick={() => {
                if (activeTab === "mcp") {
                  setMcpRefreshSignal((s) => s + 1);
                } else {
                  void loadData();
                }
              }}
              title={t("common.refresh")}
            >
              {t("common.refresh")}
            </Button>
            {(activeTab === "definitions" || activeTab === "workflows") && <Button
              size="sm"
              variant="primary"
              icon={<Plus className="w-3.5 h-3.5" />}
              disabled={!loadedOnce || loadError != null}
              onClick={handleOpenCreateModal}
            >
              {t(
                activeTab === "definitions"
                  ? "admin.agents.new_definition"
                  : "admin.agents.new_workflow"
              )}
            </Button>}
            {activeTab === "mcp" && (
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => setMcpCreateSignal((s) => s + 1)}
              >
                {t("admin.agents.new_mcp")}
              </Button>
            )}
          </div>
        }
      />

      {/* Tabs navigation & Search Toolbar */}
      <div className="shrink-0 px-5 sm:px-6 py-3 border-b border-[var(--border-subtle)] bg-[var(--glass-header-bg,var(--bg-surface))] backdrop-blur-md flex flex-col min-[960px]:flex-row items-stretch min-[960px]:items-center justify-between gap-3">
        <div className="overflow-x-auto max-w-full">
          <SegmentedControl<ActiveTab>
            size="sm"
            value={activeTab}
            ariaLabel={t("admin.sidebar.nav_agents")}
            onChange={(nextTab) => {
              setActiveTab(nextTab);
              setSearchQuery("");
            }}
            options={[
              {
                value: "definitions",
                icon: <Cpu className="w-3.5 h-3.5" />,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{t("admin.agents.tab_definitions")}</span>
                    <span className="px-1.5 rounded-full text-[11px] font-mono tabular-nums bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                      {loadedOnce ? definitions.length : "—"}
                    </span>
                  </span>
                ),
              },
              {
                value: "workflows",
                icon: <Workflow className="w-3.5 h-3.5" />,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{t("admin.agents.tab_workflows")}</span>
                    <span className="px-1.5 rounded-full text-[11px] font-mono tabular-nums bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                      {loadedOnce ? workflows.length : "—"}
                    </span>
                  </span>
                ),
              },
              {
                value: "tools",
                icon: <Wrench className="w-3.5 h-3.5" />,
                label: t("admin.agents.tab_tools"),
              },
              {
                value: "policies",
                icon: <ShieldAlert className="w-3.5 h-3.5" />,
                label: t("admin.agents.tab_policies"),
              },
              {
                value: "mcp",
                icon: <Plug className="w-3.5 h-3.5" />,
                label: t("admin.agents.tab_mcp"),
              },
              {
                value: "audit",
                icon: <Activity className="w-3.5 h-3.5" />,
                label: t("agentAudit.title"),
              },
            ]}
          />
        </div>

        {/* Search Input */}
        <div className="w-full min-[960px]:w-72">
          <Input
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setDefPage(1);
              setWfPage(1);
            }}
            placeholder={t("admin.agents.search_placeholder")}
            prefixIcon={<Search className="w-3.5 h-3.5" />}
          />
        </div>
      </div>

      {/* Tab 1: Agent Definitions */}
      {activeTab === "definitions" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-auto p-5 sm:p-6">
            {loading && !loadedOnce ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5" role="status" aria-busy="true">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <SkeletonCard key={idx} showFooter lines={3} />
                ))}
              </div>
            ) : paginatedDefinitions.length === 0 ? (
              <div className="py-10">
                <EmptyState
                  icon={<Cpu className="w-5 h-5 text-[var(--action-primary)]" />}
                  title={!loadedOnce ? t("admin.agents.load_unavailable") : searchQuery ? t("admin.agents.search_empty") : t("admin.agents.empty_definitions")}
                  description={!loadedOnce ? t("admin.agents.load_retry_hint") : searchQuery ? t("admin.agents.search_hint") : t("admin.agents.empty_definition_hint")}
                  action={
                    searchQuery ? (
                      <Button size="sm" variant="outline" onClick={() => setSearchQuery("")}>
                        {t("admin.agents.clear_search")}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<Plus className="w-3.5 h-3.5" />}
                        disabled={!loadedOnce || loadError != null}
                        onClick={handleOpenCreateModal}
                      >
                        {t("admin.agents.create_first_definition")}
                      </Button>
                    )
                  }
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                {paginatedDefinitions.map((def) => (
                  <Card
                    key={def.id}
                    className="p-5 rounded-2xl flex flex-col justify-between gap-4 hover:border-[var(--action-primary)]/45"
                  >
                    <div className="space-y-3.5">
                      {/* Header */}
                      <div className="flex items-start gap-3">
                        <div className="w-11 h-11 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] flex items-center justify-center shrink-0 p-1.5 shadow-sm">
                          <AgentAvatarIcon
                            definitionKey={def.definition_key}
                            taskKinds={def.task_kinds}
                            className="w-8 h-8"
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="font-bold text-sm text-[var(--text-primary)] leading-snug truncate" title={def.title}>
                            {def.title}
                          </div>
                          <div className="flex items-center gap-1.5 text-xs flex-wrap">
                            <StatusBadge
                              status={def.publication_status === "published" ? "published" : "draft"}
                              label={
                                def.publication_status === "published"
                                  ? t("admin.agents.def_status_published")
                                  : t("admin.agents.def_status_draft")
                              }
                            />
                            <Badge variant="default" size="sm" className="font-mono tabular-nums">
                              {t("admin.agents.version_label", def.version)}
                            </Badge>
                            {def.is_default_orchestrator ? (
                              <Badge variant="info" size="sm" className="inline-flex items-center gap-1">
                                <Crown className="w-3 h-3" />
                                <span>{t("admin.agents.default_orchestrator_badge")}</span>
                              </Badge>
                            ) : def.is_orchestrator ? (
                              <Badge variant="outline" size="sm" className="inline-flex items-center gap-1 border-[var(--action-primary)]/40 text-[var(--action-primary)]">
                                <GitBranch className="w-3 h-3" />
                                <span>{t("admin.agents.orchestrator_badge")}</span>
                              </Badge>
                            ) : null}
                            {def.node_role && (
                              <Badge variant="secondary" size="sm">
                                {t(`admin.agents.node_role.${def.node_role}`)}
                              </Badge>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Task kinds & Workflow Reuse Chain */}
                      <div className="space-y-2">
                        {def.task_kinds?.length ? (
                          <div className="flex flex-wrap items-center gap-1">
                            {def.task_kinds.map((kind) => (
                              <Badge key={kind} size="sm" variant="outline" className="text-[11px]">
                                {t(`admin.agents.task_kind.${kind}`)}
                              </Badge>
                            ))}
                          </div>
                        ) : null}

                        {(() => {
                          const reusedBy = workflowsByDefinitionId.get(def.id) ?? [];
                          const linkedWorkflow = def.default_workflow_id ? workflowById.get(def.default_workflow_id) : undefined;
                          if (!linkedWorkflow && reusedBy.length === 0) return null;
                          return (
                            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-2.5 py-2 space-y-1.5">
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                                <Link2 className="w-3 h-3 text-[var(--action-primary)]" />
                                <span>{t("admin.agents.reuse_chain_label")}</span>
                                {reusedBy.length > 0 && (
                                  <span className="font-mono tabular-nums">
                                    · {t("admin.agents.reused_by_workflows", reusedBy.length)}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {linkedWorkflow && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveTab("workflows");
                                      setSearchQuery(linkedWorkflow.title);
                                      setWfPage(1);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-[var(--action-primary)]/35 bg-[var(--action-primary)]/10 px-2 py-0.5 text-[11px] font-medium text-[var(--action-primary)] hover:bg-[var(--action-primary)]/15 cursor-pointer"
                                  >
                                    <Workflow className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[180px]">
                                      {t("admin.agents.default_workflow_link", linkedWorkflow.title)}
                                    </span>
                                  </button>
                                )}
                                {reusedBy.map((wf) => (
                                  <button
                                    key={wf.id}
                                    type="button"
                                    onClick={() => {
                                      setActiveTab("workflows");
                                      setSearchQuery(wf.title);
                                      setWfPage(1);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--action-primary)]/50 hover:text-[var(--text-primary)] cursor-pointer"
                                  >
                                    <Workflow className="w-3 h-3 shrink-0 text-[var(--status-success)]" />
                                    <span className="truncate max-w-[160px]">{wf.title}</span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                      {/* Bound tools pills */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {def.tool_version_ids?.length ? (
                          <>
                            {def.tool_version_ids.slice(0, 4).map((vid) => {
                              const resolvedTool = toolByVersionId.get(vid);
                              return (
                                <Badge key={vid} size="sm" variant="secondary" className="inline-flex items-center gap-1">
                                  <Wrench className="w-3 h-3 text-[var(--action-primary)]" />
                                  <span>
                                    {resolvedTool
                                      ? getLocalizedToolName(resolvedTool.tool_key, resolvedTool.title, t)
                                      : vid.slice(0, 8)}
                                  </span>
                                </Badge>
                              );
                            })}
                            {def.tool_version_ids.length > 4 && (
                              <Badge size="sm" variant="outline" className="font-mono tabular-nums">
                                +{def.tool_version_ids.length - 4}
                              </Badge>
                            )}
                          </>
                        ) : (
                          <Badge size="sm" variant="secondary">
                            {t("admin.agents.no_tools_bound")}
                          </Badge>
                        )}
                      </div>

                      {/* System Instruction Preview */}
                      {def.system_instruction && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-3 bg-[var(--input-bg,var(--bg-subtle))] p-2.5 rounded-xl border border-[var(--border-subtle)] leading-relaxed font-sans" title={def.system_instruction}>
                          {def.system_instruction}
                        </p>
                      )}
                    </div>

                    {/* Card Actions & Meta */}
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                      <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                          <Wrench className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          <span>
                            {def.tool_version_ids?.length
                              ? t("admin.agents.bound_tools_count", def.tool_version_ids.length)
                              : t("admin.agents.no_tools_bound")}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleToggleEnabled(def, "definitions")}
                          className={`cursor-pointer font-medium flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition-colors border text-xs ${
                            def.enabled
                              ? "bg-[var(--status-success)]/10 text-[var(--status-success)] border-[var(--status-success)]/30 hover:bg-[var(--status-success)]/20"
                              : "bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-control)] hover:text-[var(--text-primary)]"
                          }`}
                          title={t("admin.agents.toggle_status")}
                        >
                          <Power className="w-3 h-3" />
                          <span>{t(def.enabled ? "admin.agents.enabled_status" : "admin.agents.disabled_status")}</span>
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            className="whitespace-nowrap shrink-0"
                            icon={<Edit2 className="w-3.5 h-3.5" />}
                            onClick={() => handleOpenEditModal(def)}
                          >
                            {t("admin.agents.edit")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="whitespace-nowrap shrink-0 text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
                            icon={<Trash2 className="w-3.5 h-3.5" />}
                            onClick={() => handleDeleteItem(def, "definitions")}
                          >
                            {t("common.delete")}
                          </Button>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="whitespace-nowrap shrink-0 text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10"
                          icon={<Eye className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                          onClick={() => {
                            setInspectItem({
                              title: def.title,
                              type: "definition",
                              data: def,
                            });
                            setInspectModalOpen(true);
                          }}
                        >
                          {t("common.details")}
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>

          <UnifiedPagination
            total={filteredDefinitions.length}
            page={defPage}
            pageSize={defPageSize}
            onPageChange={setDefPage}
            onPageSizeChange={(size) => { setDefPageSize(size); setDefPage(1); }}
            pageSizeOptions={[6, 12, 24, 48]}
            className="px-5 sm:px-6 border-t border-[var(--border-subtle)] bg-[var(--glass-header-bg,var(--bg-surface))] backdrop-blur-xl shrink-0 mt-auto transition-colors"
          />
        </div>
      )}

      {/* Tab 2: Workflows */}
      {activeTab === "workflows" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-auto p-5 sm:p-6">
            {loading && !loadedOnce ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5" role="status" aria-busy="true">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <SkeletonCard key={idx} showFooter lines={4} />
                ))}
              </div>
            ) : paginatedWorkflows.length === 0 ? (
              <div className="py-10">
                <EmptyState
                  icon={<Workflow className="w-5 h-5 text-[var(--action-primary)]" />}
                  title={!loadedOnce ? t("admin.agents.load_unavailable") : searchQuery ? t("admin.agents.search_empty") : t("admin.agents.empty_workflows")}
                  description={!loadedOnce ? t("admin.agents.load_retry_hint") : searchQuery ? t("admin.agents.search_hint") : t("admin.agents.empty_workflow_hint")}
                  action={
                    searchQuery ? (
                      <Button size="sm" variant="outline" onClick={() => setSearchQuery("")}>
                        {t("admin.agents.clear_search")}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<Plus className="w-3.5 h-3.5" />}
                        disabled={!loadedOnce || loadError != null}
                        onClick={handleOpenCreateModal}
                      >
                        {t("admin.agents.create_first_workflow")}
                      </Button>
                    )
                  }
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {paginatedWorkflows.map((wf) => (
                  <WorkflowCard
                    key={wf.id}
                    wf={wf}
                    definitions={definitions}
                    tools={tenantTools}
                    onToggleEnabled={(item) => handleToggleEnabled(item, "workflows")}
                    onEdit={handleOpenEditModal}
                    onDelete={(item) => handleDeleteItem(item, "workflows")}
                    onInspect={(item) => {
                      setInspectItem({
                        title: item.title,
                        type: "workflow",
                        data: item,
                      });
                      setInspectModalOpen(true);
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          <UnifiedPagination
            total={filteredWorkflows.length}
            page={wfPage}
            pageSize={wfPageSize}
            onPageChange={setWfPage}
            onPageSizeChange={(size) => { setWfPageSize(size); setWfPage(1); }}
            pageSizeOptions={[6, 12, 24, 48]}
            className="px-5 sm:px-6 border-t border-[var(--border-subtle)] bg-[var(--glass-header-bg,var(--bg-surface))] backdrop-blur-xl shrink-0 mt-auto transition-colors"
          />
        </div>
      )}

      {/* The server handler registry is the only source for the read-only tool catalog. */}
      {activeTab === "tools" && (
        <AgentToolAvailability
          tools={tools}
          loadedOnce={toolLoadedOnce}
          loading={toolLoading}
          searchQuery={searchQuery}
          onToolsChanged={() => {
            void loadData();
          }}
        />
      )}

      {activeTab === "policies" && (
        <div className="flex-1 min-h-0 overflow-auto p-5 sm:p-6">
          <AgentTaskPolicies />
        </div>
      )}

      {activeTab === "mcp" && (
        <div className="flex-1 min-h-0 overflow-auto p-5 sm:p-6">
          <AgentMcpServersPanel
            searchQuery={searchQuery}
            createSignal={mcpCreateSignal}
            refreshSignal={mcpRefreshSignal}
            onError={setActionError}
          />
        </div>
      )}

      {activeTab === "audit" && <AgentRunAudit />}

      {/* Detail Contract Inspector Modal */}
      <AgentInspectModal
        open={inspectModalOpen}
        onClose={() => setInspectModalOpen(false)}
        inspectItem={inspectItem}
        copiedId={copiedId}
        onCopy={copyToClipboard}
      />

      {/* Create / Edit Definition or Workflow Modal */}
      {(activeTab === "definitions" || activeTab === "workflows") && <AgentEditModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        activeTab={activeTab}
        editingItem={editingItem}
        submitting={submitting}
        modalFormError={modalFormError}
        formTitle={formTitle}
        setFormTitle={setFormTitle}
        formEnabled={formEnabled}
        setFormEnabled={setFormEnabled}
        formInstruction={formInstruction}
        setFormInstruction={setFormInstruction}
        formTaskKinds={formTaskKinds}
        setFormTaskKinds={setFormTaskKinds}
        formNodeRole={formNodeRole}
        setFormNodeRole={setFormNodeRole}
        formIsOrchestrator={formIsOrchestrator}
        setFormIsOrchestrator={setFormIsOrchestrator}
        formIsDefaultOrchestrator={formIsDefaultOrchestrator}
        setFormIsDefaultOrchestrator={setFormIsDefaultOrchestrator}
        formDefaultWorkflowId={formDefaultWorkflowId}
        setFormDefaultWorkflowId={setFormDefaultWorkflowId}
        availableDefinitions={definitions}
        availableWorkflows={workflows}
        availableTools={tenantTools}
        formToolVersionIds={formToolVersionIds}
        setFormToolVersionIds={setFormToolVersionIds}
        formWorkflowManifest={formWorkflowManifest}
        setFormWorkflowManifest={setFormWorkflowManifest}
        formWorkflowScene={formWorkflowScene}
        setFormWorkflowScene={setFormWorkflowScene}
        formWorkflowIsDefault={formWorkflowIsDefault}
        setFormWorkflowIsDefault={setFormWorkflowIsDefault}
        onSave={handleSaveModal}
      />}

      {/* Reusable Centered Custom Confirm Dialog */}
      <ConfirmDialog
        open={deleteConfirmOpen}
        onClose={() => { if (!deleting) { setDeleteConfirmOpen(false); setDeleteError(null); } }}
        onConfirm={executeDelete}
        loading={deleting}
        title={t("admin.agents.confirm_delete_title", itemToDelete?.item?.title ?? "")}
        description={
          <div className="space-y-2">
            <p>{t("admin.agents.confirm_archive_desc")}</p>
            <p>{t("admin.agents.confirm_revision", itemToDelete?.item?.revision ?? "—")}</p>
            {deleteError && (
              <div role="alert" className="p-3 rounded-lg bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium">
                {deleteError}
              </div>
            )}
          </div>
        }
        confirmText={t("admin.agents.confirm_delete")}
        cancelText={t("admin.agents.cancel")}
        variant="danger"
      />
    </div>
  );
}
