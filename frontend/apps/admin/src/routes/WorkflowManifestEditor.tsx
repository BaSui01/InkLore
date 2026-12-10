import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Code2, Layers, Plus, Trash2, Wrench } from "lucide-react";
import { AgentAvatarIcon, Badge, Button, CopyButton, SegmentedControl } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { AgentDefinitionView, AgentToolView } from "../api/adminApi";
import {
  buildUniqueNodeKey,
  getLocalizedToolName,
  groupNodesByStage,
  inferNodeRoleForDefinition,
} from "./agentLabels";

interface WorkflowNodeDraft {
  node_key: string;
  role: string;
  depends_on: string[];
  required: boolean;
  definition_version_id?: string;
  tool_version_id?: string;
  input_bindings?: Array<{
    target_parameter: string;
    source_node: string;
    source_pointer: string;
  }>;
  [key: string]: unknown;
}

interface ParsedManifest {
  valid: boolean;
  root: Record<string, unknown>;
  nodes: WorkflowNodeDraft[];
}

export interface WorkflowManifestEditorProps {
  value: string;
  onChange: (nextJson: string) => void;
  availableDefinitions?: AgentDefinitionView[];
  availableTools?: AgentToolView[];
}

const NODE_ROLES = [
  "supervisor",
  "structure",
  "writer",
  "polisher",
  "reviewer",
  "tool",
  "other",
] as const;

function parseManifestSafely(raw: string): ParsedManifest {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { valid: false, root: {}, nodes: [] };
    }
    const root = parsed as Record<string, unknown>;
    const rawNodes = Array.isArray(root.nodes) ? root.nodes : [];
    const nodes: WorkflowNodeDraft[] = rawNodes.map((item, idx) => {
      const obj = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      return {
        ...obj,
        node_key: typeof obj.node_key === "string" ? obj.node_key : `step_${idx + 1}`,
        role: typeof obj.role === "string" && obj.role ? obj.role : "other",
        depends_on: Array.isArray(obj.depends_on)
          ? obj.depends_on.filter((d): d is string => typeof d === "string")
          : [],
        required: Boolean(obj.required),
        definition_version_id:
          typeof obj.definition_version_id === "string" ? obj.definition_version_id : undefined,
        tool_version_id: typeof obj.tool_version_id === "string" ? obj.tool_version_id : undefined,
      };
    });
    return { valid: Array.isArray(root.nodes), root, nodes };
  } catch {
    return { valid: false, root: {}, nodes: [] };
  }
}

function getRoleI18nKey(role: string): string {
  return (NODE_ROLES as readonly string[]).includes(role)
    ? `admin.agents.node_role.${role}`
    : "admin.agents.node_role.other";
}

