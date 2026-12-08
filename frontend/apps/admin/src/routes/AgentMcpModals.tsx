import { useEffect, useState } from "react";
import { AlertCircle, Check, KeyRound, Radar, RefreshCw, Shield, Wrench } from "lucide-react";
import { Badge, Button, Input, Modal, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { safeErrorText } from "@inklore/transport";
import {
  type CreateMCPServerPayload,
  type MCPDiscoveryResult,
  type MCPServerMethod,
  type MCPServerSecretKind,
  type MCPServerView,
  type MCPSyncToolsResult,
  createMcpServer,
  syncMcpServerTools,
  updateMcpServer,
} from "../api/adminApi";

const ALL_MCP_METHODS: MCPServerMethod[] = [
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/read",
];

const ENV_REF_RE = /^[A-Z][A-Z0-9_]{0,127}$/;

interface McpServerEditModalProps {
  open: boolean;
  server: MCPServerView | null;
  onClose: () => void;
  onSaved: (saved: MCPServerView) => void;
}

export function McpServerEditModal({
  open,
  server,
  onClose,
  onSaved,
}: McpServerEditModalProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const [title, setTitle] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [secretKind, setSecretKind] = useState<MCPServerSecretKind>("secret_store");
  const [secret, setSecret] = useState("");
  const [envRef, setEnvRef] = useState("");
  const [allowedMethods, setAllowedMethods] = useState<MCPServerMethod[]>([
    "tools/list",
    "tools/call",
  ]);
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setSecret("");
    if (server) {
      setTitle(server.title);
      setEndpoint(server.endpoint);
      setSecretKind(server.secret_kind || "env_ref");
      setEnvRef(server.secret_kind === "secret_store" ? "" : server.env_ref || "");
      setAllowedMethods(
        server.allowed_methods?.length ? [...server.allowed_methods] : ["tools/list"]
      );
      setEnabled(server.enabled);
    } else {
      setTitle("");
      setEndpoint("");
      setSecretKind("secret_store");
      setEnvRef("");
      setAllowedMethods(["tools/list", "tools/call", "resources/list", "resources/read"]);
      setEnabled(true);
    }
  }, [open, server]);

  const toggleMethod = (method: MCPServerMethod) => {
    setAllowedMethods((prev) =>
      prev.includes(method) ? prev.filter((m) => m !== method) : [...prev, method]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    const trimmedEndpoint = endpoint.trim();
    const trimmedEnvRef = envRef.trim();
    const trimmedSecret = secret.trim();

    if (!trimmedTitle || !trimmedEndpoint || allowedMethods.length === 0) {
      setFormError(t("admin.mcp.err_required"));
      return;
    }
    if (!trimmedEndpoint.startsWith("https://")) {
      setFormError(t("admin.mcp.err_https"));
      return;
    }
    if (secretKind === "secret_store") {
      const needsSecret = !server || !server.has_secret;
      if (needsSecret && !trimmedSecret) {
        setFormError(t("admin.mcp.err_secret_required"));
        return;
      }
    } else if (!ENV_REF_RE.test(trimmedEnvRef)) {
      setFormError(t("admin.mcp.err_env_ref"));
      return;
    }

    const payload: CreateMCPServerPayload = {
      title: trimmedTitle,
      endpoint: trimmedEndpoint,
      env_ref: secretKind === "secret_store" ? "MCP_SECRET_STORE" : trimmedEnvRef,
      secret_kind: secretKind,
      ...(secretKind === "secret_store" && trimmedSecret ? { secret: trimmedSecret } : {}),
      allowed_methods: allowedMethods,
      enabled,
    };

    setSubmitting(true);
    setFormError(null);
    try {
      const saved = server
        ? await updateMcpServer(server.id, {
            ...payload,
            expected_revision: server.revision,
          })
        : await createMcpServer(payload);
      toast.success(t("common.success"));
      onSaved(saved);
      onClose();
    } catch (err: unknown) {
      setFormError(safeErrorText(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      maxWidth="xl"
      title={t(server ? "admin.mcp.edit_server" : "admin.mcp.new_server")}
      subtitle={server ? `rev ${server.revision}` : undefined}
      footer={
        <div className="flex items-center justify-end gap-2 w-full">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            {t("admin.agents.cancel")}
          </Button>
          <Button type="submit" form="mcp-server-form" variant="primary" size="sm" loading={submitting}>
            {t("common.save")}
          </Button>
        </div>
      }
    >
      <form id="mcp-server-form" onSubmit={handleSubmit} className="space-y-4">
        {formError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{formError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
            <span>{t("admin.mcp.title_label")}</span>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("admin.mcp.title_ph")}
              maxLength={120}
              required
            />
          </label>
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[var(--text-secondary)]">
              <span>{t("admin.mcp.endpoint_label")}</span>
              <Input
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={t("admin.mcp.endpoint_ph")}
                className="font-mono mt-1.5"
                required
              />
            </label>
            <p className="text-[11px] text-[var(--text-muted)]">{t("admin.mcp.endpoint_hint")}</p>
          </div>
        </div>

        <div className="space-y-2 p-3.5 rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-decorative)]">
          <label className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-[var(--action-primary)]" />
            <span>{t("admin.mcp.secret_kind_label")}</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(["secret_store", "env_ref"] as const).map((kind) => {
              const active = secretKind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setSecretKind(kind)}
                  className={`text-left p-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)] text-[var(--text-primary)] font-semibold"
                      : "bg-[var(--bg-surface)] border-[var(--border-decorative)] text-[var(--text-secondary)]"
                  }`}
                >
                  {t(
                    kind === "secret_store"
                      ? "admin.mcp.secret_kind_store"
                      : "admin.mcp.secret_kind_env"
                  )}
                </button>
              );
            })}
          </div>

          {secretKind === "secret_store" ? (
            <div className="pt-2 space-y-2">
              {server?.has_secret && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge size="sm" variant="success">
                    {t("admin.mcp.secret_configured")}
                  </Badge>
                  {server.secret_fingerprint && (
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {t("admin.mcp.secret_fingerprint", server.secret_fingerprint.slice(0, 12))}
                    </span>
                  )}
                </div>
              )}
              <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <span>{t("admin.mcp.secret_label")}</span>
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={t(
                    server?.has_secret ? "admin.mcp.secret_ph_keep" : "admin.mcp.secret_ph_new"
                  )}
                  className="font-mono"
                />
              </label>
            </div>
          ) : (
            <div className="pt-2 space-y-1.5">
              <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <span>{t("admin.mcp.env_ref_label")}</span>
                <Input
                  value={envRef}
                  onChange={(e) => setEnvRef(e.target.value.toUpperCase())}
                  placeholder={t("admin.mcp.env_ref_ph")}
                  className="font-mono"
                />
              </label>
              <p className="text-[11px] text-[var(--text-muted)]">{t("admin.mcp.env_ref_hint")}</p>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[var(--text-primary)]">
            {t("admin.mcp.methods_label")}
          </span>
          <div className="flex flex-wrap gap-2">
            {ALL_MCP_METHODS.map((method) => {
              const checked = allowedMethods.includes(method);
              return (
                <button
                  key={method}
                  type="button"
                  onClick={() => toggleMethod(method)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                    checked
                      ? "bg-[var(--action-primary)]/12 border-[var(--action-primary)] text-[var(--action-primary)] font-semibold"
                      : "bg-[var(--bg-surface)] border-[var(--border-decorative)] text-[var(--text-secondary)]"
                  }`}
                >
                  {checked && <Check className="w-3 h-3" />}
                  <span>{method}</span>
                </button>
              );
            })}
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="rounded accent-[var(--action-primary)] h-4 w-4"
          />
          <span>{t("admin.agents.enabled")}</span>
        </label>
      </form>
    </Modal>
  );
}

interface McpDiscoveryModalProps {
  open: boolean;
  server: MCPServerView | null;
  discovery: MCPDiscoveryResult | null;
  discovering: boolean;
  discoveryError: string | null;
  onRefreshDiscover: () => void;
  onClose: () => void;
  onSynced: (res: MCPSyncToolsResult) => void;
}

export function McpDiscoveryModal({
  open,
  server,
  discovery,
  discovering,
  discoveryError,
  onRefreshDiscover,
  onClose,
  onSynced,
}: McpDiscoveryModalProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [prefix, setPrefix] = useState("mcp");
  const [sideEffect, setSideEffect] = useState<"read_only" | "transactional" | "external">(
    "external"
  );
  const [approvalRequired, setApprovalRequired] = useState(true);
  const [timeoutSeconds, setTimeoutSeconds] = useState("30");
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSyncError(null);
    setSelectedTools((discovery?.tools || []).map((tool) => tool.name));
    if (server?.title) {
      const slug = server.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 20);
      setPrefix(slug && /^[a-z]/.test(slug) ? slug : "mcp");
    } else {
      setPrefix("mcp");
    }
  }, [open, discovery, server]);

  const toggleTool = (name: string) => {
    setSelectedTools((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]
    );
  };

  const handleSync = async () => {
    if (!server) return;
    if (selectedTools.length === 0) {
      setSyncError(t("admin.mcp.err_select_tool"));
      return;
    }
    const timeoutNum = Math.max(1, Math.min(120, Number(timeoutSeconds) || 30));
    setSyncing(true);
    setSyncError(null);
    try {
      const res = await syncMcpServerTools(server.id, {
        tool_names: selectedTools,
        tool_key_prefix: prefix.trim() || "mcp",
        side_effect: sideEffect,
        approval_required: sideEffect === "external" ? true : approvalRequired,
        timeout_seconds: timeoutNum,
        enabled: syncEnabled,
      });
      toast.success(
        t("admin.mcp.sync_success", String(res.synced_count), res.protocol_version || "-")
      );
      onSynced(res);
    } catch (err: unknown) {
      setSyncError(safeErrorText(err, t));
    } finally {
      setSyncing(false);
    }
  };

  const tools = discovery?.tools || [];
  const resources = discovery?.resources || [];

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!syncing) onClose();
      }}
      maxWidth="2xl"
      title={
        <div className="flex items-center gap-2">
          <Radar className="w-4 h-4 text-[var(--action-primary)]" />
          <span className="truncate">{t("admin.mcp.discover_title", server?.title ?? "")}</span>
        </div>
      }
      subtitle={server?.endpoint}
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${discovering ? "animate-spin" : ""}`} />}
            onClick={onRefreshDiscover}
            disabled={discovering || syncing}
          >
            {t(discovering ? "admin.mcp.discovering" : "common.refresh")}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={syncing}>
              {t("admin.agents.cancel")}
            </Button>
            {tools.length > 0 && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={syncing}
                disabled={discovering || selectedTools.length === 0}
                onClick={handleSync}
              >
                {t("admin.mcp.sync_btn", String(selectedTools.length))}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {discoveryError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium"
          >
            {discoveryError}
          </div>
        )}
        {syncError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium"
          >
            {syncError}
          </div>
        )}

        {discovering && !discovery ? (
          <p className="py-8 text-center text-xs text-[var(--text-muted)]">
            {t("admin.mcp.discovering")}
          </p>
        ) : (
          discovery && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge size="sm" variant="info" className="font-mono">
                  {t("admin.mcp.protocol_version", discovery.protocol_version || "-")}
                </Badge>
                {discovery.era && (
                  <Badge size="sm" variant="secondary" className="font-mono">
                    {t("admin.mcp.era_label", discovery.era)}
                  </Badge>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                    <span>{t("admin.mcp.remote_tools", String(tools.length))}</span>
                  </span>
                  {tools.length > 0 && (
                    <div className="flex items-center gap-3 text-xs">
                      <button
                        type="button"
                        onClick={() => setSelectedTools(tools.map((item) => item.name))}
                        className="text-[var(--action-primary)] hover:underline cursor-pointer"
                      >
                        {t("admin.mcp.sync_all_btn")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedTools([])}
                        className="text-[var(--text-muted)] hover:underline cursor-pointer"
                      >
                        {t("admin.mcp.sync_clear_btn")}
                      </button>
                    </div>
                  )}
                </div>

                {tools.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)] p-3 rounded-xl bg-[var(--bg-subtle)]">
                    {t("admin.mcp.no_remote_tools")}
                  </p>
                ) : (
                  <div className="max-h-52 overflow-y-auto space-y-2 pr-1">
                    {tools.map((tool) => {
                      const checked = selectedTools.includes(tool.name);
                      return (
                        <label
                          key={tool.name}
                          className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                            checked
                              ? "bg-[var(--action-primary)]/8 border-[var(--action-primary)]/40"
                              : "bg-[var(--bg-surface)] border-[var(--border-decorative)]"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTool(tool.name)}
                            className="mt-0.5 rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {tool.title || tool.name}
                              </span>
                              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                {tool.name}
                              </span>
                            </div>
                            {tool.description && (
                              <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                                {tool.description}
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {tools.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-decorative)] space-y-3">
                  <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                    <span>{t("admin.mcp.sync_section_title")}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="block space-y-1 text-xs font-medium text-[var(--text-secondary)]">
                      <span>{t("admin.mcp.sync_prefix_label")}</span>
                      <Input
                        value={prefix}
                        onChange={(e) => setPrefix(e.target.value)}
                        className="font-mono text-xs"
                      />
                    </label>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-[var(--text-secondary)]">
                        {t("admin.mcp.sync_side_effect")}
                      </label>
                      <select
                        value={sideEffect}
                        onChange={(e) => {
                          const next = e.target.value as "read_only" | "transactional" | "external";
                          setSideEffect(next);
                          if (next === "external") setApprovalRequired(true);
                        }}
                        className="w-full h-9 px-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs font-mono"
                      >
                        <option value="read_only">read_only</option>
                        <option value="transactional">transactional</option>
                        <option value="external">external</option>
                      </select>
                    </div>
                    <label className="block space-y-1 text-xs font-medium text-[var(--text-secondary)]">
                      <span>{t("admin.mcp.sync_timeout")}</span>
                      <Input
                        type="number"
                        min={1}
                        max={120}
                        value={timeoutSeconds}
                        onChange={(e) => setTimeoutSeconds(e.target.value)}
                        className="font-mono text-xs"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sideEffect === "external" ? true : approvalRequired}
                        disabled={sideEffect === "external"}
                        onChange={(e) => setApprovalRequired(e.target.checked)}
                        className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                      />
                      <span>{t("admin.mcp.sync_approval")}</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={syncEnabled}
                        onChange={(e) => setSyncEnabled(e.target.checked)}
                        className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                      />
                      <span>{t("admin.mcp.sync_enabled")}</span>
                    </label>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <span className="text-xs font-semibold text-[var(--text-primary)] block">
                  {t("admin.mcp.remote_resources", String(resources.length))}
                </span>
                {resources.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)] p-3 rounded-xl bg-[var(--bg-subtle)]">
                    {t("admin.mcp.no_remote_resources")}
                  </p>
                ) : (
                  <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                    {resources.map((res) => (
                      <div
                        key={res.uri}
                        className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs"
                      >
                        <div className="font-medium text-[var(--text-primary)]">
                          {res.title || res.name || res.uri}
                        </div>
                        <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">
                          {res.uri}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )
        )}
      </div>
    </Modal>
  );
}
