import { forwardRef, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { Check, Edit3, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Input, ModelBrandIcon, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type {
  ChannelProtocol,
  CreateKeyPayload,
  LlmChannel,
  LlmKey,
  LlmModel,
} from "../api/adminApi";
import { createLlmKey, deleteLlmKey, updateLlmKey } from "../api/adminApi";
import { useLlmProtocols } from "../hooks/useLlmProtocols";
import { normalizeProtocolId } from "../utils/protocolPresets";
import { parseExplicitModelType } from "../utils/modelCapabilities";

export interface ChannelKeysSectionHandle {
  hasPendingDraft: () => boolean;
  saveDraft: () => Promise<boolean>;
}

export const ChannelKeysSection = forwardRef<
  ChannelKeysSectionHandle,
  {
    channel: LlmChannel;
    keys: LlmKey[];
    models?: LlmModel[];
    liveBoundBindings?: Array<{ modelId?: string; canonicalName: string; protocol: ChannelProtocol }>;
    onDraftDirtyChange?: (dirty: boolean) => void;
    onSaved: () => Promise<void>;
  }
>(function ChannelKeysSection(
  {
    channel,
    keys,
    models = [],
    liveBoundBindings,
    onDraftDirtyChange,
    onSaved,
  },
  ref
) {
  const { t } = useTranslation();
  const toast = useToast();
  const {
    channelProtocols,
    getCompatibleChannelProtocols,
    formatProtocolLabel,
  } = useLlmProtocols();

  const channelActiveProtocols = useMemo<ChannelProtocol[]>(() => {
    const channelDefaultProto = normalizeProtocolId(channel.protocol) || "openai";
    const set = new Set<ChannelProtocol>();
    if (liveBoundBindings && liveBoundBindings.length > 0) {
      liveBoundBindings.forEach((b) => {
        if (b.protocol) set.add(b.protocol);
      });
    } else {
      (channel.models || []).forEach((bm) => {
        const bp = normalizeProtocolId(bm.protocol) || channelDefaultProto;
        if (bp) set.add(bp);
      });
    }
    if (set.size === 0) {
      set.add(channelDefaultProto);
    }
    return Array.from(set);
  }, [channel.protocol, channel.models, liveBoundBindings]);

  const [editing, setEditing] = useState<LlmKey | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [selectedProtocols, setSelectedProtocols] = useState<ChannelProtocol[]>(channelActiveProtocols);
  const [scopeMode, setScopeMode] = useState<"all" | "custom">("all");
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [weight, setWeight] = useState("50");
  const [rpm, setRpm] = useState("600");
  const [concurrency, setConcurrency] = useState("20");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LlmKey | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [draftBaseline, setDraftBaseline] = useState<string>("");

  const channelKeys = useMemo(
    () => keys.filter((key) => key.channel_id === channel.id),
    [keys, channel.id]
  );

  const modelMap = useMemo(() => {
    const map = new Map<string, LlmModel>();
    models.forEach((m) => map.set(m.id, m));
    return map;
  }, [models]);

  const getKeyProtocols = (key: LlmKey): ChannelProtocol[] => {
    const normalized = (key.protocols || [])
      .map((p) => normalizeProtocolId(p))
      .filter((p): p is ChannelProtocol => Boolean(p));
    return Array.from(new Set(normalized));
  };

  const orderedProtocolOptions = useMemo(() => {
    const activeSet = new Set(channelActiveProtocols);
    return [...channelProtocols].sort((a, b) => {
      const aActive = activeSet.has(a.id) ? 0 : 1;
      const bActive = activeSet.has(b.id) ? 0 : 1;
      return aActive - bActive;
    });
  }, [channelProtocols, channelActiveProtocols]);

  const channelProtocolModels = useMemo(() => {
    const channelDefaultProto = normalizeProtocolId(channel.protocol) || "openai";
    const protoSet = new Set(selectedProtocols);
    const boundIds = new Set<string>();
    if (liveBoundBindings && liveBoundBindings.length > 0) {
      const modelByName = new Map(models.map((m) => [m.upstream_name, m.id]));
      liveBoundBindings.forEach((b) => {
        if (protoSet.has(b.protocol)) {
          const mid = b.modelId || modelByName.get(b.canonicalName);
          if (mid) boundIds.add(mid);
        }
      });
    } else {
      (channel.models || []).forEach((bm) => {
        const bmProto = normalizeProtocolId(bm.protocol) || channelDefaultProto;
        if (protoSet.has(bmProto)) {
          boundIds.add(bm.model_id);
        }
      });
      if (boundIds.size === 0 && protoSet.has(channelDefaultProto)) {
        (channel.model_ids || []).forEach((id) => boundIds.add(id));
        if (channel.model_id) boundIds.add(channel.model_id);
      }
    }

    const boundList: LlmModel[] = [];
    const compatibleOthers: LlmModel[] = [];
    models.forEach((m) => {
      if (boundIds.has(m.id)) {
        boundList.push(m);
      } else {
        const mt = parseExplicitModelType(m.model_type);
        if (!mt || getCompatibleChannelProtocols(mt).some((p) => protoSet.has(p))) {
          compatibleOthers.push(m);
        }
      }
    });
    return { boundList, compatibleOthers, boundIds };
  }, [channel, models, selectedProtocols, liveBoundBindings, getCompatibleChannelProtocols]);

  const serializeDraft = (opts: {
    title: string;
    protocols: ChannelProtocol[];
    scopeMode: "all" | "custom";
    modelIds: string[];
    weight: string;
    rpm: string;
    concurrency: string;
    enabled: boolean;
  }) =>
    JSON.stringify({
      title: opts.title,
      protocols: [...opts.protocols].sort(),
      scopeMode: opts.scopeMode,
      modelIds: opts.scopeMode === "custom" ? [...opts.modelIds].sort() : [],
      weight: opts.weight,
      rpm: opts.rpm,
      concurrency: opts.concurrency,
      enabled: opts.enabled,
    });

  const currentDraftSignature = useMemo(
    () =>
      serializeDraft({
        title,
        protocols: selectedProtocols,
        scopeMode,
        modelIds: selectedModelIds,
        weight,
        rpm,
        concurrency,
        enabled,
      }),
    [title, selectedProtocols, scopeMode, selectedModelIds, weight, rpm, concurrency, enabled]
  );

  const isDraftDirty = useMemo(() => {
    if (!formOpen) return false;
    return Boolean(apiKey.trim()) || currentDraftSignature !== draftBaseline;
  }, [formOpen, apiKey, currentDraftSignature, draftBaseline]);

  useEffect(() => {
    onDraftDirtyChange?.(isDraftDirty);
  }, [isDraftDirty, onDraftDirtyChange]);

  useEffect(() => {
    setEditing(null);
    setFormOpen(false);
    setApiKey("");
    setError(null);
    setDeleteTarget(null);
    setDeleteError(null);
  }, [channel.id]);

  const beginCreate = () => {
    const nextTitle = `${channel.title}-key`;
    const nextProtocols = [...channelActiveProtocols];
    const nextWeight = String(channel.weight ?? 50);
    const nextRpm = String(channel.rpm ?? 600);
    const nextConcurrency = String(channel.concurrency ?? 20);
    setEditing(null);
    setTitle(nextTitle);
    setSelectedProtocols(nextProtocols);
    setScopeMode("all");
    setSelectedModelIds([]);
    setApiKey("");
    setShowKey(false);
    setWeight(nextWeight);
    setRpm(nextRpm);
    setConcurrency(nextConcurrency);
    setEnabled(true);
    setDraftBaseline(
      serializeDraft({
        title: nextTitle,
        protocols: nextProtocols,
        scopeMode: "all",
        modelIds: [],
        weight: nextWeight,
        rpm: nextRpm,
        concurrency: nextConcurrency,
        enabled: true,
      })
    );
    setError(null);
    setFormOpen(true);
  };

  const beginEdit = (key: LlmKey) => {
    const nextProtocols = getKeyProtocols(key);
    const hasScopedModels = Boolean(key.model_ids && key.model_ids.length > 0);
    const nextScope: "all" | "custom" = hasScopedModels ? "custom" : "all";
    const nextModelIds = key.model_ids ? [...key.model_ids] : [];
    const nextWeight = String(key.weight);
    const nextRpm = String(key.rpm);
    const nextConcurrency = String(key.concurrency);
    setEditing(key);
    setTitle(key.title);
    setSelectedProtocols(nextProtocols);
    setScopeMode(nextScope);
    setSelectedModelIds(nextModelIds);
    setApiKey("");
    setShowKey(false);
    setWeight(nextWeight);
    setRpm(nextRpm);
    setConcurrency(nextConcurrency);
    setEnabled(key.enabled);
    setDraftBaseline(
      serializeDraft({
        title: key.title,
        protocols: nextProtocols,
        scopeMode: nextScope,
        modelIds: nextModelIds,
        weight: nextWeight,
        rpm: nextRpm,
        concurrency: nextConcurrency,
        enabled: key.enabled,
      })
    );
    setError(null);
    setFormOpen(true);
  };

  const toggleProtocolSelection = (proto: ChannelProtocol) => {
    setSelectedProtocols((prev) => {
      const next = prev.includes(proto) ? prev.filter((item) => item !== proto) : [...prev, proto];
      if (!prev.includes(proto)) {
        return next;
      }
      const nextSet = new Set(next);
      setSelectedModelIds((prevIds) =>
        prevIds.filter((id) => {
          const m = modelMap.get(id);
          if (!m) return false;
          const mt = parseExplicitModelType(m.model_type);
          if (!mt) return next.length > 0;
          return getCompatibleChannelProtocols(mt).some((p) => nextSet.has(p));
        })
      );
      return next;
    });
  };

  const toggleModelSelection = (modelId: string) => {
    setSelectedModelIds((prev) =>
      prev.includes(modelId) ? prev.filter((id) => id !== modelId) : [...prev, modelId]
    );
  };

  const save = async (silent = false): Promise<boolean> => {
    if (busy) return false;
    const parsedWeight = Number(weight);
    const parsedRpm = Number(rpm);
    const parsedConcurrency = Number(concurrency);
    const trimmedApiKey = apiKey.trim();
    const isExistingKeep =
      Boolean(editing) && editing?.secret_ref.kind === "secret_store" && !trimmedApiKey;

    if (selectedProtocols.length === 0) {
      setError(t("admin.channel_keys.protocols_required"));
      return false;
    }
    if (scopeMode === "custom" && selectedModelIds.length === 0) {
      setError(t("admin.channel_keys.custom_models_required"));
      return false;
    }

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
      return false;
    }

    setBusy(true);
    setError(null);
    try {
      const payload: CreateKeyPayload = {
        channel_id: channel.id,
        protocols: selectedProtocols,
        model_ids: scopeMode === "custom" ? selectedModelIds : [],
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
      if (!silent) {
        toast.success(t("common.success"));
      }
      await onSaved();
      setFormOpen(false);
      setEditing(null);
      setApiKey("");
      return true;
    } catch (cause) {
      setError(safeErrorText(cause, t));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useImperativeHandle(
    ref,
    () => ({
      hasPendingDraft: () => isDraftDirty,
      saveDraft: async () => {
        if (!isDraftDirty) {
          return true;
        }
        return save(true);
      },
    }),
    [isDraftDirty, save]
  );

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

  const candidateModelChoices = [
    ...channelProtocolModels.boundList,
    ...channelProtocolModels.compatibleOthers,
  ];
  const channelActiveSet = useMemo(() => new Set(channelActiveProtocols), [channelActiveProtocols]);

  return (
    <div className="space-y-3">
      {!formOpen && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--text-muted)]">
            {channelKeys.length > 0
              ? t("admin.channels.keys_bound_short", String(channelKeys.length))
              : t("admin.channel_keys.empty")}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            icon={<Plus size={14} />}
            onClick={beginCreate}
            className="shrink-0 whitespace-nowrap"
          >
            {t("admin.channel_keys.add")}
          </Button>
        </div>
      )}

      {formOpen && (
        <div className="space-y-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-xs text-[var(--text-primary)]">
              {t(editing ? "admin.channel_keys.edit_title" : "admin.channel_keys.create_title")}
            </h3>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-md border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-2.5 text-xs text-[var(--status-danger)]"
            >
              {error}
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs sm:col-span-2">
              <span className="text-[var(--text-secondary)]">{t("admin.channel_keys.name")}</span>
              <Input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={busy}
              />
            </label>

            {/* 多选绑定协议（1把密钥可覆盖单/多协议） */}
            <div className="space-y-1.5 text-xs sm:col-span-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[var(--text-secondary)] font-medium">
                  {t("admin.channel_keys.protocols")}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedProtocols(channelActiveProtocols)}
                  className="text-[11px] font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
                >
                  {t("admin.channel_keys.protocols_select_channel")} ({channelActiveProtocols.length})
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-2">
                {orderedProtocolOptions.map((opt) => {
                  const checked = selectedProtocols.includes(opt.id);
                  const isActiveOnChannel = channelActiveSet.has(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      onClick={() => toggleProtocolSelection(opt.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-mono transition-colors cursor-pointer ${
                        checked
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                          : isActiveOnChannel
                          ? "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span
                        className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                          checked
                            ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)]"
                            : "border-[var(--border-control)] bg-[var(--bg-paper)]"
                        }`}
                      >
                        {checked && <Check size={10} strokeWidth={2.5} />}
                      </span>
                      <ModelBrandIcon
                        protocol={opt.id}
                        provider={"providerCode" in opt ? (opt.providerCode as string | undefined) : undefined}
                        size={13}
                      />
                      <span>{formatProtocolLabel(opt.id, t)}</span>
                      {isActiveOnChannel && (
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full bg-[var(--status-success)] shrink-0"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1 text-xs sm:col-span-2">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">
                  {t("admin.channels.secret_api_key_save_label")}
                </span>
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
                autoComplete="off"
                className="font-mono"
              />
            </div>

            {/* 按模型作用域绑定 */}
            <div className="space-y-1.5 text-xs sm:col-span-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[var(--text-secondary)] font-medium">
                  {t("admin.channel_keys.models_scope")}
                </span>
                <div className="inline-flex rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setScopeMode("all");
                      setSelectedModelIds([]);
                    }}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                      scopeMode === "all"
                        ? "bg-[var(--bg-paper)] text-[var(--action-primary)] font-semibold shadow-2xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {t("admin.channel_keys.models_scope_all")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setScopeMode("custom")}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                      scopeMode === "custom"
                        ? "bg-[var(--bg-paper)] text-[var(--action-primary)] font-semibold shadow-2xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {selectedModelIds.length > 0
                      ? t("admin.channel_keys.models_count_short", String(selectedModelIds.length))
                      : t("admin.channel_keys.models_scope_custom")}
                  </button>
                </div>
              </div>
              {scopeMode === "custom" && candidateModelChoices.length > 0 && (
                <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1.5 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-2">
                  {candidateModelChoices.map((m) => {
                    const checked = selectedModelIds.includes(m.id);
                    const isChannelBound = channelProtocolModels.boundIds.has(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={busy}
                        onClick={() => toggleModelSelection(m.id)}
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                          checked
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-medium"
                            : isChannelBound
                            ? "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <ModelBrandIcon
                          name={m.upstream_name}
                          provider={m.vendor}
                          size={12}
                        />
                        <span className="font-mono">{m.upstream_name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 sm:col-span-2">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--text-secondary)]">{t("admin.channel_keys.weight")}</span>
                <Input
                  type="number"
                  min="1"
                  max="1000"
                  value={weight}
                  onChange={(event) => setWeight(event.target.value)}
                  disabled={busy}
                  className="font-mono h-8"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--text-secondary)]">{t("admin.channel_keys.rpm")}</span>
                <Input
                  type="number"
                  min="1"
                  value={rpm}
                  onChange={(event) => setRpm(event.target.value)}
                  disabled={busy}
                  className="font-mono h-8"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--text-secondary)]">{t("admin.channel_keys.concurrency")}</span>
                <Input
                  type="number"
                  min="1"
                  value={concurrency}
                  onChange={(event) => setConcurrency(event.target.value)}
                  disabled={busy}
                  className="font-mono h-8"
                />
              </label>
            </div>

            <label className="flex items-center gap-2 text-xs sm:col-span-2 cursor-pointer select-none">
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

          <div className="flex justify-end gap-2 border-t border-[var(--border-decorative)] pt-2.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setFormOpen(false);
                setEditing(null);
                setError(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button type="button" size="sm" variant="primary" loading={busy} onClick={() => void save()}>
              {t("admin.channel_keys.save")}
            </Button>
          </div>
        </div>
      )}

      {channelKeys.length > 0 && (
        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] overflow-hidden">
          {channelKeys.map((key) => {
            const keyProtos = getKeyProtocols(key);
            const scopedIds = key.model_ids || [];
            const scopedNames = scopedIds
              .map((mid) => modelMap.get(mid)?.upstream_name || mid.slice(0, 8))
              .join(", ");

            return (
              <div
                key={key.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-[var(--bg-subtle)]/40 transition-colors"
              >
                <div className="min-w-0 flex-1 flex items-center gap-1.5 flex-wrap">
                  <span className="font-medium text-[var(--text-primary)] truncate">
                    {key.title}
                  </span>
                  {keyProtos.map((kp) => (
                    <span
                      key={kp}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--border-decorative)] bg-[var(--bg-subtle)] font-mono text-[10px] text-[var(--text-secondary)]"
                    >
                      <ModelBrandIcon protocol={kp} size={11} />
                      <span>{kp}</span>
                    </span>
                  ))}
                  {scopedIds.length > 0 && (
                    <span
                      title={scopedNames}
                      className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--action-primary)]/10 text-[var(--action-primary)] font-mono"
                    >
                      {scopedIds.length <= 2
                        ? scopedNames
                        : t("admin.channel_keys.models_count_short", String(scopedIds.length))}
                    </span>
                  )}
                  {!key.enabled && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                      {t("admin.components.status_disabled")}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    title={t("common.edit")}
                    aria-label={t("common.edit")}
                    onClick={() => beginEdit(key)}
                    className="h-7 w-7"
                  >
                    <Edit3 size={14} />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    title={t("common.delete")}
                    aria-label={t("common.delete")}
                    onClick={() => {
                      setDeleteError(null);
                      setDeleteTarget(key);
                    }}
                    className="h-7 w-7 hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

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
    </div>
  );
});
