/**
 * @inklore/admin-console - 当前项目运维 MCP 服务配置与工具目录路由组件
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Globe,
  Link2,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
} from "lucide-react";
import { generateUUID, isApiError } from "@inklore/contracts";
import {
  Badge,
  Button,
  CopyButton,
  SegmentedControl,
  SkeletonCard,
  useToast,
} from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { AdminHeader } from "../components/AdminHeader";
import { AdminNotice } from "../components/AdminNotice";
import { useAdminSession } from "../context/AdminSessionContext";
import { navigateAdmin } from "../navigation";
import { McpKeysCard } from "./McpKeysCard";
import { McpOpsToolsPanel } from "./McpOpsToolsPanel";
import {
  type PlatformMcpApiKey,
  type PlatformMcpSettings,
  fetchPlatformMcpKeys,
  fetchPlatformMcpSettings,
  updatePlatformMcpSettings,
} from "../api/adminApi";

type ClientSnippetMode = "antigravity" | "http";

function parseOriginInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function validateOriginEntries(origins: string[]): string | null {
  for (const entry of origins) {
    try {
      const parsed = new URL(entry);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || parsed.origin !== entry) {
        return entry;
      }
    } catch {
      return entry;
    }
  }
  return null;
}

export function McpServersRoute() {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated, snapshot } = useAdminSession();

  const roles = snapshot.principal?.roles || [];
  const globalRoles = snapshot.principal?.global_roles || [];
  const isSuperAdmin = globalRoles.includes("super_admin");
  const canManageKeys = isSuperAdmin || globalRoles.includes("operator") || roles.includes("operator");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<PlatformMcpSettings | null>(null);
  const [mcpKeys, setMcpKeys] = useState<PlatformMcpApiKey[]>([]);
  const [latestSecret, setLatestSecret] = useState<{ id: string; secret: string } | null>(null);
  const [snippetMode, setSnippetMode] = useState<ClientSnippetMode>("antigravity");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const draftIdempotencyKeyRef = useRef<string>(generateUUID());

  // Draft form state for project Ops MCP runtime configuration
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [draftReadOnly, setDraftReadOnly] = useState(false);
  const [draftRoutingHeaders, setDraftRoutingHeaders] = useState(false);
  const [draftOriginsText, setDraftOriginsText] = useState("");

  const resetDraftIdempotencyKey = useCallback(() => {
    draftIdempotencyKeyRef.current = generateUUID();
  }, []);

  const dismissNotice = useCallback(() => {
    setLoadError(null);
    setActionError(null);
  }, []);

  const syncDraftFromSettings = useCallback((data: PlatformMcpSettings) => {
    setSettings(data);
    setDraftEnabled(data.enabled);
    setDraftReadOnly(data.read_only);
    setDraftRoutingHeaders(data.routing_headers);
    setDraftOriginsText((data.allowed_origins || []).join("\n"));
    resetDraftIdempotencyKey();
  }, [resetDraftIdempotencyKey]);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [res, keysRes] = await Promise.all([
        fetchPlatformMcpSettings(),
        fetchPlatformMcpKeys(),
      ]);
      syncDraftFromSettings(res);
      setMcpKeys(keysRes);
      setLatestSecret((prev) => {
        if (!prev) return null;
        const matched = keysRes.find((item) => item.id === prev.id);
        return matched && !matched.revoked_at ? prev : null;
      });
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [syncDraftFromSettings]);

  useEffect(() => {
    if (isAuthenticated) {
      void loadSettings();
    }
  }, [isAuthenticated, loadSettings]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings || saving || !isSuperAdmin) return;

    const origins = parseOriginInput(draftOriginsText);
    const invalidOrigin = validateOriginEntries(origins);
    if (invalidOrigin) {
      setActionError(new Error(t("admin.mcp_page.origins_invalid", invalidOrigin)));
      return;
    }

    setSaving(true);
    setActionError(null);
    try {
      const updated = await updatePlatformMcpSettings(
        {
          enabled: draftEnabled,
          read_only: draftReadOnly,
          routing_headers: draftRoutingHeaders,
          allowed_origins: origins,
          expected_revision: settings.revision,
        },
        draftIdempotencyKeyRef.current
      );
      syncDraftFromSettings(updated);
      toast.success(t("admin.mcp_page.save_success"));
    } catch (err: unknown) {
      if (isApiError(err) && err.httpStatus === 409) {
        try {
          const fresh = await fetchPlatformMcpSettings();
          setSettings(fresh);
          resetDraftIdempotencyKey();
        } catch {
          // Preserve conflict error below even if background refresh fails.
        }
      }
      setActionError(err);
    } finally {
      setSaving(false);
    }
  };

  const apiHttpOrigin = useMemo(() => {
    if (typeof window === "undefined") return "http://127.0.0.1:8080";
    if (window.location.port === "3000" || window.location.port === "3001") {
      return `${window.location.protocol}//${window.location.hostname}:8080`;
    }
    if (window.location.port === "29001" || window.location.port === "29000") {
      return `${window.location.protocol}//${window.location.hostname}:29080`;
    }
    return window.location.origin;
  }, []);

  const streamableEndpointUrl = `${apiHttpOrigin}/v1/mcp`;
  const legacySseEndpointUrl = `${apiHttpOrigin}/v1/mcp/sse`;
  const tokenPlaceholder = latestSecret?.secret || "<MCP_API_KEY>";

  const clientConfigSnippet = useMemo(() => {
    if (snippetMode === "antigravity") {
      const args = [
        "-y",
        "mcp-remote",
        streamableEndpointUrl,
        ...(streamableEndpointUrl.startsWith("http://") ? ["--allow-http"] : []),
        "--header",
        `Authorization: Bearer ${tokenPlaceholder}`,
      ];
      return JSON.stringify(
        {
          mcpServers: {
            "inklore-ops": {
              command: "npx",
              args,
            },
          },
        },
        null,
        2
      );
    }
    return JSON.stringify(
      {
        mcpServers: {
          "inklore-ops": {
            type: "http",
            url: streamableEndpointUrl,
            headers: {
              Authorization: `Bearer ${tokenPlaceholder}`,
            },
          },
        },
      },
      null,
      2
    );
  }, [snippetMode, streamableEndpointUrl, tokenPlaceholder]);

  const isDirty = useMemo(() => {
    if (!settings) return false;
    return (
      draftEnabled !== settings.enabled ||
      draftReadOnly !== settings.read_only ||
      draftRoutingHeaders !== settings.routing_headers ||
      parseOriginInput(draftOriginsText).join(",") !== (settings.allowed_origins || []).join(",")
    );
  }, [settings, draftEnabled, draftReadOnly, draftRoutingHeaders, draftOriginsText]);

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col min-h-0 w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={actionError ?? loadError}
        onRetry={actionError == null && loadError != null ? () => void loadSettings() : undefined}
        onDismiss={dismissNotice}
      />

      <AdminHeader
        title={t("admin.mcp_page.title")}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              icon={<ShieldCheck className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              onClick={() => navigateAdmin("/logs?search=mcp")}
            >
              {t("admin.mcp_page.view_audit_logs")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={loading}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={() => void loadSettings()}
            >
              {t("common.refresh")}
            </Button>
          </div>
        }
      />

      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 p-5 sm:p-6 space-y-5">
          {loading && !settings ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <SkeletonCard lines={4} showFooter />
                <SkeletonCard lines={4} showFooter />
              </div>
              <SkeletonCard lines={5} />
            </div>
          ) : settings ? (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
                {/* Left: Live Runtime Configuration */}
                <form
                  onSubmit={(e) => void handleSaveSettings(e)}
                  className="xl:col-span-7 inklore-glass-card rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] overflow-hidden flex flex-col"
                >
                  <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/10 text-[var(--action-primary)] flex items-center justify-center">
                        <Server className="w-4 h-4" />
                      </span>
                      <div>
                        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                          {t("admin.mcp_page.config_section")}
                        </h2>
                      </div>
                    </div>
                    <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                      rev {settings.revision}
                    </Badge>
                  </div>

                  <div className="p-5 space-y-4 text-xs flex-1">
                    {/* Enabled toggle */}
                    <label className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] cursor-pointer hover:border-[var(--border-control)] transition-colors">
                      <span className="font-medium text-[var(--text-primary)] block">
                        {t("admin.mcp_page.enabled_label")}
                      </span>
                      <input
                        type="checkbox"
                        checked={draftEnabled}
                        onChange={(e) => {
                          setDraftEnabled(e.target.checked);
                          resetDraftIdempotencyKey();
                        }}
                        disabled={saving || !isSuperAdmin}
                        className="w-4 h-4 accent-[var(--action-primary)] cursor-pointer shrink-0"
                      />
                    </label>

                    {/* Read-only toggle */}
                    <label className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] cursor-pointer hover:border-[var(--border-control)] transition-colors">
                      <span className="font-medium text-[var(--text-primary)] block">
                        {t("admin.mcp_page.readonly_label")}
                      </span>
                      <input
                        type="checkbox"
                        checked={draftReadOnly}
                        onChange={(e) => {
                          setDraftReadOnly(e.target.checked);
                          resetDraftIdempotencyKey();
                        }}
                        disabled={saving || !isSuperAdmin}
                        className="w-4 h-4 accent-[var(--action-primary)] cursor-pointer shrink-0"
                      />
                    </label>

                    {/* Routing headers toggle */}
                    <label className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] cursor-pointer hover:border-[var(--border-control)] transition-colors">
                      <span className="font-medium text-[var(--text-primary)] block">
                        {t("admin.mcp_page.routing_headers_label")}
                      </span>
                      <input
                        type="checkbox"
                        checked={draftRoutingHeaders}
                        onChange={(e) => {
                          setDraftRoutingHeaders(e.target.checked);
                          resetDraftIdempotencyKey();
                        }}
                        disabled={saving || !isSuperAdmin}
                        className="w-4 h-4 accent-[var(--action-primary)] cursor-pointer shrink-0"
                      />
                    </label>

                    {/* Allowed origins */}
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                        <Globe className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                        <span>{t("admin.mcp_page.origins_label")}</span>
                      </label>
                      <textarea
                        rows={3}
                        value={draftOriginsText}
                        onChange={(e) => {
                          setDraftOriginsText(e.target.value);
                          resetDraftIdempotencyKey();
                        }}
                        disabled={saving || !isSuperAdmin}
                        placeholder={t("admin.mcp_page.origins_ph")}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/20"
                      />
                    </div>
                  </div>

                  <div className="px-5 py-3.5 bg-[var(--table-head-bg)] border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    {!isSuperAdmin ? (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {t("admin.mcp_page.super_admin_only_hint")}
                      </span>
                    ) : <span />}
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      loading={saving}
                      disabled={!isSuperAdmin || (!isDirty && !saving)}
                      icon={<Save className="w-3.5 h-3.5 text-[var(--action-on-primary)]" />}
                    >
                      {t("admin.mcp_page.save_btn")}
                    </Button>
                  </div>
                </form>

                {/* Right: Endpoints & Config Snippet */}
                <div className="xl:col-span-5 inklore-glass-card rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex items-center gap-2.5">
                    <span className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/10 text-[var(--action-primary)] flex items-center justify-center">
                      <Link2 className="w-4 h-4" />
                    </span>
                    <div>
                      <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                        {t("admin.mcp_page.endpoints_section")}
                      </h2>
                    </div>
                  </div>

                  <div className="p-5 space-y-4 text-xs flex-1">
                    <div className="space-y-1.5">
                      <span className="text-[11px] font-medium text-[var(--text-muted)] block">
                        {t("admin.mcp_page.endpoint_streamable")}
                      </span>
                      <div className="flex items-center justify-between gap-2 pl-3 pr-1.5 py-1.5 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)]">
                        <span className="truncate" title={streamableEndpointUrl}>
                          {streamableEndpointUrl}
                        </span>
                        <CopyButton
                          text={streamableEndpointUrl}
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7 shrink-0"
                          onCopied={() => toast.success(t("ui.copied"))}
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-[11px] font-medium text-[var(--text-muted)] block">
                        {t("admin.mcp_page.endpoint_sse")}
                      </span>
                      <div className="flex items-center justify-between gap-2 pl-3 pr-1.5 py-1.5 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)]">
                        <span className="truncate" title={legacySseEndpointUrl}>
                          {legacySseEndpointUrl}
                        </span>
                        <CopyButton
                          text={legacySseEndpointUrl}
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7 shrink-0"
                          onCopied={() => toast.success(t("ui.copied"))}
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[11px] font-medium text-[var(--text-muted)]">
                          {t("admin.mcp_page.client_snippet_label")}
                        </span>
                        <CopyButton
                          text={clientConfigSnippet}
                          size="sm"
                          variant="ghost"
                          onCopied={() => toast.success(t("ui.copied"))}
                        />
                      </div>
                      <SegmentedControl
                        size="sm"
                        value={snippetMode}
                        onChange={(val) => setSnippetMode(val as ClientSnippetMode)}
                        ariaLabel={t("admin.mcp_page.client_snippet_label")}
                        options={[
                          { value: "antigravity", label: t("admin.mcp_page.client_mode_antigravity") },
                          { value: "http", label: t("admin.mcp_page.client_mode_http") },
                        ]}
                      />
                      <pre className="p-3 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)] overflow-x-auto leading-relaxed">
                        {clientConfigSnippet}
                      </pre>
                    </div>
                  </div>
                </div>
              </div>

              {/* MCP API Keys Management */}
              <McpKeysCard
                keys={mcpKeys}
                loading={loading}
                canManageKeys={canManageKeys}
                latestSecret={latestSecret?.secret ?? null}
                onCreated={(secret, item) => {
                  setLatestSecret({ id: item.id, secret });
                  setMcpKeys((prev) => [item, ...prev]);
                }}
                onRevoked={(id) => {
                  setMcpKeys((prev) =>
                    prev.map((k) =>
                      k.id === id ? { ...k, revoked_at: new Date().toISOString() } : k
                    )
                  );
                  setLatestSecret((prev) => (prev?.id === id ? null : prev));
                }}
                onDismissSecret={() => setLatestSecret(null)}
                onError={(err) => setActionError(err)}
              />

              {/* Full-width Enhanced Built-in Ops Tools & Managed Resources */}
              <McpOpsToolsPanel
                tools={settings.tools || []}
                resources={settings.resources || []}
                runtimeReadOnly={settings.runtime_read_only}
              />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
