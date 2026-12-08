import { useCallback, useEffect, useMemo, useState } from "react";
import { Edit2, KeyRound, Plus, Power, Radar, Server, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  SkeletonCard,
  useToast,
} from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { safeErrorText } from "@inklore/transport";
import { EmptyState } from "../components/EmptyState";
import {
  type AgentToolView,
  type MCPDiscoveryResult,
  type MCPServerView,
  deleteMcpServer,
  discoverMcpServer,
  fetchAgentTools,
  fetchMcpServers,
  updateMcpServer,
} from "../api/adminApi";
import { McpDiscoveryModal, McpServerEditModal } from "./AgentMcpModals";

interface AgentMcpServersPanelProps {
  searchQuery: string;
  createSignal: number;
  refreshSignal: number;
  onError: (err: unknown) => void;
}

export function AgentMcpServersPanel({
  searchQuery,
  createSignal,
  refreshSignal,
  onError,
}: AgentMcpServersPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const [servers, setServers] = useState<MCPServerView[]>([]);
  const [tenantTools, setTenantTools] = useState<AgentToolView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<MCPServerView | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<MCPServerView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [discoverServer, setDiscoverServer] = useState<MCPServerView | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryResult, setDiscoveryResult] = useState<MCPDiscoveryResult | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [srvList, toolList] = await Promise.all([
        fetchMcpServers(),
        fetchAgentTools().catch(() => [] as AgentToolView[]),
      ]);
      setServers(srvList);
      setTenantTools(toolList);
      setLoadedOnce(true);
    } catch (err: unknown) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  useEffect(() => {
    if (createSignal > 0) {
      setEditingServer(null);
      setEditOpen(true);
    }
  }, [createSignal]);

  const toolsByServer = useMemo(() => {
    const map = new Map<string, AgentToolView[]>();
    for (const tool of tenantTools) {
      if (!tool.mcp_server_id) continue;
      const list = map.get(tool.mcp_server_id) || [];
      list.push(tool);
      map.set(tool.mcp_server_id, list);
    }
    return map;
  }, [tenantTools]);

  const filteredServers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter((srv) =>
      [srv.title, srv.endpoint, srv.env_ref, ...(srv.allowed_methods || [])].some((val) =>
        (val || "").toLowerCase().includes(q)
      )
    );
  }, [servers, searchQuery]);

  const handleToggleEnabled = async (srv: MCPServerView) => {
    try {
      const updated = await updateMcpServer(srv.id, {
        title: srv.title,
        endpoint: srv.endpoint,
        env_ref: srv.env_ref || "MCP_SECRET_STORE",
        secret_kind: srv.secret_kind,
        allowed_methods: srv.allowed_methods,
        enabled: !srv.enabled,
        expected_revision: srv.revision,
      });
      setServers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      toast.success(t("common.success"));
    } catch (err: unknown) {
      onError(err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteMcpServer(deleteTarget.id, deleteTarget.revision);
      setServers((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
      toast.success(t("common.success"));
    } catch (err: unknown) {
      setDeleteError(safeErrorText(err, t));
    } finally {
      setDeleting(false);
    }
  };

  const runDiscover = async (srv: MCPServerView) => {
    setDiscoverServer(srv);
    setDiscoverOpen(true);
    setDiscovering(true);
    setDiscoveryError(null);
    try {
      const res = await discoverMcpServer(srv.id);
      setDiscoveryResult(res);
    } catch (err: unknown) {
      setDiscoveryResult(null);
      setDiscoveryError(safeErrorText(err, t));
    } finally {
      setDiscovering(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-auto p-4 sm:p-6" role="tabpanel">
      {!loadedOnce && loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : filteredServers.length === 0 ? (
        <div role="status" className="py-10">
          <EmptyState
            icon={<Server className="w-5 h-5 text-[var(--action-primary)]" />}
            title={
              searchQuery.trim()
                ? t("admin.agents.search_empty")
                : t("admin.mcp.empty_title")
            }
            description={
              searchQuery.trim()
                ? t("admin.agents.search_hint")
                : t("admin.mcp.empty_hint")
            }
            action={
              !searchQuery.trim() ? (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setEditingServer(null);
                    setEditOpen(true);
                  }}
                >
                  {t("admin.mcp.new_server")}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredServers.map((srv) => {
            const boundTools = toolsByServer.get(srv.id) || [];
            return (
              <Card key={srv.id} className="p-4 sm:p-5 flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate">
                        {srv.title}
                      </h3>
                      <Badge size="sm" variant={srv.enabled ? "success" : "secondary"}>
                        {t(
                          srv.enabled
                            ? "admin.agents.enabled_status"
                            : "admin.agents.disabled_status"
                        )}
                      </Badge>
                      <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                        rev {srv.revision}
                      </Badge>
                    </div>
                    <p className="text-xs font-mono text-[var(--text-muted)] break-all mt-1">
                      {srv.endpoint}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleToggleEnabled(srv)}
                      title={t("admin.agents.toggle_status")}
                      aria-label={t("admin.agents.toggle_status")}
                    >
                      <Power
                        className={`w-3.5 h-3.5 ${
                          srv.enabled ? "text-[var(--status-success)]" : "text-[var(--text-muted)]"
                        }`}
                      />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingServer(srv);
                        setEditOpen(true);
                      }}
                      title={t("admin.agents.edit")}
                      aria-label={t("admin.agents.edit")}
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(srv);
                      }}
                      title={t("admin.agents.confirm_delete")}
                      aria-label={t("admin.agents.confirm_delete")}
                    >
                      <Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge size="sm" variant="info" className="inline-flex items-center gap-1">
                    <KeyRound className="w-3 h-3" />
                    <span>
                      {srv.secret_kind === "secret_store"
                        ? t("admin.mcp.secret_configured")
                        : `env:${srv.env_ref}`}
                    </span>
                  </Badge>
                  {srv.secret_fingerprint && (
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">
                      {srv.secret_fingerprint.slice(0, 10)}
                    </span>
                  )}
                  {(srv.allowed_methods || []).map((method) => (
                    <Badge key={method} size="sm" variant="secondary" className="font-mono">
                      {method}
                    </Badge>
                  ))}
                </div>

                <div className="p-2.5 rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-decorative)] space-y-1.5">
                  <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    {t("admin.mcp.bound_tools_label", String(boundTools.length))}
                  </div>
                  {boundTools.length === 0 ? (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {t("admin.mcp.no_bound_tools")}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {boundTools.map((tool) => (
                        <Badge
                          key={tool.id}
                          size="sm"
                          variant={tool.enabled ? "success" : "secondary"}
                          className="font-mono"
                        >
                          {tool.tool_key} (v{tool.version})
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Radar className="w-3.5 h-3.5" />}
                    onClick={() => void runDiscover(srv)}
                  >
                    {t("admin.mcp.discover_btn")}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <McpServerEditModal
        open={editOpen}
        server={editingServer}
        onClose={() => setEditOpen(false)}
        onSaved={() => void loadData()}
      />

      <McpDiscoveryModal
        open={discoverOpen}
        server={discoverServer}
        discovery={discoveryResult}
        discovering={discovering}
        discoveryError={discoveryError}
        onRefreshDiscover={() => discoverServer && void runDiscover(discoverServer)}
        onClose={() => setDiscoverOpen(false)}
        onSynced={() => void loadData()}
      />

      <ConfirmDialog
        open={deleteTarget != null}
        onClose={() => {
          if (!deleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
        onConfirm={handleConfirmDelete}
        loading={deleting}
        title={t("admin.mcp.confirm_delete_title", deleteTarget?.title ?? "")}
        description={
          <div className="space-y-2">
            <p>{t("admin.mcp.confirm_delete_desc")}</p>
            <p>{t("admin.agents.confirm_revision", deleteTarget?.revision ?? "—")}</p>
            {deleteError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium"
              >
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
