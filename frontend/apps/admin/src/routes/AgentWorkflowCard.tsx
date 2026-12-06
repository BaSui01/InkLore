import { Workflow, Power, Edit2, Trash2, Eye, ArrowDown } from "lucide-react";
import { Card, Badge, Button, CopyButton } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { AgentWorkflowView } from "../api/adminApi";

interface WorkflowCardProps {
  wf: AgentWorkflowView;
  onToggleEnabled: (wf: AgentWorkflowView) => void;
  onEdit: (wf: AgentWorkflowView) => void;
  onDelete: (wf: AgentWorkflowView) => void;
  onInspect: (wf: AgentWorkflowView) => void;
}

export function WorkflowCard({
  wf,
  onToggleEnabled,
  onEdit,
  onDelete,
  onInspect,
}: WorkflowCardProps) {
  const { t } = useTranslation();
  const nodes = wf.manifest?.nodes ?? [];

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
              <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] mt-0.5">
                <span className="font-mono truncate">{wf.workflow_key || t("admin.agents.workflow_configured")}</span>
                {wf.workflow_key && (
                  <CopyButton text={wf.workflow_key} size="icon" variant="ghost" className="h-5 w-5 shrink-0" />
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Badge variant={wf.enabled ? "success" : "secondary"} size="sm" className="font-mono tabular-nums">
              {t("admin.agents.workflow_version_label", wf.version)}
            </Badge>
          </div>
        </div>

        {/* Connected Capsule Node Pipeline Visualizer */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
            <span>{t("admin.agents.topology_nodes", nodes.length)}</span>
            <Badge variant="outline" size="sm" className="font-mono">
              {t("admin.agents.dag_badge")}
            </Badge>
          </div>

          <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
            {nodes.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] text-center py-3">
                {t("admin.agents.no_preview_nodes")}
              </p>
            ) : (
              <div className="flex flex-col items-stretch">
                {nodes.map((node, nIdx) => {
                  const hasNext = nIdx < nodes.length - 1;
                  const roleKey = ["supervisor", "structure", "writer", "polisher", "reviewer", "tool"].includes(
                    node.role
                  )
                    ? `admin.agents.node_role.${node.role}`
                    : "admin.agents.node_role.other";

                  return (
                    <div key={node.node_key || nIdx} className="flex flex-col items-stretch">
                      {/* Capsule Node */}
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_1px_2px_rgba(24,32,26,0.03)] text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          {/* Status Dot */}
                          <span
                            aria-hidden="true"
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              wf.enabled
                                ? node.required
                                  ? "bg-[var(--status-success)] ring-2 ring-[var(--status-success)]/25"
                                  : "bg-[var(--action-primary)] ring-2 ring-[var(--action-primary)]/20"
                                : "bg-[var(--text-muted)]/50"
                            }`}
                          />
                          <span className="w-5 h-5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-[11px] font-mono font-bold tabular-nums text-[var(--text-secondary)] shrink-0">
                            {nIdx + 1}
                          </span>
                          <span className="font-semibold text-[var(--text-primary)] truncate tabular-nums">
                            {t("admin.agents.node_number", nIdx + 1)}
                          </span>
                          <Badge variant="secondary" size="sm" className="rounded-full shrink-0">
                            {t(roleKey)}
                          </Badge>
                        </div>

                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] shrink-0 tabular-nums">
                          {node.depends_on && node.depends_on.length > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)]">
                              {t("admin.agents.dependency_label")}{" "}
                              {node.depends_on
                                .map((key) => {
                                  const index = nodes.findIndex((item) => item.node_key === key);
                                  return index < 0 ? t("admin.agents.node_role.other") : String(index + 1);
                                })
                                .join(", ")}
                            </span>
                          )}
                          {node.required && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--status-danger)]/12 text-[var(--status-danger)] border border-[var(--status-danger)]/30 font-semibold text-[11px]">
                              {t("admin.agents.required_node")}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Connector Line + Directional Arrow */}
                      {hasNext && (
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