export function WorkflowManifestEditor({
  value,
  onChange,
  availableDefinitions = [],
  availableTools = [],
}: WorkflowManifestEditorProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"visual" | "json">("visual");
  const [switchWarning, setSwitchWarning] = useState(false);

  const parsed = useMemo(() => parseManifestSafely(value), [value]);

  const definitionsByVersionId = useMemo(() => {
    const map = new Map<string, AgentDefinitionView>();
    for (const def of availableDefinitions) {
      if (def.current_version_id) map.set(def.current_version_id, def);
    }
    return map;
  }, [availableDefinitions]);

  const toolsByVersionId = useMemo(() => {
    const map = new Map<string, AgentToolView>();
    for (const tool of availableTools) {
      if (tool.current_version_id) map.set(tool.current_version_id, tool);
    }
    return map;
  }, [availableTools]);

  const activeTools = useMemo(
    () => availableTools.filter((tool) => tool.enabled && tool.execution_status === "available"),
    [availableTools],
  );

  const commitNodes = (nextNodes: WorkflowNodeDraft[]) => {
    const baseRoot = parsed.valid ? parsed.root : {};
    onChange(JSON.stringify({ ...baseRoot, nodes: nextNodes }, null, 2));
  };

  const handleModeChange = (nextMode: "visual" | "json") => {
    if (nextMode === "visual" && !parsed.valid) {
      setSwitchWarning(true);
      return;
    }
    setSwitchWarning(false);
    setMode(nextMode);
  };

  const handleAddAgentNode = (def?: AgentDefinitionView) => {
    const targetDef =
      def ?? availableDefinitions.find((d) => d.enabled) ?? availableDefinitions[0];
    const existingKeys = new Set(parsed.nodes.map((n) => n.node_key));
    const nodeKey = buildUniqueNodeKey(
      targetDef?.definition_key || "agent_step",
      existingKeys,
    );
    const prevNode = parsed.nodes[parsed.nodes.length - 1];
    const newNode: WorkflowNodeDraft = {
      node_key: nodeKey,
      role: targetDef ? inferNodeRoleForDefinition(targetDef) : "writer",
      depends_on: prevNode?.node_key ? [prevNode.node_key] : [],
      required: true,
      ...(targetDef?.current_version_id
        ? { definition_version_id: targetDef.current_version_id }
        : {}),
      input_bindings: [],
    };
    commitNodes([...parsed.nodes, newNode]);
  };

  const handleAddToolNode = () => {
    const targetTool = activeTools[0] ?? availableTools[0];
    const existingKeys = new Set(parsed.nodes.map((n) => n.node_key));
    const nodeKey = buildUniqueNodeKey(targetTool?.tool_key || "tool_step", existingKeys);
    const prevNode = parsed.nodes[parsed.nodes.length - 1];
    const newNode: WorkflowNodeDraft = {
      node_key: nodeKey,
      role: "tool",
      depends_on: prevNode?.node_key ? [prevNode.node_key] : [],
      required: true,
      ...(targetTool?.current_version_id
        ? { tool_version_id: targetTool.current_version_id }
        : {}),
      input_bindings: [],
    };
    commitNodes([...parsed.nodes, newNode]);
  };

  const handleRemoveNode = (index: number) => {
    const removedKey = parsed.nodes[index]?.node_key;
    const nextNodes = parsed.nodes
      .filter((_, idx) => idx !== index)
      .map((node) => ({
        ...node,
        depends_on: removedKey
          ? node.depends_on.filter((dep) => dep !== removedKey)
          : node.depends_on,
      }));
    commitNodes(nextNodes);
  };

  const handleMoveNode = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= parsed.nodes.length) return;
    const nextNodes = [...parsed.nodes];
    const [moved] = nextNodes.splice(index, 1);
    nextNodes.splice(target, 0, moved);
    commitNodes(nextNodes);
  };

  const handleRoleChange = (index: number, nextRole: string) => {
    const nextNodes = parsed.nodes.map((node, idx) => {
      if (idx !== index) return node;
      if (nextRole === "tool") {
        const defaultTool = activeTools[0] ?? availableTools[0];
        const next: WorkflowNodeDraft = { ...node, role: nextRole };
        delete next.definition_version_id;
        if (!next.tool_version_id && defaultTool?.current_version_id) {
          next.tool_version_id = defaultTool.current_version_id;
        }
        return next;
      }
      const defaultDef =
        availableDefinitions.find((item) => item.enabled) ?? availableDefinitions[0];
      const next: WorkflowNodeDraft = { ...node, role: nextRole };
      delete next.tool_version_id;
      if (!next.definition_version_id && defaultDef?.current_version_id) {
        next.definition_version_id = defaultDef.current_version_id;
      }
      return next;
    });
    commitNodes(nextNodes);
  };

  const handleBindingChange = (index: number, versionId: string, isToolRole: boolean) => {
    const nextNodes = parsed.nodes.map((node, idx) => {
      if (idx !== index) return node;
      const next: WorkflowNodeDraft = { ...node };
      if (isToolRole) {
        delete next.definition_version_id;
        if (versionId) {
          next.tool_version_id = versionId;
        } else {
          delete next.tool_version_id;
        }
      } else {
        delete next.tool_version_id;
        if (versionId) {
          next.definition_version_id = versionId;
          const matchedDef = definitionsByVersionId.get(versionId);
          if (matchedDef) {
            next.role = inferNodeRoleForDefinition(matchedDef);
          }
        } else {
          delete next.definition_version_id;
        }
      }
      return next;
    });
    commitNodes(nextNodes);
  };

  const handleToggleDependency = (index: number, depKey: string) => {
    if (!depKey) return;
    const nextNodes = parsed.nodes.map((node, idx) => {
      if (idx !== index) return node;
      const exists = node.depends_on.includes(depKey);
      return {
        ...node,
        depends_on: exists
          ? node.depends_on.filter((k) => k !== depKey)
          : [...node.depends_on, depKey],
      };
    });
    commitNodes(nextNodes);
  };

  const resolveBindingLabel = (node: WorkflowNodeDraft): string => {
    if (node.role === "tool" && node.tool_version_id) {
      const tool = toolsByVersionId.get(node.tool_version_id);
      return tool
        ? getLocalizedToolName(tool.tool_key, tool.title, t)
        : t("admin.agents.wf_historical_version", node.tool_version_id.slice(0, 8));
    }
    if (node.definition_version_id) {
      const def = definitionsByVersionId.get(node.definition_version_id);
      return def
        ? def.title
        : t("admin.agents.wf_historical_version", node.definition_version_id.slice(0, 8));
    }
    if (node.tool_version_id) {
      const tool = toolsByVersionId.get(node.tool_version_id);
      return tool
        ? getLocalizedToolName(tool.tool_key, tool.title, t)
        : t("admin.agents.wf_historical_version", node.tool_version_id.slice(0, 8));
    }
    return t("admin.agents.wf_unbound_executor");
  };

  const previewStages = useMemo(() => groupNodesByStage(parsed.nodes), [parsed.nodes]);

  return (
    <div className="space-y-3">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<"visual" | "json">
          size="sm"
          value={mode}
          ariaLabel={t("admin.agents.wf_editor_mode")}
          onChange={handleModeChange}
          options={[
            {
              value: "visual",
              icon: <Layers className="w-3.5 h-3.5" />,
              label: t("admin.agents.wf_mode_visual"),
            },
            {
              value: "json",
              icon: <Code2 className="w-3.5 h-3.5" />,
              label: t("admin.agents.wf_mode_json"),
            },
          ]}
        />

        {mode === "visual" ? (
          <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
            {t("admin.agents.topology_nodes", parsed.nodes.length)}
          </Badge>
        ) : (
          <CopyButton text={value} size="sm" variant="ghost" />
        )}
      </div>

      {switchWarning && (
        <p
          role="alert"
          className="text-xs text-[var(--status-danger)] p-2.5 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30"
        >
          {t("admin.agents.wf_invalid_json_switch")}
        </p>
      )}

      {mode === "visual" ? (
        <div className="space-y-3">
          {/* Quick-Add Agent Palette */}
          <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/55 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                {t("admin.agents.wf_quick_add_agent")}
              </span>
              {activeTools.length > 0 && (
                <button
                  type="button"
                  onClick={handleAddToolNode}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--action-primary)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                >
                  <Wrench className="w-3 h-3" />
                  <span>{t("admin.agents.wf_add_tool_node")}</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {availableDefinitions.map((def) => (
                <button
                  key={def.id}
                  type="button"
                  onClick={() => handleAddAgentNode(def)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--action-primary)] hover:bg-[var(--action-primary)]/10 transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3 text-[var(--action-primary)]" />
                  <span>{def.title}</span>
                </button>
              ))}
            </div>
          </div>

          {parsed.nodes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-control)] bg-[var(--bg-subtle)]/40 p-6 text-center space-y-2.5">
              <p className="text-xs text-[var(--text-secondary)]">{t("admin.agents.no_preview_nodes")}</p>
              <Button type="button" size="sm" variant="primary" onClick={() => handleAddAgentNode()}>
                <Plus className="w-3.5 h-3.5" />
                <span>{t("admin.agents.wf_add_node")}</span>
              </Button>
            </div>
          ) : (
            <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
              {parsed.nodes.map((node, index) => {
                const isToolRole = node.role === "tool";
                const currentBindingId = isToolRole
                  ? node.tool_version_id ?? ""
                  : node.definition_version_id ?? "";
                const hasUnknownBinding =
                  Boolean(currentBindingId) &&
                  !(isToolRole
                    ? toolsByVersionId.has(currentBindingId)
                    : definitionsByVersionId.has(currentBindingId));
                const otherNodes = parsed.nodes
                  .map((item, otherIdx) => ({ item, otherIdx }))
                  .filter(({ otherIdx }) => otherIdx !== index);

                const selectableTools = activeTools.filter(
                  (tool) => tool.current_version_id !== "" || tool.current_version_id === currentBindingId,
                );

                return (
                  <div
                    key={`${index}-${node.node_key}`}
                    className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 space-y-3"
                  >
                    {/* Node Card Header */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-5 h-5 rounded-full bg-[var(--action-primary)]/15 text-[var(--action-primary)] border border-[var(--action-primary)]/30 flex items-center justify-center text-[11px] font-mono font-bold tabular-nums shrink-0">
                          {index + 1}
                        </span>
                        {isToolRole ? (
                          <Wrench className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                        ) : (
                          <AgentAvatarIcon
                            definitionKey={definitionsByVersionId.get(currentBindingId)?.definition_key}
                            taskKinds={definitionsByVersionId.get(currentBindingId)?.task_kinds}
                            role={node.role}
                            className="w-5 h-5 shrink-0"
                          />
                        )}
                        <span className="font-semibold text-xs sm:text-sm text-[var(--text-primary)] truncate">
                          {resolveBindingLabel(node)}
                        </span>
                        <Badge size="sm" variant="info">
                          {t(getRoleI18nKey(node.role))}
                        </Badge>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleMoveNode(index, -1)}
                          disabled={index === 0}
                          title={t("admin.agents.wf_move_up")}
                          aria-label={t("admin.agents.wf_move_up")}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleMoveNode(index, 1)}
                          disabled={index === parsed.nodes.length - 1}
                          title={t("admin.agents.wf_move_down")}
                          aria-label={t("admin.agents.wf_move_down")}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleRemoveNode(index)}
                          title={t("admin.agents.wf_remove_node")}
                          aria-label={t("admin.agents.wf_remove_node")}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />
                        </Button>
                      </div>
                    </div>

                    {/* Bound Agent/Tool + Role */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                        <span>
                          {t(isToolRole ? "admin.agents.wf_bound_tool" : "admin.agents.wf_bound_agent")}
                        </span>
                        <select
                          value={currentBindingId}
                          onChange={(e) => handleBindingChange(index, e.target.value, isToolRole)}
                          className="w-full h-9 rounded-xl border border-[var(--border-control)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        >
                          <option value="">{t("admin.agents.wf_unbound_executor")}</option>
                          {hasUnknownBinding && (
                            <option value={currentBindingId}>
                              {t("admin.agents.wf_historical_version", currentBindingId.slice(0, 8))}
                            </option>
                          )}
                          {isToolRole
                            ? selectableTools.map((tool) => (
                                <option key={tool.current_version_id} value={tool.current_version_id}>
                                  {getLocalizedToolName(tool.tool_key, tool.title, t)}
                                </option>
                              ))
                            : availableDefinitions.map((def) => (
                                <option key={def.current_version_id} value={def.current_version_id}>
                                  {def.title} (v{def.version})
                                </option>
                              ))}
                        </select>
                      </label>

                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                        <span>{t("admin.agents.wf_node_role")}</span>
                        <select
                          value={node.role}
                          onChange={(e) => handleRoleChange(index, e.target.value)}
                          className="w-full h-9 rounded-xl border border-[var(--border-control)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                        >
                          {NODE_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {t(`admin.agents.node_role.${r}`)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {/* Upstream Dependencies + Required Toggle */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-semibold text-[var(--text-muted)] mr-1">
                          {t("admin.agents.wf_dependencies")}:
                        </span>
                        {otherNodes.length === 0 ? (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {t("admin.agents.wf_entry_node")}
                          </span>
                        ) : (
                          otherNodes.map(({ item, otherIdx }) => {
                            const active = node.depends_on.includes(item.node_key);
                            return (
                              <button
                                key={`${item.node_key}-${otherIdx}`}
                                type="button"
                                onClick={() => handleToggleDependency(index, item.node_key)}
                                className={`px-2 py-0.5 rounded-full border text-[11px] transition-colors cursor-pointer ${
                                  active
                                    ? "bg-[var(--action-primary)]/15 border-[var(--action-primary)] text-[var(--action-primary)] font-semibold"
                                    : "bg-[var(--bg-subtle)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                                }`}
                              >
                                #{otherIdx + 1} · {resolveBindingLabel(item)}
                              </button>
                            );
                          })
                        )}
                      </div>

                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer select-none shrink-0">
                        <input
                          type="checkbox"
                          checked={node.required}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            commitNodes(
                              parsed.nodes.map((item, idx) =>
                                idx === index ? { ...item, required: checked } : item,
                              ),
                            );
                          }}
                          className="rounded border-[var(--border-control)] accent-[var(--action-primary)]"
                        />
                        <span>{t("admin.agents.required_node")}</span>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={12}
          spellCheck={false}
          className="w-full rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3 text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] leading-relaxed font-mono"
        />
      )}

      {/* Agent-Centric Topological Stage Preview */}
      <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/70 p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <strong className="text-xs font-semibold text-[var(--text-primary)]">
            {t("admin.agents.workflow_preview")}
          </strong>
          <Badge size="sm" variant="outline" className="font-mono tabular-nums">
            {t("admin.agents.topology_nodes", parsed.nodes.length)}
          </Badge>
        </div>

        {previewStages.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">{t("admin.agents.no_preview_nodes")}</p>
        ) : (
          <div className="flex flex-col items-stretch">
            {previewStages.map((stageNodes, stageIdx) => {
              const hasNext = stageIdx < previewStages.length - 1;
              const isParallel = stageNodes.length > 1;
              return (
                <div key={stageIdx} className="flex flex-col items-stretch">
                  <div
                    className={
                      isParallel
                        ? "grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-paper)]/60"
                        : "flex flex-col"
                    }
                  >
                    {stageNodes.map(({ node, index }) => (
                      <div
                        key={`${node.node_key || "node"}-${index}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-[11px] font-mono font-bold tabular-nums text-[var(--text-secondary)] shrink-0">
                            {index + 1}
                          </span>
                          {node.role === "tool" ? (
                            <Wrench className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                          ) : (
                            <AgentAvatarIcon
                              definitionKey={
                                node.definition_version_id
                                  ? definitionsByVersionId.get(node.definition_version_id)?.definition_key
                                  : undefined
                              }
                              taskKinds={
                                node.definition_version_id
                                  ? definitionsByVersionId.get(node.definition_version_id)?.task_kinds
                                  : undefined
                              }
                              role={node.role}
                              className="w-5 h-5 shrink-0"
                            />
                          )}
                          <span className="font-semibold text-[var(--text-primary)] truncate">
                            {resolveBindingLabel(node)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <Badge size="sm" variant="info">
                            {t(getRoleI18nKey(node.role))}
                          </Badge>
                          {node.required && (
                            <Badge size="sm" variant="secondary">
                              {t("admin.agents.required_node")}
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {hasNext && (
                    <div className="flex items-center justify-center py-0.5" aria-hidden="true">
                      <ArrowDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
