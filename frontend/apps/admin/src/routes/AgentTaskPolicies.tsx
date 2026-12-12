import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError, isNetworkError } from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  ErrorPresenter,
  SkeletonCard,
  SkeletonTableRows,
  useImeComposition,
  useToast,
} from "@inklore/ui";
import { Plus, RefreshCw, SlidersHorizontal } from "lucide-react";
import { EmptyState } from "../components/EmptyState";
import { adminSession, type LlmModel } from "../api/adminApi";
import { type AgentPolicy, type AgentPolicyInput, getAgentPolicy, listAgentPolicies, listPolicyModels, publishAgentPolicy } from "../api/agentPolicies";
import { STANDARD_TASK_KINDS } from "./AgentGovernanceModals";

const CAPABILITIES = ["text", "vision", "image", "embedding", "rerank", "decision", "tools", "structured", "reasoning"];
type Draft = Omit<AgentPolicyInput, "max_output_tokens" | "temperature" | "timeout_seconds" | "max_retries"> & { max_output_tokens: string; temperature: string; timeout_seconds: string; max_retries: string };
const emptyDraft = (): Draft => ({ task_key: "", task_kinds: [], title: "", enabled: true, primary_model_id: "", fallback_model_ids: [], max_output_tokens: "", temperature: "", timeout_seconds: "", max_retries: "", required_capabilities: ["text"], output_mode: "text" });
const draftFrom = (value: AgentPolicy): Draft => ({ task_key: value.task_key, task_kinds: [...value.task_kinds], title: value.title, enabled: value.enabled, primary_model_id: value.primary_model_id, fallback_model_ids: [...value.fallback_model_ids], max_output_tokens: String(value.max_output_tokens), temperature: String(value.temperature), timeout_seconds: String(value.timeout_seconds), max_retries: String(value.max_retries), required_capabilities: [...value.required_capabilities], output_mode: value.output_mode });

function computePolicyMaxOutputCap(models: LlmModel[], primaryModelId: string, fallbackModelIds: string[]): number {
  let cap = 1_000_000;
  const ids = [primaryModelId, ...fallbackModelIds].filter(Boolean);
  for (const id of ids) {
    const model = models.find((m) => m.id === id);
    if (!model) continue;
    const modelCap = Math.min(model.max_output_tokens, Math.max(0, model.context_window - 1));
    cap = Math.min(cap, modelCap);
  }
  return cap;
}

