import { useEffect, useMemo, useState } from "react";
import { Edit3, Eye, EyeOff, KeyRound, Lock, Plus, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Input, Modal, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { StatusBadge } from "../components/StatusBadge";
import type { CreateKeyPayload, LlmChannel, LlmKey } from "../api/adminApi";
import { createLlmKey, deleteLlmKey, updateLlmKey } from "../api/adminApi";

interface KeyFormSnapshot {
  title: string;
  apiKey: string;
  weight: string;
  rpm: string;
  concurrency: string;
  enabled: boolean;
}

export function ChannelKeysModal({
  open,
  channel,
  keys,
  onClose,
  onSaved,
}: {
  open: boolean;
  channel: LlmChannel | null;
  keys: LlmKey[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [editing, setEditing] = useState<LlmKey | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [weight, setWeight] = useState("50");
  const [rpm, setRpm] = useState("600");
  const [concurrency, setConcurrency] = useState("20");
  const [enabled, setEnabled] = useState(true);
  const [initialForm, setInitialForm] = useState<KeyFormSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LlmKey | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const channelKeys = useMemo(
    () => keys.filter((key) => key.channel_id === channel?.id),
    [keys, channel?.id]
  );

  useEffect(() => {
    if (!open) return;
    setEditing(null);
    setFormOpen(false);
    setInitialForm(null);
    setError(null);
    setDeleteTarget(null);
    setDeleteError(null);
  }, [open, channel?.id]);

  const beginCreate = () => {
    const nextInit: KeyFormSnapshot = {
      title: channel ? `${channel.title}-key` : "",
      apiKey: "",
      weight: String(channel?.weight ?? 50),
      rpm: String(channel?.rpm ?? 600),
      concurrency: String(channel?.concurrency ?? 20),
      enabled: true,
    };
    setEditing(null);
    setTitle(nextInit.title);
    setApiKey("");
    setShowKey(false);
    setWeight(nextInit.weight);
    setRpm(nextInit.rpm);
    setConcurrency(nextInit.concurrency);
    setEnabled(nextInit.enabled);
    setInitialForm(nextInit);
    setError(null);
    setFormOpen(true);
  };

  const beginEdit = (key: LlmKey) => {
    const nextInit: KeyFormSnapshot = {
      title: key.title,
      apiKey: "",
      weight: String(key.weight),
      rpm: String(key.rpm),
      concurrency: String(key.concurrency),
      enabled: key.enabled,
    };
    setEditing(key);
    setTitle(nextInit.title);
    setApiKey("");
    setShowKey(false);
    setWeight(nextInit.weight);
    setRpm(nextInit.rpm);
    setConcurrency(nextInit.concurrency);
    setEnabled(nextInit.enabled);
    setInitialForm(nextInit);
    setError(null);
    setFormOpen(true);
  };

  const isDirty = useMemo(() => {
    if (!open || !formOpen || !initialForm) return false;
    return (
      title !== initialForm.title ||
      apiKey !== initialForm.apiKey ||
      weight !== initialForm.weight ||
      rpm !== initialForm.rpm ||
      concurrency !== initialForm.concurrency ||
      enabled !== initialForm.enabled
    );
  }, [open, formOpen, initialForm, title, apiKey, weight, rpm, concurrency, enabled]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!channel || busy) return;
    const parsedWeight = Number(weight);
    const parsedRpm = Number(rpm);
    const parsedConcurrency = Number(concurrency);
    const trimmedApiKey = apiKey.trim();
    const isExistingKeep = Boolean(editing) && editing?.secret_ref.kind === "secret_store" && !trimmedApiKey;

    if (
      !title.trim() ||
      title.trim().length > 120 ||
      !Number.isInteger(parsedWeight) ||
      parsedWeight < 1 ||
      parsedWeight > 1000 ||
      !Number.isInteger(parsedRpm) ||
      parsedRpm < 1 ||
      parsedRpm > 100000 ||
      !Number.isInteger(parsedConcurrency) ||
      parsedConcurrency < 1 ||
      parsedConcurrency > 1000 ||
      (!trimmedApiKey && !isExistingKeep)
    ) {
      setError(t("admin.channel_keys.validation"));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const payload: CreateKeyPayload = {
        channel_id: channel.id,
        title: title.trim(),
        weight: parsedWeight,
        rpm: parsedRpm,
        concurrency: parsedConcurrency,
        enabled,
      };
      if (trimmedApiKey) {
        payload.api_key = trimmedApiKey;
      } else if (editing) {
        payload.secret_ref = {
          kind: "secret_store",
          locator: "secret://db/encrypted",
          version: editing.secret_ref.version || "v1",
        };
      }

      if (editing) {
        await updateLlmKey(editing.id, { ...payload, expected_revision: editing.revision });
      } else {
        await createLlmKey(payload);
      }
      toast.success(t("common.success"));
      await onSaved();
      setFormOpen(false);
      setEditing(null);
      setInitialForm(null);
    } catch (cause) {
      setError(safeErrorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    if (!deleteTarget || busy) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await deleteLlmKey(deleteTarget.id, deleteTarget.revision);
      setDeleteTarget(null);
      toast.success(t("common.success"));
      await onSaved();
    } catch (cause) {
      setDeleteError(safeErrorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const formatKeySummary = (key: LlmKey) =>
    key.fingerprint ? `sha256:${key.fingerprint.slice(0, 12)}` : "encrypted";

  return (
    <>
      <Modal
        open={open && !!channel}
        onClose={() => !busy && onClose()}
        maxWidth="2xl"
        dirty={isDirty}
        title={
          <span className="inline-flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--action-primary)]" />
            <span>
              {t("admin.channel_keys.title")} · {channel?.title}
            </span>
          </span>
        }
      >
        <div className="space-y-4">
          {!formOpen && (
            <div className="flex justify-end">
              <Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={beginCreate}>
                {t("admin.channel_keys.add")}
              </Button>
            </div>
          )}

          {formOpen && (
            <form
              onSubmit={save}
              className="space-y-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-sm">
                  {t(editing ? "admin.channel_keys.edit_title" : "admin.channel_keys.create_title")}
                </h3>
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--action-primary)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--action-primary)]">
                  <Lock size={11} />
                  AES-256-GCM DB
                </span>
              </div>

              {error && (
                <p
                  role="alert"
                  className="rounded-md border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-3 text-sm text-[var(--status-danger)]"
                >
                  {error}
                </p>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span>{t("admin.channel_keys.name")}</span>
                  <Input
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    disabled={busy}
                  />
                </label>

                <div className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span>{t("admin.channels.secret_api_key_save_label")}</span>
                    <button
                      type="button"
                      onClick={() => setShowKey((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showKey ? <EyeOff size={12} /> : <Eye size={12} />}
                      {t(showKey ? "admin.channels.hide_key" : "admin.channels.show_key")}
                    </button>
                  </div>
                  <Input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    placeholder={
                      editing?.secret_ref.kind === "secret_store"
                        ? t("admin.channels.secret_api_key_edit_ph")
                        : t("admin.channels.secret_api_key_save_ph")
                    }
                    onChange={(event) => setApiKey(event.target.value)}
                    disabled={busy}
                    className="font-mono"
                  />
                </div>

                <label className="space-y-1 text-xs">
                  <span>{t("admin.channel_keys.weight")}</span>
                  <Input
                    type="number"
                    min="1"
                    max="1000"
                    value={weight}
                    onChange={(event) => setWeight(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span>{t("admin.channel_keys.rpm")}</span>
                  <Input
                    type="number"
                    min="1"
                    value={rpm}
                    onChange={(event) => setRpm(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span>{t("admin.channel_keys.concurrency")}</span>
                  <Input
                    type="number"
                    min="1"
                    value={concurrency}
                    onChange={(event) => setConcurrency(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="flex items-center gap-2 pt-2 sm:pt-5 text-xs">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) => setEnabled(event.target.checked)}
                    disabled={busy}
                    className="rounded accent-[var(--action-primary)] cursor-pointer"
                  />
                  <span>{t("admin.channel_keys.enabled")}</span>
                </label>
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                {t("admin.channels.secret_api_key_save_hint")}
              </p>
              <div className="flex justify-end gap-2 border-t border-[var(--border-decorative)] pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setFormOpen(false);
                    setEditing(null);
                    setInitialForm(null);
                  }}
                >
                  {t("common.cancel")}
                </Button>
                <Button type="submit" size="sm" variant="primary" loading={busy}>
                  {t("admin.channel_keys.save")}
                </Button>
              </div>
            </form>
          )}

          {!formOpen && channelKeys.length === 0 && (
            <p className="py-8 text-center text-sm text-[var(--text-muted)]">
              {t("admin.channel_keys.empty")}
            </p>
          )}

          {channelKeys.length > 0 && (
            <>
              {/* Mobile Summary Cards (<640px) */}
              <div className="sm:hidden space-y-3">
                {channelKeys.map((key) => (
                  <div
                    key={key.id}
                    className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 space-y-2.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {key.title}
                      </span>
                      <StatusBadge
                        status={
                          key.enabled
                            ? key.health === "healthy"
                              ? "healthy"
                              : key.health === "degraded" || key.health === "unknown"
                              ? "cooling"
                              : "open"
                            : "disabled"
                        }
                        label={t(`admin.channel_keys.health_${key.health}`)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-muted)]">
                      <span className="truncate">{formatKeySummary(key)}</span>
                      <span className="text-[10px] font-sans uppercase text-[var(--action-primary)]">
                        AES-256-GCM
                      </span>
                    </div>
                    <div className="flex items-center justify-end gap-1 pt-1 border-t border-[var(--border-subtle)]">
                      <Button
                        size="icon"
                        variant="ghost"
                        title={t("common.edit")}
                        aria-label={t("common.edit")}
                        onClick={() => beginEdit(key)}
                      >
                        <Edit3 size={15} />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title={t("common.delete")}
                        aria-label={t("common.delete")}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(key);
                        }}
                        className="hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
                      >
                        <Trash2 size={15} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (>=640px) */}
              <div className="hidden sm:block overflow-x-auto rounded-xl border border-[var(--border-decorative)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="p-3">{t("admin.channel_keys.name")}</th>
                      <th className="p-3">AES-256-GCM</th>
                      <th className="p-3">{t("admin.channel_keys.health")}</th>
                      <th className="p-3 text-right">{t("admin.channel_keys.actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-decorative)]">
                    {channelKeys.map((key) => (
                      <tr key={key.id} className="hover:bg-[var(--bg-subtle)]/40 transition-colors">
                        <td className="p-3 font-medium text-[var(--text-primary)]">{key.title}</td>
                        <td className="p-3 font-mono text-[var(--text-muted)]">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded border border-[var(--border-decorative)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-sans uppercase text-[var(--action-primary)]">
                              AES
                            </span>
                            <span className="truncate">{formatKeySummary(key)}</span>
                          </div>
                        </td>
                        <td className="p-3">
                          <StatusBadge
                            status={
                              key.enabled
                                ? key.health === "healthy"
                                  ? "healthy"
                                  : key.health === "degraded" || key.health === "unknown"
                                  ? "cooling"
                                  : "open"
                                : "disabled"
                            }
                            label={t(`admin.channel_keys.health_${key.health}`)}
                          />
                        </td>
                        <td className="p-3">
                          <div className="flex justify-end gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              title={t("common.edit")}
                              aria-label={t("common.edit")}
                              onClick={() => beginEdit(key)}
                            >
                              <Edit3 size={15} />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              title={t("common.delete")}
                              aria-label={t("common.delete")}
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(key);
                              }}
                              className="hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
                            >
                              <Trash2 size={15} />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title={t("admin.channel_keys.delete_title")}
        description={
          <div className="space-y-2">
            <p>{t("admin.channel_keys.confirm_delete", deleteTarget?.title || "")}</p>
            {deleteError && (
              <p role="alert" className="text-[var(--status-danger)]">
                {deleteError}
              </p>
            )}
          </div>
        }
        confirmText={t("common.delete")}
        cancelText={t("common.cancel")}
        variant="danger"
        loading={busy}
        onClose={() => !busy && setDeleteTarget(null)}
        onConfirm={removeKey}
      />
    </>
  );
}
