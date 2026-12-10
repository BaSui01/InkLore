/**
 * @inklore/admin-console - 项目 HTTP MCP 访问密钥（API Key）管理卡片
 * 支持创建长期/定期失效的管理端 MCP API Key、一次披露复制以及安全吊销。
 */

import { useState, type FormEvent } from "react";
import { KeyRound, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import { Badge, Button, CopyButton, Input, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import {
  type PlatformMcpApiKey,
  createPlatformMcpKey,
  revokePlatformMcpKey,
} from "../api/adminApi";

interface McpKeysCardProps {
  keys: PlatformMcpApiKey[];
  loading: boolean;
  canManageKeys: boolean;
  latestSecret: string | null;
  onCreated: (createdSecret: string, item: PlatformMcpApiKey) => void;
  onRevoked: (id: string) => void;
  onDismissSecret: () => void;
  onError: (err: unknown) => void;
}

export function McpKeysCard({
  keys,
  loading,
  canManageKeys,
  latestSecret,
  onCreated,
  onRevoked,
  onDismissSecret,
  onError,
}: McpKeysCardProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const defaultKeyName = t("admin.mcp_page.key_default_name");
  const [name, setName] = useState(defaultKeyName);
  const [readOnly, setReadOnly] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState(0);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!canManageKeys || !trimmed || creating) return;
    setCreating(true);
    try {
      const res = await createPlatformMcpKey({
        name: trimmed,
        read_only: readOnly,
        expires_in_days: expiresInDays,
      });
      onCreated(res.api_key, res.key);
      setName(defaultKeyName);
      setReadOnly(false);
      setExpiresInDays(0);
      toast.success(t("admin.mcp_page.key_create_success"));
    } catch (err: unknown) {
      onError(err);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (!canManageKeys) return;
    setRevokingId(id);
    try {
      await revokePlatformMcpKey(id);
      setConfirmRevokeId(null);
      onRevoked(id);
      toast.success(t("admin.mcp_page.key_revoke_success"));
    } catch (err: unknown) {
      onError(err);
    } finally {
      setRevokingId(null);
    }
  };

  const nowMs = Date.now();

  return (
    <div className="inklore-glass-card rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] overflow-hidden">
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/10 text-[var(--action-primary)] flex items-center justify-center">
            <KeyRound className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t("admin.mcp_page.keys_section", String(keys.filter((k) => !k.revoked_at).length))}
            </h2>
          </div>
        </div>
      </div>

      <div className="p-5 space-y-4 text-xs">
        {/* Create Key Form */}
        {canManageKeys ? (
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="p-3.5 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] flex flex-wrap items-center gap-2.5"
          >
            <div className="flex-1 min-w-[200px]">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("admin.mcp_page.key_name_ph")}
                maxLength={80}
                disabled={creating}
                className="h-8 text-xs"
              />
            </div>

            <select
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Number(e.target.value))}
              disabled={creating}
              aria-label={t("admin.mcp_page.key_expiry_label")}
              className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
            >
              <option value={0}>{t("admin.mcp_page.key_expiry_never")}</option>
              <option value={30}>{t("admin.mcp_page.key_expiry_days", "30")}</option>
              <option value={90}>{t("admin.mcp_page.key_expiry_days", "90")}</option>
              <option value={365}>{t("admin.mcp_page.key_expiry_days", "365")}</option>
            </select>

            <label className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                disabled={creating}
                className="w-3.5 h-3.5 accent-[var(--action-primary)] cursor-pointer"
              />
              <span>{t("admin.mcp_page.badge_readonly")}</span>
            </label>

            <Button
              type="submit"
              size="sm"
              variant="primary"
              loading={creating}
              disabled={!name.trim()}
              icon={<Plus className="w-3.5 h-3.5 text-[var(--action-on-primary)]" />}
            >
              {t("admin.mcp_page.key_create_btn")}
            </Button>
          </form>
        ) : (
          <div className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
            {t("admin.mcp_page.keys_operator_only_hint")}
          </div>
        )}

        {/* One-time Created Secret Reveal */}
        {latestSecret && (
          <div className="p-3.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-medium text-xs">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{t("admin.mcp_page.key_reveal_once_title")}</span>
              </div>
              <button
                type="button"
                aria-label={t("admin.audit.btn_close")}
                onClick={onDismissSecret}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 pl-3 pr-1.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-emerald-500/30 font-mono text-[11px] text-[var(--text-primary)]">
              <span className="truncate select-all">{latestSecret}</span>
              <CopyButton
                text={latestSecret}
                size="sm"
                variant="primary"
                label={t("admin.mcp_page.key_copy_secret")}
                onCopied={() => toast.success(t("ui.copied"))}
              />
            </div>
          </div>
        )}

        {/* Keys List */}
        {loading && keys.length === 0 ? (
          <div className="py-4 text-center text-[var(--text-muted)]">{t("common.loading")}</div>
        ) : keys.length === 0 ? (
          <div className="py-5 text-center text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-xl">
            {t("admin.mcp_page.keys_empty")}
          </div>
        ) : (
          <div className="rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] bg-[var(--input-bg,var(--bg-paper))]">
            {keys.map((k) => {
              const isRevoked = Boolean(k.revoked_at);
              const isExpired = !isRevoked && Boolean(k.expires_at && new Date(k.expires_at).getTime() <= nowMs);
              const isConfirming = confirmRevokeId === k.id;

              return (
                <div
                  key={k.id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-[var(--text-primary)]">{k.name}</span>
                      <code className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                        {k.key_prefix}
                      </code>
                      <Badge size="sm" variant={k.read_only ? "info" : "warning"}>
                        {k.read_only
                          ? t("admin.mcp_page.badge_readonly")
                          : t("admin.mcp_page.badge_mutating")}
                      </Badge>
                      {isRevoked ? (
                        <Badge size="sm" variant="danger">
                          {t("admin.mcp_page.key_status_revoked")}
                        </Badge>
                      ) : isExpired ? (
                        <Badge size="sm" variant="danger">
                          {t("admin.mcp_page.key_status_expired")}
                        </Badge>
                      ) : (
                        <Badge size="sm" variant="success">
                          {t("admin.mcp_page.key_status_active")}
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                      <span>
                        {t("admin.mcp_page.key_created_at")}:{" "}
                        {new Date(k.created_at).toLocaleString()}
                      </span>
                      {k.last_used_at && (
                        <span>
                          {t("admin.mcp_page.key_last_used")}:{" "}
                          {new Date(k.last_used_at).toLocaleString()}
                        </span>
                      )}
                      {k.expires_at && (
                        <span>
                          {t("admin.mcp_page.key_expires_at")}:{" "}
                          {new Date(k.expires_at).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                  </div>

                  {!isRevoked && canManageKeys && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isConfirming ? (
                        <>
                          <Button
                            size="sm"
                            variant="danger"
                            loading={revokingId === k.id}
                            onClick={() => void handleRevoke(k.id)}
                          >
                            {t("admin.mcp_page.key_confirm_revoke")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={revokingId === k.id}
                            onClick={() => setConfirmRevokeId(null)}
                          >
                            {t("common.cancel")}
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<Trash2 className="w-3.5 h-3.5 text-rose-500" />}
                          onClick={() => setConfirmRevokeId(k.id)}
                        >
                          {t("admin.mcp_page.key_revoke_btn")}
                        </Button>
                      )}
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