export function AgentTaskPolicies() {
  const { t } = useTranslation(); const ime = useImeComposition(); const toast = useToast();
  const [items, setItems] = useState<AgentPolicy[]>([]); const [models, setModels] = useState<LlmModel[]>([]);
  const [selected, setSelected] = useState<AgentPolicy | null>(null); const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(false); const [loadedOnce, setLoadedOnce] = useState(false); const [editingId, setEditingId] = useState<string | null>(null); const [saving, setSaving] = useState(false); const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState<unknown>(null); const [invalid, setInvalid] = useState(false); const [denied, setDenied] = useState(false);
  const [saved, setSaved] = useState<AgentPolicy | null>(null); const [operator, setOperator] = useState(() => adminSession.getSnapshot().principal?.roles.includes("operator") ?? false);
  const generation = useRef(0); const detailRequest = useRef(0); const locked = useRef(false);
  const intent = useRef<{ id: string | null; key: string; input: AgentPolicyInput & { expected_revision?: number } } | null>(null);
  const clear = useCallback(() => { generation.current++; detailRequest.current++; setItems([]); setModels([]); setSelected(null); setDraft(null); setSaved(null); intent.current = null; setUnknown(false); setDenied(true); setOperator(false); }, []);
  const fail = useCallback((cause: unknown) => { if (isApiError(cause) && [401, 403].includes(cause.httpStatus)) clear(); setError(cause); }, [clear]);
  const load = useCallback(async () => {
    const current = generation.current; setLoading(true);
    try { const [policies, available] = await Promise.all([listAgentPolicies(), listPolicyModels()]); if (current === generation.current) { setItems(policies); setModels(available); setLoadedOnce(true); setError(null); } }
    catch (cause) { if (current === generation.current) fail(cause); }
    finally { if (current === generation.current) setLoading(false); }
  }, [fail]);
  useEffect(() => {
    const epoch = adminSession.getSessionEpoch(); const unsubscribe = adminSession.subscribe(value => { if (value.status !== "authenticated" || value.sessionEpoch !== epoch) clear(); else setOperator(value.principal?.roles.includes("operator") ?? false); });
    void load(); return () => { unsubscribe(); generation.current++; };
  }, [clear, load]);
  const edit = async (id: string) => {
    if (unknown || saving) return;
    const current = generation.current;
    const request = ++detailRequest.current;
    setEditingId(id);
    try { const value = await getAgentPolicy(id); if (current === generation.current && request === detailRequest.current) { setSelected(value); setDraft(draftFrom(value)); setError(null); setSaved(null); setInvalid(false); } }
    catch (cause) { if (current === generation.current && request === detailRequest.current) fail(cause); }
    finally { if (current === generation.current && request === detailRequest.current) setEditingId(null); }
  };
  const maxOutputCap = draft ? computePolicyMaxOutputCap(models, draft.primary_model_id, draft.fallback_model_ids) : 1_000_000;
  const dynamicLimits = { max_output_tokens: [1, maxOutputCap, 1], temperature: [0, 2, 0.01], timeout_seconds: [1, 180, 1], max_retries: [0, 3, 1] } as const;
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(previous => previous ? { ...previous, [key]: value } : previous);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current || !draft || denied || !operator || ime.isComposingRef.current || ime.justEndedRef.current) return;
    if (!intent.current) {
      const body: AgentPolicyInput & { expected_revision?: number } = { ...draft, task_key: draft.task_key.trim(), title: draft.title.trim(), max_output_tokens: Number(draft.max_output_tokens), temperature: Number(draft.temperature), timeout_seconds: Number(draft.timeout_seconds), max_retries: Number(draft.max_retries), ...(selected ? { expected_revision: selected.revision } : {}) };
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(body.task_key) || !body.title || [...body.title].length > 120 || body.task_kinds.length === 0 || body.required_capabilities.length === 0 || !body.primary_model_id || new Set([body.primary_model_id, ...body.fallback_model_ids]).size !== body.fallback_model_ids.length + 1 || Object.entries(dynamicLimits).some(([key, [min, max, step]]) => { const value = body[key as keyof typeof dynamicLimits]; return !draft[key as keyof typeof dynamicLimits] || !Number.isFinite(value) || value < min || value > max || (step === 1 && !Number.isInteger(value)); })) { setInvalid(true); return; }
      intent.current = { id: selected?.id ?? null, key: crypto.randomUUID(), input: body };
    }
    const current = generation.current; locked.current = true; setSaving(true); setError(null); setInvalid(false);
    try {
      const value = await publishAgentPolicy(intent.current.id, intent.current.input, intent.current.key);
      if (current !== generation.current) return;
      intent.current = null; setUnknown(false); setSaved(value); setSelected(value); setDraft(null);
      setItems(previous => [value, ...previous.filter(item => item.id !== value.id)]);
      toast.success(t("agentPolicy.published", value.version, value.current_version_id));
    } catch (cause) {
      if (current !== generation.current) return;
      const uncertain = isNetworkError(cause) || (isApiError(cause) && (cause.httpStatus >= 500 || cause.code === "platform.operation_in_progress"));
      setUnknown(uncertain); if (!uncertain) intent.current = null; fail(cause);
    } finally { locked.current = false; if (current === generation.current) setSaving(false); }
  };
  const inputClass = "w-full min-w-0 h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 text-sm text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]/20 transition-colors";
  return <section aria-label={t("agentPolicy.title")} className="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
    <div className="mx-auto max-w-6xl space-y-5">
      <Card className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <h2 className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[var(--action-primary)]" />
            <span>{t("agentPolicy.title")}</span>
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">{t("agentPolicy.notice")}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button size="sm" variant="outline" icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />} disabled={loading || denied} onClick={() => void load()} className="min-h-[44px] sm:min-h-0">{t("common.refresh")}</Button>
          {operator && <Button size="sm" variant="primary" icon={<Plus className="w-3.5 h-3.5" />} disabled={saving || unknown} onClick={() => { detailRequest.current++; setSelected(null); setDraft(emptyDraft()); setSaved(null); setInvalid(false); setError(null); }} className="min-h-[44px] sm:min-h-0">{t("agentPolicy.create")}</Button>}
        </div>
      </Card>

      {error != null && <ErrorPresenter error={error} onRetry={denied ? undefined : () => void load()} />}
      {denied && <Card className="p-4 border-[var(--status-danger)]/40 text-sm text-[var(--status-danger)]" role="alert">{t("agentQuestion.denied")}</Card>}
      {saved && <Card className="p-3.5 border-[var(--status-success)]/40 bg-[var(--status-success)]/8 text-xs font-medium text-[var(--status-success)] tabular-nums" role="status">{t("agentPolicy.published", saved.version, saved.current_version_id)}</Card>}

      {!loadedOnce && loading ? (
        <>
          <div className="sm:hidden space-y-3" role="status" aria-busy="true">
            {Array.from({ length: 3 }).map((_, idx) => (
              <SkeletonCard key={idx} showFooter lines={3} />
            ))}
          </div>
          <div className="hidden sm:block rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden" role="status" aria-busy="true">
            <table className="w-full text-xs text-left">
              <tbody>
                <SkeletonTableRows rows={4} columns={5} />
              </tbody>
            </table>
          </div>
        </>
      ) : !loading && error == null && items.length === 0 ? (
        <div className="py-6">
          <EmptyState
            icon={<SlidersHorizontal className="w-5 h-5 text-[var(--action-primary)]" />}
            title={t("agentPolicy.empty")}
            description={t("agentPolicy.notice")}
            action={operator && <Button size="sm" variant="primary" icon={<Plus className="w-3.5 h-3.5" />} disabled={saving || unknown} onClick={() => { detailRequest.current++; setSelected(null); setDraft(emptyDraft()); setSaved(null); setInvalid(false); setError(null); }}>{t("agentPolicy.create")}</Button>}
          />
        </div>
      ) : items.length > 0 ? (
        <>
          {/* 移动端结构化汇总卡片 (<640px) */}
          <div className="sm:hidden space-y-3">
            {items.map(item => (
              <Card key={item.id} className="p-4 space-y-3 text-xs break-words">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate tabular-nums">
                      {item.title} · v{item.version}
                    </h3>
                    <div className="flex items-center gap-1 mt-0.5">
                      <p className="font-mono text-[11px] text-[var(--text-muted)] truncate">{item.task_key}</p>
                      <CopyButton text={item.task_key} size="icon" variant="ghost" className="h-6 w-6 shrink-0" />
                    </div>
                  </div>
                  <Badge size="sm" variant={item.enabled ? "success" : "secondary"} className="shrink-0">
                    {t(item.enabled ? "agentPolicy.enabled" : "agentPolicy.disabled")}
                  </Badge>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {item.task_kinds.map(kind => <Badge key={kind} size="sm" variant="outline">{kind}</Badge>)}
                </div>

                <p className="text-[var(--text-secondary)] font-mono tabular-nums">
                  {t("agentQuestion.policyBudget", item.version, item.max_output_tokens, item.timeout_seconds)}
                </p>

                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                  <span className="truncate">{t("agentPolicy.current", item.revision, item.current_version_id)}</span>
                  <CopyButton text={item.current_version_id} size="icon" variant="ghost" className="h-6 w-6 shrink-0" />
                </div>

                {operator && (
                  <div className="pt-2 border-t border-[var(--border-subtle)]">
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full min-h-[44px]"
                      loading={editingId === item.id}
                      disabled={saving || unknown}
                      onClick={() => void edit(item.id)}
                    >
                      {t("agentPolicy.edit")}
                    </Button>
                  </div>
                )}
              </Card>
            ))}
          </div>

          {/* 桌面端高密度数据表 (>=640px) */}
          <div className="hidden sm:block rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden shadow-[0_1px_2px_rgba(24,32,26,0.03)]" aria-busy={loading}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-xs text-left">
                <thead className="bg-[var(--bg-subtle)]/90 backdrop-blur-xs text-[var(--text-secondary)] border-b border-[var(--border-decorative)] font-mono tracking-wider sticky top-0 z-10">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentPolicy.name")}</th>
                    <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentPolicy.tasks")}</th>
                    <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("agentPolicy.max_output_tokens")} / {t("agentPolicy.timeout_seconds")}</th>
                    <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">{t("common.status")}</th>
                    {operator && <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap text-right">{t("common.action")}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                  {items.map(item => (
                    <tr key={item.id} className="hover:bg-[var(--bg-subtle)]/50 transition-colors align-top">
                      <td className="px-4 py-3.5 min-w-[200px]">
                        <div className="font-semibold text-sm text-[var(--text-primary)]">
                          {item.title} <span className="font-mono text-xs text-[var(--text-muted)]">v{item.version}</span>
                        </div>
                        <div className="flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                          <span>{item.task_key}</span>
                          <CopyButton text={item.task_key} size="icon" variant="ghost" className="h-5 w-5 shrink-0" />
                        </div>
                        <div className="flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                          <span className="truncate max-w-[240px]">{t("agentPolicy.current", item.revision, item.current_version_id)}</span>
                          <CopyButton text={item.current_version_id} size="icon" variant="ghost" className="h-5 w-5 shrink-0" />
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap gap-1.5 max-w-[240px]">
                          {item.task_kinds.map(kind => (
                            <Badge key={kind} size="sm" variant="outline">{kind}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[var(--text-secondary)]">
                        {t("agentQuestion.policyBudget", item.version, item.max_output_tokens, item.timeout_seconds)}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <Badge size="sm" variant={item.enabled ? "success" : "secondary"}>
                          {t(item.enabled ? "agentPolicy.enabled" : "agentPolicy.disabled")}
                        </Badge>
                      </td>
                      {operator && (
                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <Button
                            size="sm"
                            variant="outline"
                            loading={editingId === item.id}
                            disabled={saving || unknown}
                            onClick={() => void edit(item.id)}
                          >
                            {t("agentPolicy.edit")}
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}

      {draft && (
        <Card className="overflow-hidden">
          <form onSubmit={submit} onKeyDown={event => { if (event.key === "Enter" && ime.shouldBlockKeyAction(event)) { event.preventDefault(); event.stopPropagation(); } }}>
            <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-sm text-[var(--text-primary)]">{t(selected ? "agentPolicy.edit" : "agentPolicy.create")}</h3>
              {selected && <span className="text-[11px] font-mono text-[var(--text-muted)] break-all">{t("agentPolicy.current", selected.revision, selected.current_version_id)}</span>}
            </div>
            <div className="p-5 space-y-4">
              <fieldset disabled={saving || unknown || !operator} className="grid grid-cols-1 min-[700px]:grid-cols-2 gap-4 min-w-0">
                <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]"><span>{t("agentPolicy.key")}</span><input className={`${inputClass} font-mono`} required pattern="[a-z][a-z0-9_]{0,63}" readOnly={!!selected} value={draft.task_key} onChange={event => update("task_key", event.target.value)} /></label>
                <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]"><span>{t("agentPolicy.name")}</span><input className={inputClass} required maxLength={120} value={draft.title} onChange={event => update("title", event.target.value)} onCompositionStart={ime.handleCompositionStart} onCompositionEnd={ime.handleCompositionEnd} /></label>
                <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]"><span>{t("agentPolicy.model")}</span><select className={inputClass} required value={draft.primary_model_id} onChange={event => update("primary_model_id", event.target.value)}><option value="">{t("common.select")}</option>{models.map(model => <option key={model.id} value={model.id} disabled={!model.enabled}>{model.title} · {model.upstream_name}</option>)}</select></label>
                <label className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]"><span>{t("agentPolicy.output")}</span><select className={inputClass} value={draft.output_mode} onChange={event => update("output_mode", event.target.value as Draft["output_mode"])}>{["text", "structured", "embedding"].map(mode => <option key={mode} value={mode}>{mode}</option>)}</select></label>
                {Object.entries(dynamicLimits).map(([key, [min, max, step]]) => <label key={key} className="space-y-1.5 text-xs font-medium text-[var(--text-secondary)]"><span>{t(`agentPolicy.${key}`)}</span><input aria-label={t(`agentPolicy.${key}`)} className={`${inputClass} font-mono tabular-nums`} type="number" min={min} max={max} step={step} required value={draft[key as keyof typeof dynamicLimits]} onChange={event => update(key as keyof typeof dynamicLimits, event.target.value)} />{key === "max_output_tokens" && <small className="text-[11px] font-mono text-[var(--text-muted)] block">{t("agentPolicy.max_output_cap_hint", maxOutputCap.toLocaleString())}</small>}{selected && <small className="text-[11px] text-[var(--text-muted)] block">{t("agentPolicy.previous", selected[key as keyof typeof dynamicLimits])}</small>}</label>)}
                <fieldset className="min-w-0 space-y-2 p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]"><legend className="text-xs font-semibold text-[var(--text-primary)] px-1">{t("agentPolicy.tasks")}</legend>{Array.from(new Set([...STANDARD_TASK_KINDS.map(item => item.value), ...draft.task_kinds])).map(kind => <label key={kind} className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer"><input type="checkbox" className="rounded accent-[var(--action-primary)]" checked={draft.task_kinds.includes(kind)} onChange={event => update("task_kinds", event.target.checked ? [...draft.task_kinds, kind] : draft.task_kinds.filter(value => value !== kind))} /><span>{kind}</span></label>)}</fieldset>
                <fieldset className="min-w-0 space-y-2 p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]"><legend className="text-xs font-semibold text-[var(--text-primary)] px-1">{t("agentPolicy.capabilities")}</legend><div className="grid grid-cols-2 gap-1.5">{CAPABILITIES.map(capability => <label key={capability} className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer"><input type="checkbox" className="rounded accent-[var(--action-primary)]" checked={draft.required_capabilities.includes(capability)} onChange={event => update("required_capabilities", event.target.checked ? [...draft.required_capabilities, capability] : draft.required_capabilities.filter(value => value !== capability))} /><span>{capability}</span></label>)}</div></fieldset>
                <fieldset className="min-w-0 space-y-2 p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] min-[700px]:col-span-2"><legend className="text-xs font-semibold text-[var(--text-primary)] px-1">{t("agentPolicy.fallbacks")}</legend><div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{[0, 1, 2].map(index => <label key={index} className="block space-y-1 text-xs text-[var(--text-secondary)]"><span>{t("agentPolicy.fallback", index + 1)}</span><select className={inputClass} value={draft.fallback_model_ids[index] ?? ""} onChange={event => { const values = [...draft.fallback_model_ids]; values[index] = event.target.value; update("fallback_model_ids", values.filter(Boolean)); }}><option value="">{t("agentPolicy.none")}</option>{models.map(model => <option key={model.id} value={model.id} disabled={!model.enabled || model.id === draft.primary_model_id || (draft.fallback_model_ids.includes(model.id) && draft.fallback_model_ids[index] !== model.id)}>{model.title}</option>)}</select></label>)}</div></fieldset>
                <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer"><input type="checkbox" className="rounded accent-[var(--action-primary)] h-4 w-4" checked={draft.enabled} onChange={event => update("enabled", event.target.checked)} /><span>{t("agentPolicy.enabled")}</span></label>
              </fieldset>
              {invalid && <p role="alert" className="text-xs font-medium text-[var(--status-danger)]">{t("agentPolicy.invalid")}</p>}
              {unknown && <p role="status" className="text-xs font-medium text-[var(--status-warning)]">{t("agentQuestion.unknown")}</p>}
            </div>
            <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)] flex flex-wrap justify-end gap-2">
              {!unknown && <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setDraft(null)}>{t("common.cancel")}</Button>}
              {selected && !unknown && <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void edit(selected.id)}>{t("agentPolicy.reload")}</Button>}
              <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!operator || denied}>{t(unknown ? "agentQuestion.retry" : "agentPolicy.publish")}</Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  </section>;
}
