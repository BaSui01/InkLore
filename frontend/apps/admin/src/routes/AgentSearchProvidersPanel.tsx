import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  Edit2,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorPresenter,
  Input,
  isImeComposing,
  Modal,
  useToast,
} from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { safeErrorText } from "@inklore/transport";
import { EmptyState } from "../components/EmptyState";
import {
  type AgentSearchProviderType,
  type AgentSearchProviderView,
  type AgentSearchTestResult,
  type CreateAgentSearchProviderPayload,
  createAgentSearchProvider,
  deleteAgentSearchProvider,
  fetchAgentSearchProviders,
  testAgentSearchProvider,
  updateAgentSearchProvider,
} from "../api/adminApi";

interface AgentSearchProvidersPanelProps {
  searchQuery: string;
}

interface SearchEngineMeta {
  type: AgentSearchProviderType;
  requiresKey: boolean;
  requiresBaseURL: boolean;
  defaultPriority: number;
  defaultURL: string;
  keyPlaceholder: string;
}

const SEARCH_ENGINE_CATALOG: SearchEngineMeta[] = [
  {
    type: "exa",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 10,
    defaultURL: "https://api.exa.ai/search",
    keyPlaceholder: "exa-...",
  },
  {
    type: "anysearch",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 20,
    defaultURL: "https://api.anysearch.com/v1/search",
    keyPlaceholder: "AnySearch API Key",
  },
  {
    type: "tavily",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 30,
    defaultURL: "https://api.tavily.com/search",
    keyPlaceholder: "tvly-...",
  },
  {
    type: "jina",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 40,
    defaultURL: "https://s.jina.ai",
    keyPlaceholder: "jina_...",
  },
  {
    type: "bocha",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 50,
    defaultURL: "https://api.bochaai.com/v1/web-search",
    keyPlaceholder: "sk-...",
  },
  {
    type: "firecrawl",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 60,
    defaultURL: "https://api.firecrawl.dev/v1/search",
    keyPlaceholder: "fc-...",
  },
  {
    type: "serper",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 70,
    defaultURL: "https://google.serper.dev/search",
    keyPlaceholder: "serper-...",
  },
  {
    type: "brave",
    requiresKey: true,
    requiresBaseURL: false,
    defaultPriority: 80,
    defaultURL: "https://api.search.brave.com/res/v1/web/search",
    keyPlaceholder: "BSA...",
  },
  {
    type: "searxng",
    requiresKey: false,
    requiresBaseURL: true,
    defaultPriority: 90,
    defaultURL: "https://searxng.example.com/search",
    keyPlaceholder: "",
  },
];

function getEngineMeta(type: AgentSearchProviderType): SearchEngineMeta {
  return SEARCH_ENGINE_CATALOG.find((item) => item.type === type) ?? SEARCH_ENGINE_CATALOG[0];
}

