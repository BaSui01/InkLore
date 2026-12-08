import { useEffect, useMemo, useState } from "react";
import { Coins, KeyRound, Link2, Plus, Save, Unlink } from "lucide-react";
import { Button, Input, ModelBrandIcon, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { StatusBadge } from "../components/StatusBadge";
import type {
  ChannelModelBindingInput,
  ChannelProtocol,
  LlmChannel,
  LlmKey,
  LlmModel,
  LlmPricing,
} from "../api/adminApi";
import { createLlmPricing, updateLlmChannel } from "../api/adminApi";
import { useLlmProtocols } from "../hooks/useLlmProtocols";
import { normalizeProtocolId } from "../utils/protocolPresets";
import { parseExplicitModelType } from "../utils/modelCapabilities";

interface ModelChannelMappingsPanelProps {
  model: LlmModel;
  channels: LlmChannel[];
  keys: LlmKey[];
  pricings?: LlmPricing[];
  onUpdated: () => Promise<void>;
}

interface RouteDraft {
  upstream_model: string;
  priority: string;
  weight: string;
  enabled: boolean;
}

interface BoundRouteItem {
  key: string;
  channel: LlmChannel;
  protocol: ChannelProtocol;
  initial: RouteDraft;
}

const routeKey = (channelId: string, protocol: ChannelProtocol) =>
  `${channelId}::${protocol}`;

function buildChannelModelsList(ch: LlmChannel): ChannelModelBindingInput[] {
  const chProto = normalizeProtocolId(ch.protocol) || "openai";
  if (ch.models && ch.models.length > 0) {
    return ch.models.map((bm) => ({
      model_id: bm.model_id,
      protocol: normalizeProtocolId(bm.protocol) || chProto,
      upstream_model: bm.upstream_model || ch.upstream_model || "",
      priority: bm.priority,
      weight: bm.weight,
      enabled: bm.enabled,
    }));
  }
  if (ch.model_ids && ch.model_ids.length > 0) {
    return ch.model_ids.map((mid) => ({
      model_id: mid,
      protocol: chProto,
      upstream_model: ch.upstream_model || "",
      priority: ch.priority,
      weight: ch.weight,
      enabled: ch.enabled,
    }));
  }
  if (ch.model_id) {
    return [
      {
        model_id: ch.model_id,
        protocol: chProto,
        upstream_model: ch.upstream_model || "",
        priority: ch.priority,
        weight: ch.weight,
        enabled: ch.enabled,
      },
    ];
  }
  return [];
}

function clampPriority(raw: string, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return Math.max(0, Math.min(100, fallback));
  return Math.max(0, Math.min(100, Math.round(n)));
}

function clampWeight(raw: string, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return Math.max(1, Math.min(1000, fallback));
  return Math.max(1, Math.min(1000, Math.round(n)));
}

function countMatchingKeys(
  keys: LlmKey[],
  channel: LlmChannel,
  routeProtocol: ChannelProtocol,
  modelId: string
): number {
  const chDefaultProto = normalizeProtocolId(channel.protocol) || "openai";
  const protoKeys = keys.filter((k) => {
    if (k.channel_id !== channel.id || !k.enabled || k.health === "invalid") {
      return false;
    }
    const kp = normalizeProtocolId(k.protocol) || chDefaultProto;
    return kp === routeProtocol;
  });
  const modelDedicated = protoKeys.filter((k) =>
    (k.model_ids || []).includes(modelId)
  );
  if (modelDedicated.length > 0) {
    return modelDedicated.length;
  }
  return protoKeys.filter((k) => (k.model_ids?.length || 0) === 0).length;
}

function resolveChannelRoutePricing(
  pricings: LlmPricing[],
  modelId: string,
  channelId: string,
  routeProtocol: ChannelProtocol
): LlmPricing | null {
  const candidates = pricings.filter(
    (p) => p.model_id === modelId && p.channel_id === channelId
  );
  if (candidates.length === 0) return null;

  const exactProto = candidates
    .filter((p) => normalizeProtocolId(p.protocol) === routeProtocol)
    .sort((a, b) => b.version - a.version);
  if (exactProto.length > 0) return exactProto[0];

  const channelWide = candidates
    .filter((p) => !p.protocol)
    .sort((a, b) => b.version - a.version);
  return channelWide[0] || null;
}

export function ModelChannelMappingsPanel({
  model,
  channels,
  keys,
  pricings = [],
  onUpdated,
}: ModelChannelMappingsPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { channelProtocols, getCompatibleChannelProtocols } = useLlmProtocols();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const compatibleProtocols = useMemo(() => {
    const mt = parseExplicitModelType(model.model_type);
    return mt
      ? getCompatibleChannelProtocols(mt)
      : channelProtocols.map((p) => p.id);
  }, [model.model_type, getCompatibleChannelProtocols, channelProtocols]);

  const [selectedBindChannelId, setSelectedBindChannelId] = useState("");
  const [bindProtocol, setBindProtocol] = useState<ChannelProtocol>(
    compatibleProtocols[0] || "openai"
  );
  const [bindUpstreamAlias, setBindUpstreamAlias] = useState("");
  const [bindPriority, setBindPriority] = useState("0");
  const [bindWeight, setBindWeight] = useState("100");
  const [drafts, setDrafts] = useState<Record<string, RouteDraft>>({});

  // 行内渠道专属定价编辑状态
  const [editingPriceKey, setEditingPriceKey] = useState<string | null>(null);
  const [priceCurrency, setPriceCurrency] = useState<"USD" | "CNY">("USD");
  const [priceExpr, setPriceExpr] = useState("");
  const [savingPriceKey, setSavingPriceKey] = useState<string | null>(null);

  const { boundRoutes, boundRouteKeySet } = useMemo(() => {
    const routes: BoundRouteItem[] = [];
    const seenKeys = new Set<string>();

    channels.forEach((ch) => {
      const chProto = normalizeProtocolId(ch.protocol) || "openai";
      if (ch.models && ch.models.length > 0) {
        ch.models.forEach((bm) => {
          if (bm.model_id !== model.id) return;
          const rp = normalizeProtocolId(bm.protocol) || chProto;
          const rk = routeKey(ch.id, rp);
          if (seenKeys.has(rk)) return;
          seenKeys.add(rk);
          routes.push({
            key: rk,
            channel: ch,
            protocol: rp,
            initial: {
              upstream_model: bm.upstream_model || "",
              priority: String(bm.priority ?? ch.priority ?? 0),
              weight: String(bm.weight ?? ch.weight ?? 100),
              enabled: bm.enabled,
            },
          });
        });
      } else if (ch.model_ids?.includes(model.id) || ch.model_id === model.id) {
        const rk = routeKey(ch.id, chProto);
        if (!seenKeys.has(rk)) {
          seenKeys.add(rk);
          routes.push({
            key: rk,
            channel: ch,
            protocol: chProto,
            initial: {
              upstream_model: ch.upstream_model || "",
              priority: String(ch.priority ?? 0),
              weight: String(ch.weight ?? 100),
              enabled: ch.enabled,
            },
          });
        }
      }
    });

    routes.sort((a, b) => {
      const pa = Number(a.initial.priority) || 0;
      const pb = Number(b.initial.priority) || 0;
      if (pa !== pb) return pa - pb;
      return (Number(b.initial.weight) || 0) - (Number(a.initial.weight) || 0);
    });

    return { boundRoutes: routes, boundRouteKeySet: seenKeys };
  }, [channels, model.id]);

  // 只要渠道还有至少一个兼容协议未关联此模型，就可以继续追加绑定
  const bindableChannels = useMemo(() => {
    return channels.filter((ch) =>
      compatibleProtocols.some((p) => !boundRouteKeySet.has(routeKey(ch.id, p)))
    );
  }, [channels, compatibleProtocols, boundRouteKeySet]);

  const availableProtocolsForSelectedChannel = useMemo(() => {
    if (!selectedBindChannelId) return compatibleProtocols;
    return compatibleProtocols.filter(
      (p) => !boundRouteKeySet.has(routeKey(selectedBindChannelId, p))
    );
  }, [selectedBindChannelId, compatibleProtocols, boundRouteKeySet]);

  useEffect(() => {
    const nextDrafts: Record<string, RouteDraft> = {};
    boundRoutes.forEach(({ key, initial }) => {
      nextDrafts[key] = {
        ...initial,
        upstream_model: initial.upstream_model || model.upstream_name,
      };
    });
    setDrafts(nextDrafts);
  }, [boundRoutes, model.upstream_name]);

  useEffect(() => {
    if (bindableChannels.length === 0) {
      setSelectedBindChannelId("");
      return;
    }
    if (!bindableChannels.some((c) => c.id === selectedBindChannelId)) {
      const first = bindableChannels[0];
      setSelectedBindChannelId(first.id);
      setBindPriority(String(Math.max(0, Math.min(100, first.priority ?? 0))));
      setBindWeight(String(Math.max(1, Math.min(1000, first.weight ?? 100))));
    }
  }, [bindableChannels, selectedBindChannelId]);

  useEffect(() => {
    if (availableProtocolsForSelectedChannel.length === 0) return;
    if (!availableProtocolsForSelectedChannel.includes(bindProtocol)) {
      const ch = bindableChannels.find((c) => c.id === selectedBindChannelId);
      const chProto = normalizeProtocolId(ch?.protocol);
      if (chProto && availableProtocolsForSelectedChannel.includes(chProto)) {
        setBindProtocol(chProto);
      } else {
        setBindProtocol(availableProtocolsForSelectedChannel[0]);
      }
    }
  }, [availableProtocolsForSelectedChannel, bindProtocol, bindableChannels, selectedBindChannelId]);

  const submitChannelModels = async (
    actionKey: string,
    ch: LlmChannel,
    nextModels: ChannelModelBindingInput[]
  ) => {
    setBusyKey(actionKey);
    setError(null);
    try {
      await updateLlmChannel(ch.id, {
        expected_revision: ch.revision,
        provider_id: ch.provider_id,
        protocol: ch.protocol,
        title: ch.title,
        base_url: ch.base_url,
        priority: ch.priority,
        weight: ch.weight,
        rpm: ch.rpm,
        concurrency: ch.concurrency,
        enabled: ch.enabled,
        models: nextModels,
      });
      toast.success(t("admin.models.channels_binding_saved"));
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await onUpdated();
    } catch (cause) {
      setError(safeErrorText(cause, t));
    } finally {
      setBusyKey(null);
    }
  };

  const handleBindChannel = async () => {
    if (!selectedBindChannelId || busyKey) return;
    const target = bindableChannels.find((c) => c.id === selectedBindChannelId);
    if (!target) return;

    const existing = buildChannelModelsList(target);
    const nextModels: ChannelModelBindingInput[] = [
      ...existing,
      {
        model_id: model.id,
        protocol: bindProtocol,
        upstream_model: bindUpstreamAlias.trim() || model.upstream_name,
        priority: clampPriority(bindPriority, target.priority ?? 0),
        weight: clampWeight(bindWeight, target.weight ?? 100),
        enabled: true,
      },
    ];
    await submitChannelModels(routeKey(target.id, bindProtocol), target, nextModels);
    setBindUpstreamAlias("");
  };

  const handleSaveBinding = async (route: BoundRouteItem) => {
    if (busyKey) return;
    const draft = drafts[route.key];
    if (!draft) return;

    const chProto = normalizeProtocolId(route.channel.protocol) || "openai";
    const existing = buildChannelModelsList(route.channel);
    const nextModels = existing.map((item) => {
      const itemProto = normalizeProtocolId(item.protocol) || chProto;
      if (item.model_id === model.id && itemProto === route.protocol) {
        return {
          ...item,
          protocol: route.protocol,
          upstream_model: draft.upstream_model.trim() || model.upstream_name,
          priority: clampPriority(draft.priority, route.channel.priority ?? 0),
          weight: clampWeight(draft.weight, route.channel.weight ?? 100),
          enabled: draft.enabled,
        };
      }
      return item;
    });
    await submitChannelModels(route.key, route.channel, nextModels);
  };

  const handleUnbindChannel = async (route: BoundRouteItem) => {
    if (busyKey) return;
    const chProto = normalizeProtocolId(route.channel.protocol) || "openai";
    const existing = buildChannelModelsList(route.channel);
    const nextModels = existing.filter((item) => {
      const itemProto = normalizeProtocolId(item.protocol) || chProto;
      return !(item.model_id === model.id && itemProto === route.protocol);
    });
    await submitChannelModels(route.key, route.channel, nextModels);
  };

  const openRoutePricingEditor = (
    route: BoundRouteItem,
    currentOverride: LlmPricing | null
  ) => {
    if (editingPriceKey === route.key) {
      setEditingPriceKey(null);
      return;
    }
    const base = currentOverride || model.latest_pricing || null;
    setPriceCurrency(base?.currency === "CNY" ? "CNY" : "USD");
    setPriceExpr(base?.expr_source || 'v1:tier("default", p*1 + c*2)');
    setEditingPriceKey(route.key);
    setError(null);
  };

  const handleSaveRoutePricing = async (route: BoundRouteItem) => {
    if (savingPriceKey) return;
    const expr = priceExpr.trim();
    if (!expr.startsWith("v1:")) {
      setError(t("admin.models.err_pricing_expr_v1"));
      return;
    }
    setSavingPriceKey(route.key);
    setError(null);
    try {
      await createLlmPricing({
        model_id: model.id,
        channel_id: route.channel.id,
        protocol: route.protocol,
        currency: priceCurrency,
        expr_source: expr,
        effective_at: new Date().toISOString(),
      });
      toast.success(t("admin.models.channels_pricing_saved"));
      setEditingPriceKey(null);
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      await onUpdated();
    } catch (cause) {
      setError(safeErrorText(cause, t));
    } finally {
      setSavingPriceKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium"
        >
          {error}
        </div>
      )}

      {/* 快捷关联渠道栏 */}
      <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
        <div className="flex items-center gap-1.5 font-semibold text-xs text-[var(--text-primary)]">
          <Link2 className="w-3.5 h-3.5 text-[var(--action-primary)]" />
          <span>{t("admin.models.channels_bind_btn")}</span>
        </div>

        {bindableChannels.length === 0 ? (
          <p className="text-[11px] text-[var(--text-muted)]">
            {t("admin.models.channels_all_bound")}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-4 space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.col_title")}</span>
              <select
                value={selectedBindChannelId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedBindChannelId(nextId);
                  const ch = bindableChannels.find((c) => c.id === nextId);
                  if (ch) {
                    setBindPriority(String(Math.max(0, Math.min(100, ch.priority ?? 0))));
                    setBindWeight(String(Math.max(1, Math.min(1000, ch.weight ?? 100))));
                  }
                }}
                disabled={busyKey !== null}
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs text-[var(--text-primary)]"
              >
                <option value="">{t("admin.models.channels_bind_select_ph")}</option>
                {bindableChannels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.title} · {ch.base_url}
                  </option>
                ))}
              </select>
            </label>

            <label className="sm:col-span-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.binding_protocol")}</span>
              <select
                value={bindProtocol}
                onChange={(e) => {
                  const next = normalizeProtocolId(e.target.value);
                  if (next) setBindProtocol(next);
                }}
                disabled={busyKey !== null}
                className="w-full h-8 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] font-mono text-xs text-[var(--text-primary)]"
              >
                {availableProtocolsForSelectedChannel.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>

            <label className="sm:col-span-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.upstream_alias_label")}</span>
              <Input
                value={bindUpstreamAlias}
                onChange={(e) => setBindUpstreamAlias(e.target.value)}
                placeholder={model.upstream_name}
                disabled={busyKey !== null}
                className="h-8 font-mono text-xs"
              />
            </label>

            <label className="sm:col-span-1 space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.modal_priority")}</span>
              <Input
                type="number"
                min={0}
                max={100}
                value={bindPriority}
                onChange={(e) => setBindPriority(e.target.value)}
                disabled={busyKey !== null}
                className="h-8 font-mono text-xs"
              />
            </label>

            <label className="sm:col-span-1 space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.col_weight")}</span>
              <Input
                type="number"
                min={1}
                max={1000}
                value={bindWeight}
                onChange={(e) => setBindWeight(e.target.value)}
                disabled={busyKey !== null}
                className="h-8 font-mono text-xs"
              />
            </label>

            <div className="sm:col-span-2">
              <Button
                type="button"
                size="sm"
                variant="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                loading={busyKey === routeKey(selectedBindChannelId, bindProtocol)}
                disabled={!selectedBindChannelId || busyKey !== null}
                onClick={handleBindChannel}
                className="w-full h-8"
              >
                {t("admin.models.channels_bind_btn")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 已绑定渠道列表 */}
      {boundRoutes.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-canvas)]/50 p-6 text-center text-xs text-[var(--text-muted)]">
          {t("admin.models.channels_empty_routes")}
        </div>
      ) : (
        <div className="space-y-2.5">
          {boundRoutes.map((route) => {
            const { channel: ch, protocol: routeProtocol } = route;
            const draft = drafts[route.key] || {
              upstream_model: model.upstream_name,
              priority: String(ch.priority ?? 0),
              weight: String(ch.weight ?? 100),
              enabled: ch.enabled,
            };
            const isBusy = busyKey === route.key;
            const matchedKeysCount = countMatchingKeys(keys, ch, routeProtocol, model.id);
            const routePricing = resolveChannelRoutePricing(
              pricings,
              model.id,
              ch.id,
              routeProtocol
            );
            const isEditingPrice = editingPriceKey === route.key;

            return (
              <div
                key={route.key}
                className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ModelBrandIcon
                      name={ch.title}
                      protocol={routeProtocol}
                      size={16}
                    />
                    <span className="font-semibold text-xs text-[var(--text-primary)] truncate">
                      {ch.title}
                    </span>
                    <span className="px-1.5 py-0.2 rounded text-[10px] font-mono bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                      {routeProtocol}
                    </span>
                    <StatusBadge status={ch.enabled ? "enabled" : "disabled"} />
                  </div>

                  <div className="flex items-center gap-2 text-[11px] font-mono">
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded ${
                        matchedKeysCount > 0
                          ? "bg-[var(--status-success)]/10 text-[var(--status-success)]"
                          : "bg-[var(--status-warning)]/12 text-[var(--status-warning)]"
                      }`}
                    >
                      <KeyRound className="w-3 h-3" />
                      {matchedKeysCount > 0
                        ? t("admin.models.channels_matched_keys", String(matchedKeysCount))
                        : t("admin.models.channels_no_matched_keys")}
                    </span>
                    <span className="max-w-[180px] truncate text-[var(--text-muted)]" title={ch.base_url}>
                      {ch.base_url}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                  <label className="sm:col-span-4 space-y-1 text-[11px] text-[var(--text-secondary)]">
                    <span>{t("admin.channels.upstream_alias_label")}</span>
                    <Input
                      value={draft.upstream_model}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [route.key]: { ...draft, upstream_model: e.target.value },
                        }))
                      }
                      placeholder={model.upstream_name}
                      disabled={busyKey !== null}
                      className="h-8 font-mono text-xs"
                    />
                  </label>

                  <label className="sm:col-span-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
                    <span>{t("admin.channels.modal_priority")}</span>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={draft.priority}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [route.key]: { ...draft, priority: e.target.value },
                        }))
                      }
                      disabled={busyKey !== null}
                      className="h-8 font-mono text-xs"
                    />
                  </label>

                  <label className="sm:col-span-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
                    <span>{t("admin.channels.col_weight")}</span>
                    <Input
                      type="number"
                      min={1}
                      max={1000}
                      value={draft.weight}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [route.key]: { ...draft, weight: e.target.value },
                        }))
                      }
                      disabled={busyKey !== null}
                      className="h-8 font-mono text-xs"
                    />
                  </label>

                  <label className="sm:col-span-2 flex items-center gap-1.5 h-8 text-xs cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [route.key]: { ...draft, enabled: e.target.checked },
                        }))
                      }
                      disabled={busyKey !== null}
                      className="rounded accent-[var(--action-primary)] h-3.5 w-3.5"
                    />
                    <span className="truncate">{t("admin.models.channels_route_enabled")}</span>
                  </label>

                  <div className="sm:col-span-2 flex items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      icon={<Save className="w-3.5 h-3.5" />}
                      loading={isBusy}
                      disabled={busyKey !== null}
                      onClick={() => handleSaveBinding(route)}
                      title={t("admin.models.channels_save_binding_btn")}
                      className="h-8 px-2.5"
                    >
                      {t("admin.models.channels_save_binding_btn")}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      icon={<Unlink className="w-3.5 h-3.5 text-[var(--status-danger)]" />}
                      disabled={busyKey !== null}
                      onClick={() => handleUnbindChannel(route)}
                      title={t("admin.models.channels_unbind_btn")}
                      aria-label={t("admin.models.channels_unbind_btn")}
                      className="h-8 w-8 hover:bg-[var(--status-danger)]/10 text-[var(--status-danger)] shrink-0"
                    />
                  </div>
                </div>

                {/* 命中渠道独立定价行（命中哪条渠道按哪条算） */}
                <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <Coins className="w-3.5 h-3.5 text-[var(--status-warning)] shrink-0" />
                      {routePricing ? (
                        <span className="font-mono text-[var(--text-primary)] truncate" title={routePricing.expr_source}>
                          <span className="text-[var(--action-primary)] font-sans font-medium mr-1.5">
                            {t(
                              "admin.models.channels_pricing_override",
                              routePricing.currency,
                              String(routePricing.version)
                            )}
                          </span>
                          {routePricing.expr_source}
                        </span>
                      ) : (
                        <span className="text-[var(--text-muted)]">
                          {t("admin.models.channels_pricing_default")}
                          {model.latest_pricing ? ` (${model.latest_pricing.currency})` : ""}
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => openRoutePricingEditor(route, routePricing)}
                      className="h-6 px-2 text-[11px] text-[var(--action-primary)]"
                    >
                      {t(
                        routePricing
                          ? "admin.models.channels_pricing_edit_btn"
                          : "admin.models.channels_pricing_set_btn"
                      )}
                    </Button>
                  </div>

                  {isEditingPrice && (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end rounded-lg bg-[var(--bg-subtle)]/50 border border-[var(--border-decorative)] p-2.5">
                      <label className="sm:col-span-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
                        <span>{t("admin.users.pricing_currency")}</span>
                        <select
                          value={priceCurrency}
                          onChange={(e) => setPriceCurrency(e.target.value as "USD" | "CNY")}
                          className="w-full h-8 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)] text-xs font-mono"
                        >
                          <option value="USD">USD</option>
                          <option value="CNY">CNY</option>
                        </select>
                      </label>
                      <label className="sm:col-span-7 space-y-1 text-[11px] text-[var(--text-secondary)]">
                        <span>{t("admin.models.pricing_expr_label")}</span>
                        <Input
                          value={priceExpr}
                          onChange={(e) => setPriceExpr(e.target.value)}
                          placeholder='v1:tier("default", p*1 + c*2)'
                          className="h-8 font-mono text-xs"
                        />
                      </label>
                      <div className="sm:col-span-3 flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingPriceKey(null)}
                          className="h-8 px-2"
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          loading={savingPriceKey === route.key}
                          onClick={() => handleSaveRoutePricing(route)}
                          className="h-8 px-2.5"
                        >
                          {t("admin.models.channels_pricing_save_btn")}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
