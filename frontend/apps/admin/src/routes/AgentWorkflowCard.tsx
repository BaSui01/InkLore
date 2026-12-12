import { useMemo } from "react";
import { Workflow, Power, Edit2, Trash2, Eye, ArrowDown, Wrench } from "lucide-react";
import { AgentAvatarIcon, Card, Badge, Button } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { AgentDefinitionView, AgentToolView, AgentWorkflowView } from "../api/adminApi";
import { getLocalizedToolName, groupNodesByStage } from "./agentLabels";

interface WorkflowCardProps {
  wf: AgentWorkflowView;
  definitions?: AgentDefinitionView[];
  tools?: AgentToolView[];
  onToggleEnabled: (wf: AgentWorkflowView) => void;
  onEdit: (wf: AgentWorkflowView) => void;
  onDelete: (wf: AgentWorkflowView) => void;
  onInspect: (wf: AgentWorkflowView) => void;
}

export function WorkflowCard({
  wf,
  definitions = [],
  tools = [],
  onToggleEnabled,
  onEdit,
  onDelete,
  onInspect,
}: WorkflowCardProps) {
  const { t } = useTranslation();
  const nodes = wf.manifest?.nodes ?? [];

  const definitionByVersionId = useMemo(() => {
    const map = new Map<string, AgentDefinitionView>();
    for (const def of definitions) {
      if (def.current_version_id) map.set(def.current_version_id, def);
    }
    return map;
  }, [definitions]);

  const toolByVersionId = useMemo(() => {
    const map = new Map<string, AgentToolView>();
    for (const tool of tools) {
      if (tool.current_version_id) map.set(tool.current_version_id, tool);
    }
    return map;
  }, [tools]);

  const stages = useMemo(() => groupNodesByStage(nodes), [nodes]);

  const resolveNodeInfo = (node: AgentWorkflowView["manifest"]["nodes"][number], index: number) => {
    const roleKey = ["supervisor", "structure", "writer", "polisher", "reviewer", "tool"].includes(
      node.role,
    )
      ? `admin.agents.node_role.${node.role}`
      : "admin.agents.node_role.other";

    if (node.role === "tool" || node.tool_version_id) {
      const tool = node.tool_version_id ? toolByVersionId.get(node.tool_version_id) : undefined;
      return {
        isTool: true,
        roleKey,
        displayName: tool
          ? getLocalizedToolName(tool.tool_key, tool.title, t)
          : t(roleKey) || t("admin.agents.node_number", index + 1),
      };
    }

    const def = node.definition_version_id
      ? definitionByVersionId.get(node.definition_version_id)
      : undefined;
    return {
      isTool: false,
      roleKey,
      definitionKey: def?.definition_key,
      taskKinds: def?.task_kinds,
      displayName: def
        ? def.title
        : `${t(roleKey)} (${t("admin.agents.node_number", index + 1)})`,
    };
  };

  const nodeDisplayByKey = useMemo(() => {
    const map = new Map<string, string>();
    nodes.forEach((n, idx) => {
      if (n.node_key) {
        map.set(n.node_key, resolveNodeInfo(n, idx).displayName);
      }
    });
    return map;
  }, [nodes, definitionByVersionId, toolByVersionId, t]);

  return (
    <Card
      key={wf.id}
      className="p-5 space-y-4 hover:border-[var(--action-primary)]/45 hover:shadow-md flex flex-col justify-between"
    >
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-xl bg-[var(--status-success)]/12 border border-[var(--status-success)]/25 shrink-0">
              <Workflow className="w-4 h-4 text-[var(--status-success)]" />
            </div>
            <div className="min-w-0">
              <div className="font-bold text-sm text-[var(--text-primary)] truncate" title={wf.title}>
                {wf.title}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap justify-end shrink-0">
            {wf.is_default && (
              <Badge variant="info" size="sm">
                {t("admin.agents.workflow_default_badge")}
              </Badge>
            )}
            {wf.scene && (
              <Badge variant="outline" size="sm">
                {t(`admin.agents.workflow_scene.${wf.scene === "workspace" || wf.scene === "chapter" ? wf.scene : "general"}`)}
              </Badge>
            )}
            <Badge variant={wf.enabled ? "success" : "secondary"} size="sm" className="font-mono tabular-nums">
              {t("admin.agents.workflow_version_label", wf.version)}
            </Badge>
          </div>
        </div>

        {/* Agent-Centric Topological Stage Pipeline Visualizer */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
            <span>{t("admin.agents.topology_nodes", nodes.length)}</span>
            <Badge variant="outline" size="sm" className="font-mono">
              {t("admin.agents.dag_badge")}
            </Badge>
          </div>

          <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
            {stages.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] text-center py-3">
                {t("admin.agents.no_preview_nodes")}
              </p>
            ) : (
              <div className="flex flex-col items-stretch">
                {stages.map((stageNodes, stageIdx) => {
                  const hasNextStage = stageIdx < stages.length - 1;
                  const isParallel = stageNodes.length > 1;
                  return (
                    <div key={stageIdx} className="flex flex-col items-stretch">
                      <div
                        className={
                          isParallel
                            ? "grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 rounded-2xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40"
                            : "flex flex-col"
                        }
                      >
                        {stageNodes.map(({ node, index }) => {
                          const info = resolveNodeInfo(node, index);
                          return (
                            <div
                              key={node.node_key || index}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_1px_2px_rgba(24,32,26,0.03)] text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  aria-hidden="true"
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    wf.enabled
                                      ? node.required
                                        ? "bg-[var(--status-success)] ring-2 ring-[var(--status-success)]/25"
                                        : "bg-[var(--action-primary)] ring-2 ring-[var(--action-primary)]/20"
                                      : "bg-[var(--text-muted)]/50"
                                  }`}
                                />
                                <span className="w-5 h-5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-[11px] font-mono font-bold tabular-nums text-[var(--text-secondary)] shrink-0">
                                  {index + 1}
                                </span>
                                {info.isTool ? (
                                  <Wrench className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                                ) : (
                                  <AgentAvatarIcon
                                    definitionKey={info.definitionKey}
                                    taskKinds={info.taskKinds}
                                    role={node.role}
                                    className="w-5 h-5 shrink-0"
                                  />
                                )}
                                <span className="font-semibold text-[var(--text-primary)] truncate">
                                  {info.displayName}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                                <Badge variant="secondary" size="sm" className="rounded-full">
                                  {t(info.roleKey)}
                                </Badge>
                                {node.depends_on && node.depends_on.length > 0 && !isParallel && stageIdx > 0 && stages[stageIdx - 1].length > 1 && (
                                  <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                                    ←{" "}
                                    {node.depends_on
                                      .map((key) => nodeDisplayByKey.get(key) || key)
                                      .join(" / ")}
                                  </span>
                                )}
                                {node.required && (
                                  <span className="px-2 py-0.5 rounded-full bg-[var(--status-danger)]/12 text-[var(--status-danger)] border border-[var(--status-danger)]/30 font-semibold">
                                    {t("admin.agents.required_node")}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {hasNextStage && (
                        <div className="flex items-center justify-center py-1" aria-hidden="true">
                          <div className="flex flex-col items-center">
                            <div className="w-px h-2 bg-[var(--border-control)]" />
                            <ArrowDown className="w-3 h-3 text-[var(--text-muted)] -my-0.5" />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
        <button
          type="button"
          onClick={() => onToggleEnabled(wf)}
          className={`min-h-[36px] px-2.5 py-1 rounded-lg border cursor-pointer font-medium flex items-center gap-1.5 transition-colors ${
            wf.enabled
              ? "bg-[var(--status-success)]/10 text-[var(--status-success)] border-[var(--status-success)]/30 hover:bg-[var(--status-success)]/20"
              : "bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-control)] hover:text-[var(--text-primary)]"
          }`}
          title={t("admin.agents.toggle_workflow_status")}
        >
          <Power className="w-3.5 h-3.5" />
          <span>{t(wf.enabled ? "admin.agents.workflow_enabled" : "admin.agents.workflow_disabled")}</span>
        </button>

        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            icon={<Edit2 className="w-3.5 h-3.5" />}
            onClick={() => onEdit(wf)}
            title={t("admin.agents.edit_workflow")}
          >
            {t("admin.agents.edit")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
            icon={<Trash2 className="w-3.5 h-3.5" />}
            onClick={() => onDelete(wf)}
            title={t("admin.agents.delete_workflow")}
          >
            {t("common.delete")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10"
            icon={<Eye className="w-3.5 h-3.5" />}
            onClick={() => onInspect(wf)}
          >
            {t("admin.agents.inspect_workflow")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
