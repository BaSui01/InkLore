import { useCallback, useEffect, useRef, useState } from "react";
import { KeyRound, Mail, RefreshCw, Send } from "lucide-react";
import { Badge, Button, Card, Input } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { ApiError } from "@inklore/contracts";
import { useAdminSession } from "../context/AdminSessionContext";
import { AdminHeader } from "../components/AdminHeader";
import { AdminNotice } from "../components/AdminNotice";
import { StatusBadge } from "../components/StatusBadge";
import { getMailSettings, saveMailSettings, testMailSettings, MailSettings, MailSettingsInput } from "../api/mailApi";

const selectStyle = "w-full h-9 rounded-xl border border-[var(--border-decorative)] bg-[var(--input-bg,var(--bg-paper))] px-3 text-sm text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/25 transition-colors cursor-pointer";

export function MailSettingsRoute() {
  const { t } = useTranslation();
  const { snapshot } = useAdminSession();
  const allowed = snapshot.principal?.global_roles?.includes("super_admin") === true;
  const [settings, setSettings] = useState<MailSettings | null>(null);
  const [form, setForm] = useState<MailSettingsInput | null>(null);
  const [credentialMode, setCredentialMode] = useState<"keep" | "encrypted" | "env">("encrypted");
  const [credential, setCredential] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const saveKey = useRef<string | null>(null);
  const testKey = useRef<string | null>(null);
  const applySettings = useCallback((value: MailSettings) => {
    setSettings(value);
    setForm({ provider: value.provider, enabled: value.enabled, smtp_host: value.smtp_host,
      smtp_port: value.smtp_port || 465, smtp_security: value.smtp_security || "implicit_tls",
      smtp_username: value.smtp_username, sender_email: value.sender_email, sender_name: value.sender_name,
      expected_revision: value.revision });
    setCredentialMode(value.has_credential ? "keep" : "encrypted");
    setCredential("");
    saveKey.current = null;
  }, []);
  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true); setError(null);
    try { applySettings(await getMailSettings()); }
    catch (err) { setError(err); }
    finally { setLoading(false); }
  }, [allowed, applySettings]);
  useEffect(() => {
    setSettings(null); setForm(null); setCredential(""); testKey.current = null;
    void load();
  }, [load, snapshot.sessionEpoch]);
  const dismiss = useCallback(() => { setError(null); setSuccess(null); }, []);
  const edit = (patch: Partial<MailSettingsInput>) => {
    setForm((previous) => previous ? { ...previous, ...patch } : previous);
    saveKey.current = null;
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); if (!form) return;
    setBusy(true); setError(null); setSuccess(null);
    const input: MailSettingsInput = { ...form };
    if (credentialMode === "encrypted" && credential) input.credential = { kind: "encrypted", value: credential };
    if (credentialMode === "env" && credential) input.credential = { kind: "env", locator: credential };
    saveKey.current ||= crypto.randomUUID();
    try { applySettings(await saveMailSettings(input, saveKey.current)); testKey.current = null; setSuccess(t("mail.saved")); }
    catch (err) { setError(err); }
    finally { setBusy(false); }
  };
  const test = async () => {
    if (!settings) return;
    setBusy(true); setError(null); setSuccess(null); testKey.current ||= crypto.randomUUID();
    try {
      const result = await testMailSettings(settings.revision, testKey.current);
      if (!result.accepted) throw new Error(t("mail.not_accepted"));
      testKey.current = null; setSuccess(t("mail.test_accepted"));
    } catch (err) {
      if (err instanceof ApiError && err.httpStatus === 503) testKey.current = null;
      setError(err);
    } finally { setBusy(false); }
  };

  return (
    <div className="inklore-glass-canvas flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminHeader
        title={t("mail.title")}
        subtitle={t("mail.subtitle")}
        badge={
          settings && (
            <StatusBadge
              status={settings.enabled ? "enabled" : "disabled"}
              label={settings.enabled ? t("admin.components.status_enabled") : t("admin.components.status_disabled")}
            />
          )
        }
        actions={
          allowed && (
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />}
              onClick={() => void load()}
              disabled={busy || loading}
            >
              {t("common.refresh")}
            </Button>
          )
        }
      />
      <AdminNotice error={error} success={success} onDismiss={dismiss} />
      {!allowed ? (
        <div className="p-6">
          <Card className="mx-auto max-w-2xl p-6 text-sm text-[var(--text-secondary)]" role="alert">
            {t("mail.super_admin_only")}
          </Card>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-5 sm:p-6">
          {loading && !form && (
            <p className="mx-auto max-w-4xl text-sm text-[var(--text-muted)]">{t("common.loading")}</p>
          )}
          {form && settings && (
            <div className="mx-auto max-w-4xl grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-6 items-start">
              <form onSubmit={save} className="space-y-6">
                <Card className="overflow-hidden rounded-2xl">
                  <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                      <Mail className="h-4 w-4 text-[var(--action-primary)]" />
                      <span>{t("mail.transport")}</span>
                    </h3>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                      {t("mail.revision", settings.revision)}
                    </span>
                  </div>
                  <div className="p-5 space-y-4">
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{t("mail.scope_hint")}</p>
                    <fieldset disabled={busy} className="space-y-4">
                      <label className="flex items-center gap-2.5 p-3 rounded-xl bg-[var(--input-bg,var(--bg-subtle))] border border-[var(--border-subtle)] text-sm font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.enabled}
                          onChange={(e) => edit({ enabled: e.target.checked })}
                          className="h-4 w-4 rounded accent-[var(--action-primary)] cursor-pointer"
                        />
                        <span>{t("mail.enabled")}</span>
                      </label>
                      <label className="block space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                        <span>{t("mail.provider")}</span>
                        <select
                          className={selectStyle}
                          value={form.provider}
                          onChange={(e) => {
                            edit({ provider: e.target.value as MailSettingsInput["provider"] });
                            setCredentialMode("encrypted");
                            setCredential("");
                          }}
                        >
                          <option value="disabled" disabled>{t("mail.unconfigured")}</option>
                          <option value="smtp">SMTP</option>
                          <option value="resend">{t("mail.resend_provider")}</option>
                        </select>
                      </label>
                      {form.provider === "smtp" && (
                        <div className="grid gap-3.5 sm:grid-cols-2">
                          <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                            <span>{t("mail.smtp_host")}</span>
                            <Input value={form.smtp_host} maxLength={253} required={form.enabled} onChange={(e) => edit({ smtp_host: e.target.value })} />
                          </label>
                          <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                            <span>{t("mail.security")}</span>
                            <select
                              className={selectStyle}
                              value={form.smtp_security}
                              onChange={(e) =>
                                edit({
                                  smtp_security: e.target.value as "implicit_tls" | "starttls",
                                  smtp_port: e.target.value === "implicit_tls" ? 465 : 587,
                                })
                              }
                            >
                              <option value="implicit_tls">{t("mail.implicit_tls")}</option>
                              <option value="starttls">{t("mail.starttls")}</option>
                            </select>
                          </label>
                          <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)] sm:col-span-2">
                            <span>{t("mail.smtp_username")}</span>
                            <Input value={form.smtp_username} autoComplete="off" maxLength={254} required={form.enabled} onChange={(e) => edit({ smtp_username: e.target.value })} />
                          </label>
                        </div>
                      )}
                      <div className="grid gap-3.5 sm:grid-cols-2">
                        <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                          <span>{t("mail.sender_email")}</span>
                          <Input type="email" value={form.sender_email} maxLength={254} required={form.enabled} onChange={(e) => edit({ sender_email: e.target.value })} />
                        </label>
                        <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                          <span>{t("mail.sender_name")}</span>
                          <Input value={form.sender_name} maxLength={120} onChange={(e) => edit({ sender_name: e.target.value })} />
                        </label>
                      </div>
                    </fieldset>
                  </div>
                </Card>

                <Card className="overflow-hidden rounded-2xl">
                  <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                      <KeyRound className="h-4 w-4 text-[var(--action-primary)]" />
                      <span>{t("mail.credential")}</span>
                    </h3>
                    <StatusBadge
                      status={settings.has_credential ? "enabled" : "disabled"}
                      label={settings.has_credential ? t("mail.credential_present") : t("mail.credential_absent")}
                    />
                  </div>
                  <div className="p-5 space-y-4">
                    <fieldset disabled={busy} className="space-y-4">
                      <label className="block space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                        <span>{t("mail.credential_action")}</span>
                        <select
                          className={selectStyle}
                          value={credentialMode}
                          onChange={(e) => {
                            setCredentialMode(e.target.value as typeof credentialMode);
                            setCredential("");
                            saveKey.current = null;
                          }}
                        >
                          {settings.has_credential && form.provider === settings.provider && (
                            <option value="keep">{t("mail.keep_credential")}</option>
                          )}
                          <option value="encrypted">{t("mail.encrypted_credential")}</option>
                          <option value="env">{t("mail.env_credential")}</option>
                        </select>
                      </label>
                      {credentialMode !== "keep" && (
                        <label className="block space-y-1.5 text-xs font-medium text-[var(--text-secondary)]">
                          <span>
                            {credentialMode === "env"
                              ? t("mail.env_locator")
                              : t(form.provider === "resend" ? "mail.resend_api_key" : "mail.new_secret")}
                          </span>
                          <Input
                            type={credentialMode === "env" ? "text" : "password"}
                            value={credential}
                            autoComplete="new-password"
                            required={form.enabled}
                            maxLength={credentialMode === "env" ? 96 : 8192}
                            onChange={(e) => {
                              setCredential(e.target.value);
                              saveKey.current = null;
                            }}
                          />
                        </label>
                      )}
                      <p className="text-xs text-[var(--text-muted)] leading-relaxed">{t("mail.secret_hint")}</p>
                    </fieldset>
                  </div>
                  <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                      {t("mail.revision", settings.revision)}
                    </span>
                    <Button type="submit" variant="primary" size="sm" disabled={busy || loading}>
                      {busy ? t("auth.submitting") : t("common.save")}
                    </Button>
                  </div>
                </Card>
              </form>

              <Card className="overflow-hidden rounded-2xl">
                <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)]">
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                    <Send className="h-4 w-4 text-[var(--action-primary)]" />
                    <span>{t("mail.test_title")}</span>
                  </h3>
                </div>
                <div className="p-5 space-y-4">
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{t("mail.test_hint")}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!settings.enabled || busy}
                    onClick={() => void test()}
                    icon={<Send className="h-3.5 w-3.5" />}
                  >
                    {t("mail.test_send")}
                  </Button>
                </div>
              </Card>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