function splitPastedKeys(raw: string): string[] {
  return raw
    .split(/[\r\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function AgentSearchProvidersPanel({ searchQuery }: AgentSearchProvidersPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const [providers, setProviders] = useState<AgentSearchProviderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  // Per-engine configure modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AgentSearchProviderView | null>(null);
  const [providerType, setProviderType] = useState<AgentSearchProviderType>("bocha");
  const [title, setTitle] = useState("");
  const [baseURL, setBaseURL] = useState("");
  const [priority, setPriority] = useState("10");
  const [enabled, setEnabled] = useState(true);
  const [apiKeyRows, setApiKeyRows] = useState<string[]>([""]);
  const [revealedRows, setRevealedRows] = useState<Record<number, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<AgentSearchProviderView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Live search tester state
  const [testQuery, setTestQuery] = useState("唐代科举制度");
  const [testProviderID, setTestProviderID] = useState("");
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<unknown>(null);
  const [testResult, setTestResult] = useState<AgentSearchTestResult | null>(null);

  const loadProviders = useCallback(async () => {
    setLoading(true);
    try {
      const items = await fetchAgentSearchProviders();
      setProviders(items);
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const engineSlots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const byType = new Map<AgentSearchProviderType, AgentSearchProviderView[]>();
    for (const srv of providers) {
      const list = byType.get(srv.provider_type) ?? [];
      list.push(srv);
      byType.set(srv.provider_type, list);
    }

    const slots: Array<{ meta: SearchEngineMeta; provider: AgentSearchProviderView | null }> = [];
    for (const meta of SEARCH_ENGINE_CATALOG) {
      const configuredList = (byType.get(meta.type) ?? []).toSorted(
        (a, b) => a.priority - b.priority || a.title.localeCompare(b.title),
      );
      if (configuredList.length === 0) {
        slots.push({ meta, provider: null });
      } else {
        for (const srv of configuredList) {
          slots.push({ meta, provider: srv });
        }
      }
    }

    if (!q) return slots;
    return slots.filter(({ meta, provider }) => {
      const name = t(`admin.search.name.${meta.type}`);
      const tagline = t(`admin.search.tagline.${meta.type}`);
      return [name, tagline, meta.type, provider?.title ?? "", provider?.base_url ?? ""].some((v) =>
        v.toLowerCase().includes(q),
      );
    });
  }, [providers, searchQuery, t]);

  const openConfigureEngine = (type: AgentSearchProviderType) => {
    const meta = getEngineMeta(type);
    setEditing(null);
    setProviderType(type);
    setTitle(t(`admin.search.name.${type}`));
    setBaseURL("");
    setPriority(String(meta.defaultPriority));
    setEnabled(true);
    setApiKeyRows([""]);
    setRevealedRows({});
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (item: AgentSearchProviderView) => {
    setEditing(item);
    setProviderType(item.provider_type);
    setTitle(item.title);
    setBaseURL(item.base_url || "");
    setPriority(String(item.priority));
    setEnabled(item.enabled);
    setApiKeyRows([""]);
    setRevealedRows({});
    setFormError(null);
    setModalOpen(true);
  };

  const selectedMeta = getEngineMeta(providerType);

  const handleKeyRowChange = (index: number, nextVal: string) => {
    setApiKeyRows((prev) => prev.map((v, i) => (i === index ? nextVal : v)));
  };

  const handleKeyRowPaste = (index: number, e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/[\r\n,]/.test(text)) return;
    const parts = splitPastedKeys(text);
    if (parts.length <= 1) return;
    e.preventDefault();
    setApiKeyRows((prev) => {
      const next = [...prev];
      next.splice(index, 1, ...parts);
      return next;
    });
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    const trimmedBaseURL = baseURL.trim();
    const parsedPriority = Number.parseInt(priority, 10);
    const cleanedKeys = apiKeyRows.map((k) => k.trim()).filter(Boolean);

    if (!trimmedTitle) {
      setFormError(t("admin.search.err_title_required"));
      return;
    }
    if (!Number.isFinite(parsedPriority) || parsedPriority < 0 || parsedPriority > 1000) {
      setFormError(t("admin.search.err_priority_range"));
      return;
    }
    if (selectedMeta.requiresBaseURL && !trimmedBaseURL) {
      setFormError(t("admin.search.err_base_url_required"));
      return;
    }
    if (selectedMeta.requiresKey && !editing?.has_keys && cleanedKeys.length === 0) {
      setFormError(t("admin.search.err_keys_required"));
      return;
    }

    const payload: CreateAgentSearchProviderPayload = {
      provider_type: providerType,
      title: trimmedTitle,
      base_url: trimmedBaseURL,
      api_keys: selectedMeta.requiresKey ? cleanedKeys : [],
      priority: parsedPriority,
      enabled,
    };

    setSubmitting(true);
    setFormError(null);
    try {
      if (editing) {
        await updateAgentSearchProvider(editing.id, {
          ...payload,
          expected_revision: editing.revision,
        });
      } else {
        await createAgentSearchProvider(payload);
      }
      setModalOpen(false);
      await loadProviders();
      toast.success(t("common.success"));
    } catch (err: unknown) {
      setFormError(safeErrorText(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEnabled = async (item: AgentSearchProviderView) => {
    try {
      await updateAgentSearchProvider(item.id, {
        provider_type: item.provider_type,
        title: item.title,
        base_url: item.base_url || "",
        api_keys: [],
        priority: item.priority,
        enabled: !item.enabled,
        expected_revision: item.revision,
      });
      await loadProviders();
      toast.success(t("common.success"));
    } catch (err: unknown) {
      toast.error(safeErrorText(err, t));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAgentSearchProvider(deleteTarget.id, deleteTarget.revision);
      if (testProviderID === deleteTarget.id) {
        setTestProviderID("");
      }
      setDeleteTarget(null);
      await loadProviders();
      toast.success(t("common.success"));
    } catch (err: unknown) {
      setDeleteError(safeErrorText(err, t));
    } finally {
      setDeleting(false);
    }
  };

  const runLiveTest = async (overrideProviderID?: string) => {
    const q = testQuery.trim();
    if (!q) {
      toast.error(t("admin.search.err_test_query_required"));
      return;
    }
    const targetID = overrideProviderID !== undefined ? overrideProviderID : testProviderID;
    if (overrideProviderID !== undefined) {
      setTestProviderID(overrideProviderID);
    }
    setTesting(true);
    setTestError(null);
    try {
      const res = await testAgentSearchProvider({
        ...(targetID ? { provider_id: targetID } : {}),
        query: q,
        max_results: 5,
      });
      setTestResult(res);
      if (res.ok) {
        toast.success(t("admin.search.test_success", res.provider, String(res.results?.length ?? 0)));
      }
    } catch (err: unknown) {
      setTestError(err);
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="pt-6 mt-6 border-t border-[var(--border-decorative)] space-y-5">
      {/* Clean Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Globe className="w-4 h-4 text-[var(--action-primary)]" />
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            {t("admin.search.section_title")}
          </h2>
        </div>

        <Button size="sm" variant="outline" onClick={() => void loadProviders()} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{t("common.refresh")}</span>
        </Button>
      </div>

      {/* Compact Inline Search Probe Bar */}
      <Card className="p-3.5 sm:p-4 space-y-3 bg-[var(--bg-subtle)]/50">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] shrink-0">
            <Search className="w-3.5 h-3.5 text-[var(--action-primary)]" />
            <span>{t("admin.search.tester_title")}</span>
          </div>
          <div className="flex-1">
            <Input
              value={testQuery}
              onChange={(e) => setTestQuery(e.target.value)}
              placeholder={t("admin.search.tester_query_ph")}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || isImeComposing(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void runLiveTest();
                }
              }}
            />
          </div>
          <select
            value={testProviderID}
            onChange={(e) => setTestProviderID(e.target.value)}
            aria-label={t("admin.search.tester_engine_label")}
            className="h-10 sm:w-52 rounded-xl border border-[var(--border-control)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          >
            <option value="">{t("admin.search.tester_engine_auto")}</option>
            {providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} ({item.provider_type})
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="primary"
            onClick={() => void runLiveTest()}
            loading={testing}
            className="h-10 px-4 shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{testing ? t("admin.search.testing") : t("admin.search.run_test")}</span>
          </Button>
        </div>

        {testError != null && <ErrorPresenter error={testError} />}

        {testResult && (
          <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge size="sm" variant={testResult.ok ? "success" : "danger"}>
                  {testResult.ok ? t("admin.search.test_status_ok") : t("admin.search.test_status_fail")}
                </Badge>
                {testResult.provider && (
                  <Badge size="sm" variant="info" className="font-mono">
                    {testResult.provider}
                  </Badge>
                )}
                <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  {testResult.latency_ms} ms
                </span>
              </div>
              <span className="text-[11px] text-[var(--text-muted)] font-mono">
                {t("admin.search.test_results_count", String(testResult.results?.length ?? 0))}
              </span>
            </div>

            {testResult.attempts?.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {testResult.attempts.map((attempt, idx) => (
                  <Badge
                    key={`${attempt.provider_type}-${idx}`}
                    size="sm"
                    variant={attempt.ok ? "success" : "secondary"}
                    className="inline-flex items-center gap-1 font-mono"
                    title={attempt.error || attempt.title}
                  >
                    {attempt.ok ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : (
                      <XCircle className="w-3 h-3 text-[var(--text-muted)]" />
                    )}
                    <span>
                      {attempt.title || attempt.provider_type} ({attempt.result_count})
                    </span>
                  </Badge>
                ))}
              </div>
            )}

            {testResult.error && (
              <p className="text-xs text-[var(--status-danger)]">{testResult.error}</p>
            )}

            {testResult.results?.length > 0 && (
              <ul className="divide-y divide-[var(--border-decorative)]">
                {testResult.results.map((item, idx) => (
                  <li key={`${item.url}-${idx}`} className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--action-primary)] hover:underline"
                    >
                      <span>{item.title || item.url}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                    {item.snippet && (
                      <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                        {item.snippet}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      {loadError != null && <ErrorPresenter error={loadError} />}

      {/* 7-Engine Card Matrix */}
      {loading && providers.length === 0 ? (
        <p role="status" className="p-6 text-center text-xs text-[var(--text-muted)]">
          {t("common.loading")}
        </p>
      ) : engineSlots.length === 0 ? (
        <EmptyState
          icon={<Globe className="w-5 h-5 text-[var(--action-primary)]" />}
          title={t("admin.agents.search_empty")}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {engineSlots.map(({ meta, provider }) => {
            const engineName = t(`admin.search.name.${meta.type}`);
            const engineTagline = t(`admin.search.tagline.${meta.type}`);

            if (!provider) {
              return (
                <Card
                  key={`slot-${meta.type}`}
                  className="p-4 sm:p-5 flex flex-col justify-between gap-3 border-dashed opacity-90 hover:opacity-100 hover:border-[var(--action-primary)]/40 transition-all"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-[var(--text-muted)]/40 shrink-0" />
                          <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate">
                            {engineName}
                          </h3>
                        </div>
                        <span className="text-[11px] font-mono text-[var(--text-muted)] block mt-0.5 pl-4">
                          {meta.type}
                        </span>
                      </div>
                      <Badge size="sm" variant="secondary">
                        {t("admin.search.unconfigured")}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {engineTagline}
                    </p>
                  </div>

                  <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                      #{meta.defaultPriority}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openConfigureEngine(meta.type)}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>
                        {t(meta.requiresBaseURL ? "admin.search.configure_url" : "admin.search.configure_key")}
                      </span>
                    </Button>
                  </div>
                </Card>
              );
            }

            return (
              <Card
                key={provider.id}
                className="p-4 sm:p-5 flex flex-col justify-between gap-3 hover:border-[var(--action-primary)]/45 transition-all"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            provider.enabled
                              ? "bg-[var(--status-success)] ring-2 ring-[var(--status-success)]/25"
                              : "bg-[var(--text-muted)]/50"
                          }`}
                        />
                        <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate">
                          {provider.title || engineName}
                        </h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 pl-4">
                        <Badge size="sm" variant="info" className="font-mono">
                          {provider.provider_type}
                        </Badge>
                        <Badge size="sm" variant={provider.enabled ? "success" : "secondary"}>
                          {t(provider.enabled ? "admin.agents.enabled_status" : "admin.agents.disabled_status")}
                        </Badge>
                        <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                          #{provider.priority}
                        </Badge>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void runLiveTest(provider.id)}
                        title={t("admin.search.test_this")}
                        aria-label={t("admin.search.test_this")}
                        disabled={testing}
                      >
                        <Play className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleToggleEnabled(provider)}
                        title={t("admin.agents.toggle_status")}
                        aria-label={t("admin.agents.toggle_status")}
                      >
                        <Power
                          className={`w-3.5 h-3.5 ${
                            provider.enabled ? "text-[var(--status-success)]" : "text-[var(--text-muted)]"
                          }`}
                        />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(provider);
                        }}
                        title={t("admin.agents.confirm_delete")}
                        aria-label={t("admin.agents.confirm_delete")}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />
                      </Button>
                    </div>
                  </div>

                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {engineTagline}
                  </p>

                  {meta.requiresKey ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <Badge size="sm" variant="secondary" className="inline-flex items-center gap-1">
                        <KeyRound className="w-3 h-3" />
                        <span className="tabular-nums">
                          {t("admin.search.key_count_badge", String(provider.key_count))}
                        </span>
                      </Badge>
                      {(provider.key_previews || []).map((preview, idx) => (
                        <Badge key={`${preview}-${idx}`} size="sm" variant="secondary" className="font-mono">
                          {preview}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    provider.base_url && (
                      <p className="text-[11px] font-mono text-[var(--text-muted)] break-all">
                        {provider.base_url}
                      </p>
                    )
                  )}
                </div>

                <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
                  <Button size="sm" variant="outline" onClick={() => openEditModal(provider)}>
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>
                      {t(meta.requiresBaseURL ? "admin.search.configure_url" : "admin.search.configure_key")}
                    </span>
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Per-Engine Configuration Modal */}
      <Modal
        open={modalOpen}
        onClose={() => !submitting && setModalOpen(false)}
        title={
          editing
            ? t("admin.search.edit_provider", editing.title || t(`admin.search.name.${providerType}`))
            : t("admin.search.modal_title_config", t(`admin.search.name.${providerType}`))
        }
        maxWidth="xl"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setModalOpen(false)}
              disabled={submitting}
            >
              {t("admin.agents.cancel")}
            </Button>
            <Button
              type="submit"
              form="search-provider-form"
              variant="primary"
              size="sm"
              loading={submitting}
            >
              {t(submitting ? "admin.agents.saving" : "common.save")}
            </Button>
          </div>
        }
      >
        <form id="search-provider-form" onSubmit={handleSaveProvider} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] text-xs font-medium"
            >
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
              <span>{t("admin.search.title_label")}</span>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t(`admin.search.name.${providerType}`)}
                maxLength={120}
                required
              />
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
              <span>{t("admin.search.priority_label")}</span>
              <Input
                type="number"
                min={0}
                max={1000}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="font-mono tabular-nums"
                required
              />
            </label>
          </div>

          {selectedMeta.requiresBaseURL ? (
            <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)]">
              <span>{t("admin.search.searxng_url_label")}</span>
              <Input
                value={baseURL}
                onChange={(e) => setBaseURL(e.target.value)}
                placeholder={selectedMeta.defaultURL}
                className="font-mono"
                required
              />
            </label>
          ) : (
            <>
              {editing?.has_keys && (
                <div className="p-3 rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-decorative)] space-y-2">
                  <div className="text-xs text-[var(--text-secondary)]">
                    {t("admin.search.saved_keys_summary", String(editing.key_count))}
                  </div>
                  {(editing.key_previews || []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {editing.key_previews.map((preview, idx) => (
                        <Badge key={`${preview}-${idx}`} size="sm" variant="secondary" className="font-mono">
                          {preview}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-[var(--text-secondary)]">
                    {t("admin.search.api_keys_label")}
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setApiKeyRows((prev) => [...prev, ""])}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t("admin.search.add_key_row")}</span>
                  </Button>
                </div>

                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {apiKeyRows.map((keyValue, idx) => {
                    const revealed = Boolean(revealedRows[idx]);
                    return (
                      <div key={idx} className="flex items-center gap-2">
                        <div className="flex-1">
                          <Input
                            type={revealed ? "text" : "password"}
                            value={keyValue}
                            onChange={(e) => handleKeyRowChange(idx, e.target.value)}
                            onPaste={(e) => handleKeyRowPaste(idx, e)}
                            placeholder={t(
                              "admin.search.key_row_ph",
                              String(idx + 1),
                              selectedMeta.keyPlaceholder,
                            )}
                            className="font-mono text-xs"
                          />
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setRevealedRows((prev) => ({ ...prev, [idx]: !prev[idx] }))
                          }
                          title={t("admin.search.toggle_key_visibility")}
                          aria-label={t("admin.search.toggle_key_visibility")}
                        >
                          {revealed ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </Button>
                        {apiKeyRows.length > 1 && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setApiKeyRows((prev) => prev.filter((_, rowIdx) => rowIdx !== idx))
                            }
                            title={t("admin.search.remove_key_row")}
                            aria-label={t("admin.search.remove_key_row")}
                          >
                            <X className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <p className="text-[11px] text-[var(--text-muted)]">
                  {t("admin.search.api_keys_hint")}
                </p>
              </div>

              <details open={Boolean(baseURL)} className="group rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 px-3 py-2">
                <summary className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] cursor-pointer select-none list-none">
                  <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                  <span>{t("admin.search.advanced_endpoint")}</span>
                </summary>
                <label className="block space-y-1.5 text-xs font-semibold text-[var(--text-secondary)] pt-2.5 pb-1">
                  <span>{t("admin.search.base_url_label")}</span>
                  <Input
                    value={baseURL}
                    onChange={(e) => setBaseURL(e.target.value)}
                    placeholder={selectedMeta.defaultURL}
                    className="font-mono"
                  />
                </label>
              </details>
            </>
          )}

          <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="rounded border-[var(--border-control)] accent-[var(--action-primary)]"
            />
            <span>{t("admin.agents.enabled")}</span>
          </label>
        </form>
      </Modal>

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
        title={t("admin.search.confirm_delete_title", deleteTarget?.title ?? "")}
        description={
          <div className="space-y-2">
            <p>{t("admin.search.confirm_delete_desc")}</p>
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
    </section>
  );
}
