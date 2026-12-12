import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Download, Eye, FileText, GitCommitHorizontal, RefreshCw, Search, Settings2, ShieldCheck, Terminal, Trash2, X } from "lucide-react";
import {
  Badge,
  Button,
  CopyButton,
  Input,
  Modal,
  SkeletonCard,
  SkeletonTableRows,
  UnifiedPagination,
  useToast,
} from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { useAdminSession } from "../context/AdminSessionContext";
import { AdminHeader } from "../components/AdminHeader";
import { AdminNotice } from "../components/AdminNotice";
import { EmptyState } from "../components/EmptyState";
import {
  exportPlatformLogsNDJSON,
  fetchPlatformLogs,
  fetchPlatformLogSettings,
  fetchPlatformMembers,
  purgePlatformLogs,
  updatePlatformLogSettings,
  type PlatformLogEntry,
  type PlatformLogQueryOptions,
  type PlatformLogSettings,
} from "../api/adminApi";

// datetime-local is interpreted as Beijing wall clock (UTC+8).
function beijingInputToUTC(value: string): string | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!parts) return null;
  const [, y, m, d, h, minute] = parts.map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || minute > 59) return null;
  const beijingClock = new Date(Date.UTC(y, m - 1, d, h, minute));
  if (
    beijingClock.getUTCFullYear() !== y ||
    beijingClock.getUTCMonth() !== m - 1 ||
    beijingClock.getUTCDate() !== d
  ) {
    return null;
  }
  return new Date(beijingClock.getTime() - 8 * 60 * 60 * 1000).toISOString().replace(".000Z", "Z");
}

const uuidPattern = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const trace32Pattern = /^[0-9a-f]{32}$/i;

function safeCode(value: string | null | undefined, fallback: string): string {
  const code = typeof value === "string" ? value.trim() : "";
  return code.length <= 120 && /^[a-z][a-z0-9_.:-]*$/i.test(code) ? code.replace(uuidPattern, fallback) : fallback;
}

function safeOperation(value: string | null | undefined, fallback: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 180) return fallback;
  if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/v1\/[a-z0-9-]+(?:\/(?:[a-z0-9-]+|:[a-z_]+))*$/.test(value)) {
    return value;
  }
  if (/^[a-z][a-z0-9_.-]{1,120}$/i.test(value)) {
    return value;
  }
  return fallback;
}

const DOMAIN_OPTIONS = [
  "platform",
  "auth",
  "llm",
  "agent",
  "agents",
  "mcp",
  "content",
  "outline",
  "worldview",
  "inspiration",
  "compliance",
  "worker",
];

function readInitialLogFilters(): {
  source: "all" | "project" | "audit";
  domain: string;
  search: string;
  applied: PlatformLogQueryOptions;
} {
  if (typeof window === "undefined") {
    return { source: "all", domain: "", search: "", applied: {} };
  }
  const params = new URLSearchParams(window.location.search);
  const rawSource = params.get("source");
  const source: "all" | "project" | "audit" =
    rawSource === "project" || rawSource === "audit" ? rawSource : "all";
  const domain = params.get("domain")?.trim() || "";
  const search = params.get("search")?.trim() || "";
  return {
    source,
    domain,
    search,
    applied: {
      source: source === "all" ? undefined : source,
      domain: domain || undefined,
      search: search || undefined,
    },
  };
}

export function LogsCenterRoute() {
  const { t, locale } = useTranslation();
  const toast = useToast();
  const { isAuthenticated, snapshot } = useAdminSession();
  const tenantId = snapshot.principal?.tenant_id;
  const requestSerial = useRef(0);

  const [entries, setEntries] = useState<PlatformLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportFrom, setExportFrom] = useState("");
  const [exportTo, setExportTo] = useState("");
  const [exportRangeError, setExportRangeError] = useState("");
  const [exportError, setExportError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);
  const [exportComplete, setExportComplete] = useState(false);

  const [memberNames, setMemberNames] = useState<Record<string, string>>({});

  const [initialFilterParams] = useState(readInitialLogFilters);

  // Draft filter inputs
  const [filterSource, setFilterSource] = useState<"all" | "project" | "audit">(initialFilterParams.source);
  const [filterLevel, setFilterLevel] = useState("");
  const [filterDomain, setFilterDomain] = useState(initialFilterParams.domain);
  const [filterOutcome, setFilterOutcome] = useState("");
  const [filterStatusMin, setFilterStatusMin] = useState("");
  const [filterSearch, setFilterSearch] = useState(initialFilterParams.search);
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterError, setFilterError] = useState("");

  // Log settings & purge modal state
  const [manageOpen, setManageOpen] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [logSettings, setLogSettings] = useState<PlatformLogSettings | null>(null);
  const [draftLogLevel, setDraftLogLevel] = useState<"DEBUG" | "INFO" | "WARN" | "ERROR">("INFO");
  const [draftRetentionDays, setDraftRetentionDays] = useState(90);
  const [draftProjectLogsEnabled, setDraftProjectLogsEnabled] = useState(true);
  const [manageError, setManageError] = useState("");

  const [purgeMode, setPurgeMode] = useState<"older_than_days" | "before" | "all">("older_than_days");
  const [purgeDays, setPurgeDays] = useState(30);
  const [purgeBefore, setPurgeBefore] = useState("");
  const [purgeLevel, setPurgeLevel] = useState("");
  const [purgeDomain, setPurgeDomain] = useState("");
  const [purging, setPurging] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);

  // Applied filters & pagination cursors
  const [appliedFilters, setAppliedFilters] = useState<PlatformLogQueryOptions>(initialFilterParams.applied);
  const [pageStarts, setPageStarts] = useState<{ scope: string; cursors: (string | undefined)[] }>({
    scope: "",
    cursors: [undefined],
  });
  const [pageSize, setPageSize] = useState(20);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [selectedEntry, setSelectedEntry] = useState<PlatformLogEntry | null>(null);

  const scopeKey = JSON.stringify([tenantId, appliedFilters, pageSize]);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;

  const visiblePages = pageStarts.scope === scopeKey ? pageStarts.cursors : [undefined];
  const visibleEntries = pageStarts.scope === scopeKey ? entries : [];
  const canContinue = pageStarts.scope === scopeKey && hasMore && !!nextCursor;

  const dismissNotice = useCallback(() => {
    setExportError(null);
    setLoadError(null);
    setFilterError("");
    setExportComplete(false);
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !tenantId) return;
    let active = true;
    setMemberNames({});
    void (async () => {
      const names: Record<string, string> = {};
      let cursor: string | undefined;
      const seen = new Set<string>();
      try {
        for (;;) {
          const page = await fetchPlatformMembers(100, cursor);
          if (!active) return;
          for (const member of page.items) {
            names[member.user_id] =
              member.display_name?.trim() || member.email?.trim() || t("admin.audit.actor_unidentified");
          }
          if (!page.has_more || !page.next_cursor) break;
          if (seen.has(page.next_cursor)) break;
          seen.add(page.next_cursor);
          cursor = page.next_cursor;
        }
        if (active) setMemberNames(names);
      } catch {
        // Member directory lookup is best-effort for actor labels.
      }
    })();
    return () => {
      active = false;
    };
  }, [isAuthenticated, tenantId, refreshToken, t]);

  const loadPage = useCallback(
    async (
      cursor: string | undefined,
      starts: (string | undefined)[],
      filters: PlatformLogQueryOptions,
      limit: number,
      scope: string
    ) => {
      if (scope !== scopeRef.current) return;
      const serial = ++requestSerial.current;
      setLoading(true);
      try {
        const res = await fetchPlatformLogs({ ...filters, limit, cursor });
        if (serial !== requestSerial.current || scope !== scopeRef.current) return;
        setEntries(res.items);
        setPageStarts({ scope, cursors: starts });
        setNextCursor(res.next_cursor || null);
        setHasMore(res.has_more && !!res.next_cursor);
        setSelectedEntry(null);
        setHasLoaded(true);
        setLoadError(null);
      } catch (error) {
        if (serial === requestSerial.current && scope === scopeRef.current) {
          setLoadError(error);
        }
      } finally {
        if (serial === requestSerial.current && scope === scopeRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (isAuthenticated && tenantId) {
      void loadPage(undefined, [undefined], appliedFilters, pageSize, scopeKey);
    } else {
      requestSerial.current += 1;
      setEntries([]);
      setLoading(false);
    }
    return () => {
      requestSerial.current += 1;
    };
  }, [isAuthenticated, tenantId, appliedFilters, pageSize, refreshToken, loadPage, scopeKey]);

  const resetToFirstPage = () => {
    requestSerial.current += 1;
    setPageStarts({ scope: "", cursors: [undefined] });
    setNextCursor(null);
    setHasMore(false);
    setSelectedEntry(null);
    setRefreshToken((prev) => prev + 1);
  };

  const applyFilters = (e?: FormEvent) => {
    if (e) e.preventDefault();
    const from = filterFrom ? beijingInputToUTC(filterFrom) : undefined;
    const to = filterTo ? beijingInputToUTC(filterTo) : undefined;
    if ((filterFrom && !from) || (filterTo && !to) || (from && to && from > to)) {
      setFilterError(t("admin.audit.invalid_time_range"));
      return;
    }
    const statusMin = filterStatusMin ? Number(filterStatusMin) : undefined;

    setFilterError("");
    requestSerial.current += 1;
    setEntries([]);
    setPageStarts({ scope: "", cursors: [undefined] });
    setNextCursor(null);
    setHasMore(false);
    setSelectedEntry(null);
    setAppliedFilters((prev) => ({
      source: filterSource === "all" ? undefined : filterSource,
      level: filterLevel || undefined,
      domain: filterDomain || undefined,
      outcome: filterOutcome || undefined,
      status_min: statusMin,
      trace_id: prev.trace_id,
      request_id: prev.request_id,
      search: filterSearch.trim() || undefined,
      from: from || undefined,
      to: to || undefined,
    }));
    setRefreshToken((prev) => prev + 1);
  };

  const resetAllFilters = () => {
    setFilterSource("all");
    setFilterLevel("");
    setFilterDomain("");
    setFilterOutcome("");
    setFilterStatusMin("");
    setFilterSearch("");
    setFilterFrom("");
    setFilterTo("");
    setFilterError("");
    requestSerial.current += 1;
    setEntries([]);
    setPageStarts({ scope: "", cursors: [undefined] });
    setNextCursor(null);
    setHasMore(false);
    setSelectedEntry(null);
    setAppliedFilters({});
    setRefreshToken((prev) => prev + 1);
  };

  const pinTraceFilter = (traceOrReq: string) => {
    if (!traceOrReq) return;
    setFilterError("");
    requestSerial.current += 1;
    setEntries([]);
    setPageStarts({ scope: "", cursors: [undefined] });
    setNextCursor(null);
    setHasMore(false);
    setSelectedEntry(null);
    setAppliedFilters((prev) => ({
      ...prev,
      trace_id: trace32Pattern.test(traceOrReq) ? traceOrReq.toLowerCase() : undefined,
      request_id: trace32Pattern.test(traceOrReq) ? undefined : traceOrReq.toLowerCase(),
    }));
    setRefreshToken((prev) => prev + 1);
  };

  const openManageModal = () => {
    setManageOpen(true);
    setManageError("");
    setConfirmPurge(false);
    setSettingsLoading(true);
    void fetchPlatformLogSettings()
      .then((res) => {
        setLogSettings(res);
        setDraftLogLevel(res.log_level);
        setDraftRetentionDays(res.retention_days);
        setDraftProjectLogsEnabled(res.project_logs_enabled);
      })
      .catch((err) => {
        setManageError(err instanceof Error ? err.message : t("admin.project_logs.load_failed"));
      })
      .finally(() => {
        setSettingsLoading(false);
      });
  };

  const saveLogSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!logSettings || settingsSaving) return;
    if (draftRetentionDays < 1 || draftRetentionDays > 365 || !Number.isInteger(draftRetentionDays)) {
      setManageError(t("admin.logs.retention_days_label"));
      return;
    }
    setManageError("");
    setSettingsSaving(true);
    try {
      const updated = await updatePlatformLogSettings({
        log_level: draftLogLevel,
        retention_days: draftRetentionDays,
        project_logs_enabled: draftProjectLogsEnabled,
        expected_revision: logSettings.revision,
      });
      setLogSettings(updated);
      setDraftLogLevel(updated.log_level);
      setDraftRetentionDays(updated.retention_days);
      setDraftProjectLogsEnabled(updated.project_logs_enabled);
      toast.success(t("admin.logs.settings_saved"));
      resetToFirstPage();
    } catch (err) {
      setManageError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSettingsSaving(false);
    }
  };

  const executePurgeLogs = async () => {
    if (purging) return;
    let beforeUTC: string | undefined;
    if (purgeMode === "before") {
      if (!purgeBefore) {
        setManageError(t("admin.audit.invalid_time_range"));
        return;
      }
      const parsed = beijingInputToUTC(purgeBefore);
      if (!parsed) {
        setManageError(t("admin.audit.invalid_time_range"));
        return;
      }
      beforeUTC = parsed;
    }
    if (purgeMode === "older_than_days" && (purgeDays < 1 || purgeDays > 365 || !Number.isInteger(purgeDays))) {
      setManageError(t("admin.logs.purge_days_label"));
      return;
    }
    setManageError("");
    setPurging(true);
    try {
      const res = await purgePlatformLogs({
        mode: purgeMode,
        older_than_days: purgeMode === "older_than_days" ? purgeDays : undefined,
        before: beforeUTC,
        level: purgeLevel || undefined,
        domain: purgeDomain || undefined,
      });
      setConfirmPurge(false);
      toast.success(t("admin.logs.purge_success", String(res.deleted_count)));
      resetToFirstPage();
    } catch (err) {
      setManageError(err instanceof Error ? err.message : "Failed to purge logs");
    } finally {
      setPurging(false);
    }
  };

  const changePageSize = (value: number) => {
    requestSerial.current += 1;
    setEntries([]);
    setPageStarts({ scope: "", cursors: [undefined] });
    setNextCursor(null);
    setHasMore(false);
    setSelectedEntry(null);
    setPageSize(value);
  };

  const openExport = () => {
    const now = new Date();
    const asBeijingInput = (utc: string) =>
      new Date(new Date(utc).getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 16);
    setExportFrom(asBeijingInput(appliedFilters.from || new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()));
    setExportTo(asBeijingInput(appliedFilters.to || now.toISOString()));
    setExportRangeError("");
    setExportError(null);
    setExportComplete(false);
    setExportOpen(true);
  };

  const runExport = async () => {
    const from = beijingInputToUTC(exportFrom);
    const to = beijingInputToUTC(exportTo);
    if (!from || !to) {
      setExportRangeError(t("admin.audit.export_range_required"));
      return;
    }
    if (from > to) {
      setExportRangeError(t("admin.audit.invalid_time_range"));
      return;
    }
    if (new Date(to).getTime() - new Date(from).getTime() > 31 * 24 * 60 * 60 * 1000) {
      setExportRangeError(t("admin.audit.export_range_too_large"));
      return;
    }
    setExportRangeError("");
    setExportError(null);
    setExporting(true);
    try {
      const ndjson = await exportPlatformLogsNDJSON({
        source: appliedFilters.source,
        level: appliedFilters.level,
        domain: appliedFilters.domain,
        operation: appliedFilters.operation,
        action: appliedFilters.action,
        outcome: appliedFilters.outcome,
        status_min: appliedFilters.status_min,
        trace_id: appliedFilters.trace_id,
        request_id: appliedFilters.request_id,
        search: appliedFilters.search,
        from,
        to,
      });
      const url = URL.createObjectURL(new Blob([ndjson], { type: "application/x-ndjson;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `platform_logs_${Date.now()}.ndjson`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportOpen(false);
      setExportComplete(true);
      toast.success(t("admin.audit.export_complete"));
    } catch (error) {
      setExportError(error);
    } finally {
      setExporting(false);
    }
  };

  const formatTime = (value: string) => {
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return t("admin.project_logs.unknown_time");
    return (
      new Intl.DateTimeFormat(locale, {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(dt) + " CST"
    );
  };

  const resolveActor = (entry: PlatformLogEntry) => {
    if (!entry.actor_id) return t("admin.audit.actor_unidentified");
    return memberNames[entry.actor_id] || entry.actor_id.slice(0, 8) + "…";
  };

  const levelVariant = (level: string): "danger" | "warning" | "secondary" | "success" => {
    switch (level.toUpperCase()) {
      case "ERROR":
        return "danger";
      case "WARN":
        return "warning";
      default:
        return "secondary";
    }
  };

  const outcomeVariant = (outcome?: string | null): "success" | "warning" | "danger" | "secondary" => {
    const val = (outcome || "").toLowerCase();
    if (val === "succeeded" || val === "success") return "success";
    if (val === "denied") return "warning";
    if (val === "failed" || val === "error") return "danger";
    return "secondary";
  };

  const outcomeLabel = (value?: string | null) => {
    if (!value) return "-";
    const normalized = value.toLowerCase() === "success" ? "succeeded" : value.toLowerCase();
    const key = `admin.audit.outcome_${normalized}`;
    const translated = t(key);
    return translated !== key ? translated : value;
  };

  const levelLabel = (value: string) => {
    const code = safeCode(value, t("admin.project_logs.not_available"));
    const key = `admin.project_logs.level_${code.toLowerCase()}`;
    const translated = t(key);
    return translated === key ? code : translated;
  };

  const actionOrEventLabel = (entry: PlatformLogEntry) => {
    if (entry.source === "audit" && entry.action) {
      const name = entry.action.replace(/[.:-]/g, "_");
      const key = `admin.audit.action_${name}`;
      const translated = t(key);
      return translated !== key ? `${translated} (${entry.action})` : entry.action;
    }
    const key = `admin.project_logs.event_${entry.event.replace(/[.:-]/g, "_").toLowerCase()}`;
    const translated = t(key);
    return translated !== key ? translated : safeCode(entry.event, entry.event);
  };

  const safeValue = (value?: string | null) =>
    value ? value.replace(uuidPattern, t("admin.audit.redacted_identifier")) : "-";

  const pinnedId = appliedFilters.trace_id || appliedFilters.request_id;

  return (
    <div className="inklore-glass-canvas flex-1 flex flex-col h-full min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AdminNotice
        error={exportError ?? loadError ?? filterError ?? null}
        success={exportComplete ? t("admin.audit.export_complete") : null}
        onRetry={exportError == null && loadError != null ? resetToFirstPage : undefined}
        onDismiss={dismissNotice}
      />
      <AdminHeader
        title={t("admin.logs.title")}
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              icon={<Settings2 className="w-3.5 h-3.5" />}
              onClick={openManageModal}
              title={t("admin.logs.manage_title")}
              aria-label={t("admin.logs.manage_title")}
            />
            <Button size="sm" variant="outline" icon={<Download className="w-3.5 h-3.5" />} onClick={openExport}>
              {t("admin.logs.export")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />}
              onClick={resetToFirstPage}
            >
              {t("admin.logs.refresh")}
            </Button>
          </>
        }
      />

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-5">
          <form
            onSubmit={applyFilters}
            className="inklore-glass-card p-3.5 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] space-y-2.5"
          >
            <div className="flex flex-wrap lg:flex-nowrap items-center gap-2">
              <div className="w-44 shrink-0">
                <select
                  value={filterSource}
                  onChange={(e) => setFilterSource(e.target.value as "all" | "project" | "audit")}
                  className="w-full h-8 px-2.5 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                >
                  <option value="all">{t("admin.logs.source_all")}</option>
                  <option value="project">{t("admin.logs.source_project")}</option>
                  <option value="audit">{t("admin.logs.source_audit")}</option>
                </select>
              </div>
              <div className="w-28 shrink-0">
                <select
                  value={filterLevel}
                  onChange={(e) => setFilterLevel(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                >
                  <option value="">{t("admin.project_logs.all_levels")}</option>
                  {["DEBUG", "INFO", "WARN", "ERROR"].map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {levelLabel(lvl)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-28 shrink-0">
                <select
                  value={filterDomain}
                  onChange={(e) => setFilterDomain(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                >
                  <option value="">{t("admin.logs.all_domains")}</option>
                  {DOMAIN_OPTIONS.map((dom) => (
                    <option key={dom} value={dom}>
                      {dom}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-28 shrink-0">
                <select
                  value={filterOutcome}
                  onChange={(e) => setFilterOutcome(e.target.value)}
                  disabled={filterSource === "project"}
                  className="w-full h-8 px-2.5 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer disabled:opacity-50"
                >
                  <option value="">{t("admin.logs.all_outcomes")}</option>
                  {["succeeded", "denied", "failed"].map((o) => (
                    <option key={o} value={o}>
                      {outcomeLabel(o)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex-1 min-w-[160px]">
                <Input
                  value={filterSearch}
                  maxLength={200}
                  onChange={(e) => setFilterSearch(e.target.value)}
                  placeholder={t("admin.logs.filter_search_placeholder")}
                  prefixIcon={<Search className="w-3.5 h-3.5" />}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2">
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
                <div className="w-[168px] shrink-0">
                  <input
                    type="datetime-local"
                    value={filterFrom}
                    onChange={(e) => setFilterFrom(e.target.value)}
                    aria-label={t("admin.audit.filter_from")}
                    className="w-full h-8 px-2 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                  />
                </div>
                <div className="w-[168px] shrink-0">
                  <input
                    type="datetime-local"
                    value={filterTo}
                    onChange={(e) => setFilterTo(e.target.value)}
                    aria-label={t("admin.audit.filter_to")}
                    className="w-full h-8 px-2 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
                  />
                </div>
                <div className="w-32 shrink-0">
                  <select
                    value={filterStatusMin}
                    onChange={(e) => setFilterStatusMin(e.target.value)}
                    disabled={filterSource === "audit"}
                    className="w-full h-8 px-2.5 text-xs rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer disabled:opacity-50"
                  >
                    <option value="">{t("admin.logs.status_all")}</option>
                    <option value="400">{t("admin.logs.status_4xx")}</option>
                    <option value="500">{t("admin.logs.status_5xx")}</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {pinnedId && (
                  <Badge size="sm" variant="warning" className="gap-1.5">
                    <GitCommitHorizontal className="w-3 h-3" />
                    <span className="font-mono">{pinnedId.slice(0, 12)}…</span>
                    <button
                      type="button"
                      onClick={() => {
                        setAppliedFilters((prev) => ({ ...prev, trace_id: undefined, request_id: undefined }));
                        resetToFirstPage();
                      }}
                      className="hover:opacity-75 cursor-pointer"
                      aria-label="Clear pinned trace"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </Badge>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant={appliedFilters.search === "mcp" ? "secondary" : "outline"}
                  onClick={() => {
                    const nextMcp = appliedFilters.search !== "mcp";
                    setFilterSearch(nextMcp ? "mcp" : "");
                    setFilterDomain("");
                    setFilterSource("all");
                    requestSerial.current += 1;
                    setEntries([]);
                    setPageStarts({ scope: "", cursors: [undefined] });
                    setNextCursor(null);
                    setHasMore(false);
                    setSelectedEntry(null);
                    setAppliedFilters(nextMcp ? { search: "mcp" } : {});
                    setRefreshToken((prev) => prev + 1);
                  }}
                >
                  {t("admin.logs.filter_mcp_quick")}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={resetAllFilters}>
                  {t("admin.logs.clear_filters")}
                </Button>
                <Button type="submit" size="sm" variant="primary">
                  {t("admin.project_logs.apply_filters")}
                </Button>
              </div>
            </div>
            {filterError && <p className="text-xs text-[var(--status-danger)]">{filterError}</p>}
          </form>

          {/* Mobile cards (<640px) */}
          <div className="sm:hidden space-y-3" aria-busy={loading}>
            {!hasLoaded && loading ? (
              Array.from({ length: 4 }).map((_, idx) => <SkeletonCard key={idx} showFooter lines={3} />)
            ) : visibleEntries.length === 0 ? (
              <EmptyState
                icon={<FileText className="w-5 h-5 text-[var(--action-primary)]" />}
                title={loading ? t("admin.project_logs.loading") : loadError ? t("admin.project_logs.load_failed") : t("admin.project_logs.empty")}
              />
            ) : (
              visibleEntries.map((entry) => (
                <div
                  key={`${entry.source}:${entry.id}`}
                  className="inklore-glass-card rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-4 space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Badge size="sm" variant={entry.source === "audit" ? "secondary" : "secondary"}>
                        {entry.source === "audit" ? t("admin.logs.badge_audit") : t("admin.logs.badge_project")}
                      </Badge>
                      <Badge size="sm" variant={levelVariant(entry.level)}>
                        {levelLabel(entry.level)}
                      </Badge>
                      {entry.domain && <span className="font-mono text-[11px] text-[var(--text-muted)]">{entry.domain}</span>}
                    </div>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">{formatTime(entry.created_at)}</span>
                  </div>
                  <div className="font-medium text-sm text-[var(--text-primary)] break-words">
                    {actionOrEventLabel(entry)}
                  </div>
                  <div className="text-[var(--text-secondary)] font-mono break-all">
                    {entry.source === "project"
                      ? `${safeOperation(entry.operation, "-")} ${entry.status ?? ""} ${entry.error_code || ""}`
                      : `${resolveActor(entry)} · ${outcomeLabel(entry.outcome)}`}
                  </div>
                  <div className="flex gap-2 pt-1">
                    {(entry.trace_id || entry.request_id) && (
                      <Button
                        size="sm"
                        variant="outline"
                        icon={<GitCommitHorizontal className="w-3.5 h-3.5" />}
                        onClick={() => pinTraceFilter(entry.trace_id || entry.request_id)}
                      >
                        {t("admin.logs.pin_trace")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      icon={<Eye className="w-3.5 h-3.5" />}
                      onClick={() => setSelectedEntry(entry)}
                      className="ml-auto"
                    >
                      {t("admin.logs.view_details")}
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop unified table (>=640px) */}
          <div
            className="inklore-glass-card hidden sm:block rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden"
            aria-busy={loading}
          >
            <div className="overflow-x-auto">
              <table className="admin-table w-full min-w-[920px] text-left text-xs">
                <thead className="sticky top-0 z-10 backdrop-blur-md">
                  <tr>
                    <th scope="col" className="px-4 py-3">{t("admin.logs.col_time")}</th>
                    <th scope="col" className="px-4 py-3">{t("admin.logs.col_source_level")}</th>
                    <th scope="col" className="px-4 py-3">{t("admin.logs.col_event")}</th>
                    <th scope="col" className="px-4 py-3">{t("admin.logs.col_summary")}</th>
                    <th scope="col" className="px-4 py-3 !text-right">{t("admin.logs.col_trace")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                  {!hasLoaded && loading ? (
                    <SkeletonTableRows rows={6} columns={5} />
                  ) : (
                    <>
                      {visibleEntries.map((entry) => (
                        <tr
                          key={`${entry.source}:${entry.id}`}
                          onClick={() => setSelectedEntry(entry)}
                          className="hover:bg-[var(--table-row-hover)] transition-colors duration-150 cursor-pointer align-top"
                        >
                          <td className="px-4 py-3 whitespace-nowrap text-[var(--text-secondary)] font-mono">
                            {formatTime(entry.created_at)}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <Badge size="sm" variant="secondary">
                                {entry.source === "audit" ? (
                                  <span className="inline-flex items-center gap-1">
                                    <ShieldCheck className="w-3 h-3 text-[var(--action-primary)]" />
                                    {t("admin.logs.badge_audit")}
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1">
                                    <Terminal className="w-3 h-3 text-[var(--text-secondary)]" />
                                    {t("admin.logs.badge_project")}
                                  </span>
                                )}
                              </Badge>
                              <Badge size="sm" variant={levelVariant(entry.level)}>
                                {levelLabel(entry.level)}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-4 py-3 max-w-[260px]">
                            <div className="font-medium text-[var(--text-primary)] break-words">
                              {actionOrEventLabel(entry)}
                            </div>
                            {entry.domain && (
                              <div className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                                {entry.domain}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 max-w-[340px]">
                            {entry.source === "project" ? (
                              <div className="space-y-0.5 font-mono">
                                <div className="text-[var(--text-primary)] break-all">
                                  {safeOperation(entry.operation, t("admin.project_logs.not_available"))}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                                  {entry.status != null && <span>HTTP {entry.status}</span>}
                                  {entry.duration_ms != null && (
                                    <span>{t("admin.project_logs.duration_value", entry.duration_ms)}</span>
                                  )}
                                  {entry.error_code && entry.error_code !== "none" && (
                                    <span className="text-[var(--status-danger)] font-semibold">
                                      {safeCode(entry.error_code, entry.error_code)}
                                    </span>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[var(--text-primary)]">{safeValue(resolveActor(entry))}</span>
                                  <Badge size="sm" variant={outcomeVariant(entry.outcome)}>
                                    {outcomeLabel(entry.outcome)}
                                  </Badge>
                                </div>
                                {entry.safe_changes?.length > 0 && (
                                  <div className="text-[11px] text-[var(--text-muted)] font-mono">
                                    {t("admin.logs.changes_count", entry.safe_changes.length)}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {(entry.trace_id || entry.request_id) && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon={<GitCommitHorizontal className="w-3.5 h-3.5" />}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    pinTraceFilter(entry.trace_id || entry.request_id);
                                  }}
                                  title={entry.trace_id || entry.request_id}
                                >
                                  <span className="font-mono text-[11px]">
                                    {(entry.trace_id || entry.request_id).slice(0, 8)}
                                  </span>
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                icon={<Eye className="w-3.5 h-3.5" />}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setSelectedEntry(entry);
                                }}
                              >
                                {t("admin.logs.view_details")}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {visibleEntries.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-6 py-20 text-center text-[var(--text-muted)]">
                            {loading
                              ? t("admin.project_logs.loading")
                              : loadError
                              ? t("admin.project_logs.load_failed")
                              : t("admin.project_logs.empty")}
                          </td>
                        </tr>
                      )}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <UnifiedPagination
          page={visiblePages.length}
          pageSize={pageSize}
          onPageSizeChange={changePageSize}
          pageSizeOptions={[10, 20, 50, 100]}
          hasMore={canContinue && !!nextCursor}
          hasPrev={visiblePages.length > 1}
          loading={loading}
          onPrevPage={() =>
            void loadPage(
              visiblePages[visiblePages.length - 2],
              visiblePages.slice(0, -1),
              appliedFilters,
              pageSize,
              scopeKey
            )
          }
          onNextPage={() =>
            nextCursor &&
            void loadPage(nextCursor, [...visiblePages, nextCursor], appliedFilters, pageSize, scopeKey)
          }
          className="px-5 sm:px-6 border-t border-[var(--border-subtle)] bg-[var(--glass-header-bg,var(--bg-surface))] backdrop-blur-xl shrink-0 mt-auto transition-colors"
        />
      </div>

      {/* Export Modal */}
      <Modal
        open={exportOpen}
        onClose={() => {
          if (!exporting) setExportOpen(false);
        }}
        title={
          <span className="flex items-center gap-2">
            <Download className="w-5 h-5 text-[var(--action-primary)]" />
            {t("admin.logs.export_title")}
          </span>
        }
        maxWidth="lg"
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" disabled={exporting} onClick={() => setExportOpen(false)}>
              {t("admin.audit.btn_close")}
            </Button>
            <Button size="sm" variant="primary" loading={exporting} onClick={() => void runExport()}>
              {t("admin.logs.export")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 text-sm">
          <p className="text-[var(--text-secondary)]">{t("admin.logs.export_description")}</p>
          <p className="text-xs text-[var(--text-muted)]">{t("admin.audit.export_limit_hint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-[var(--text-secondary)]">
              <span>{t("admin.audit.filter_from")} · CST</span>
              <input
                type="datetime-local"
                value={exportFrom}
                onChange={(e) => setExportFrom(e.target.value)}
                disabled={exporting}
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
              />
            </label>
            <label className="space-y-1 text-[var(--text-secondary)]">
              <span>{t("admin.audit.filter_to")} · CST</span>
              <input
                type="datetime-local"
                value={exportTo}
                onChange={(e) => setExportTo(e.target.value)}
                disabled={exporting}
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
              />
            </label>
          </div>
          {exportRangeError && (
            <p role="alert" className="text-[var(--status-danger)]">
              {exportRangeError}
            </p>
          )}
        </div>
      </Modal>

      {/* Detail Modal */}
      <Modal
        open={!!selectedEntry}
        onClose={() => setSelectedEntry(null)}
        maxWidth="2xl"
        title={
          <span className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-[var(--action-primary)]" />
            <span>{t("admin.audit.detail_title")}</span>
          </span>
        }
        subtitle={
          selectedEntry ? `${actionOrEventLabel(selectedEntry)} · ${formatTime(selectedEntry.created_at)}` : undefined
        }
        footer={
          <div className="flex items-center justify-between gap-2 w-full">
            {selectedEntry && (
              <div className="flex items-center gap-2">
                <CopyButton text={JSON.stringify(selectedEntry, null, 2)} size="sm" variant="outline" />
                {(selectedEntry.trace_id || selectedEntry.request_id) && (
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<GitCommitHorizontal className="w-3.5 h-3.5" />}
                    onClick={() => {
                      const id = selectedEntry.trace_id || selectedEntry.request_id;
                      setSelectedEntry(null);
                      pinTraceFilter(id);
                    }}
                  >
                    {t("admin.logs.pin_trace")}
                  </Button>
                )}
              </div>
            )}
            <Button size="sm" variant="primary" onClick={() => setSelectedEntry(null)} className="ml-auto">
              {t("admin.audit.btn_close")}
            </Button>
          </div>
        }
      >
        {selectedEntry && (
          <div className="space-y-5 text-sm">
            <div className="rounded-xl bg-[var(--bg-subtle)] p-4 border border-[var(--border-decorative)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-primary)]">{actionOrEventLabel(selectedEntry)}</span>
                <div className="flex items-center gap-1.5">
                  <Badge size="sm" variant="secondary">
                    {selectedEntry.source === "audit" ? t("admin.logs.badge_audit") : t("admin.logs.badge_project")}
                  </Badge>
                  <Badge size="sm" variant={levelVariant(selectedEntry.level)}>
                    {levelLabel(selectedEntry.level)}
                  </Badge>
                  {selectedEntry.outcome && (
                    <Badge size="sm" variant={outcomeVariant(selectedEntry.outcome)}>
                      {outcomeLabel(selectedEntry.outcome)}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs pt-2 border-t border-[var(--border-subtle)]">
                <div>
                  <span className="block text-[11px] text-[var(--text-muted)]">{t("admin.logs.col_time")}</span>
                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                    {formatTime(selectedEntry.created_at)}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[var(--text-muted)]">Domain</span>
                  <span className="font-mono text-[var(--text-secondary)]">{selectedEntry.domain || "-"}</span>
                </div>
                {selectedEntry.source === "project" ? (
                  <>
                    <div>
                      <span className="block text-[11px] text-[var(--text-muted)]">{t("admin.project_logs.col_operation")}</span>
                      <span className="font-mono text-[var(--text-primary)] break-all">{selectedEntry.operation || "-"}</span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-[var(--text-muted)]">{t("admin.project_logs.col_status")}</span>
                      <span className="font-mono text-[var(--text-secondary)]">
                        {selectedEntry.status ?? "-"} {selectedEntry.error_code ? `(${selectedEntry.error_code})` : ""}
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <span className="block text-[11px] text-[var(--text-muted)]">{t("admin.audit.detail_actor")}</span>
                      <span className="font-medium text-[var(--text-primary)]">{resolveActor(selectedEntry)}</span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-[var(--text-muted)]">{t("admin.audit.detail_audience")}</span>
                      <span className="font-mono text-[var(--text-secondary)]">{selectedEntry.audience || "-"}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-subtle)]">
              {[
                [t("admin.audit.detail_id"), selectedEntry.id],
                [t("admin.audit.detail_trace"), selectedEntry.trace_id],
                [t("admin.audit.detail_request"), selectedEntry.request_id],
                [t("admin.audit.detail_resource"), selectedEntry.resource_id],
                [t("admin.audit.detail_time_utc"), selectedEntry.created_at],
              ]
                .filter(([, val]) => !!val)
                .map(([label, val]) => (
                  <div key={String(label)} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <span className="block text-[11px] text-[var(--text-muted)]">{label}</span>
                      <code className="block break-all select-all text-xs font-mono text-[var(--text-primary)]">
                        {val}
                      </code>
                    </div>
                    <CopyButton text={val || ""} size="icon" variant="ghost" className="h-8 w-8 shrink-0" />
                  </div>
                ))}
            </div>

            {selectedEntry.source === "audit" && (
              <div className="space-y-2">
                <h4 className="font-semibold text-xs text-[var(--text-secondary)]">
                  {t("admin.audit.detail_safe_changes")}{" "}
                  <span className="text-[var(--text-muted)] font-normal tabular-nums">
                    ({selectedEntry.safe_changes?.length || 0})
                  </span>
                </h4>
                {!selectedEntry.safe_changes?.length ? (
                  <div className="rounded-xl bg-[var(--bg-subtle)] p-4 text-xs text-[var(--text-muted)]">
                    {t("admin.audit.detail_no_changes")}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-[var(--border-decorative)]">
                    <table className="w-full min-w-[430px] text-left text-xs">
                      <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        <tr>
                          <th scope="col" className="p-3">{t("admin.audit.detail_change_field")}</th>
                          <th scope="col" className="p-3">{t("admin.audit.detail_change_before")}</th>
                          <th scope="col" className="p-3">{t("admin.audit.detail_change_after")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-decorative)]">
                        {selectedEntry.safe_changes.map((change, idx) => (
                          <tr key={idx}>
                            <td className="p-3 text-[var(--text-primary)] font-mono">{safeValue(change.field)}</td>
                            <td className="p-3 text-[var(--text-secondary)] font-mono break-all">{safeValue(change.before)}</td>
                            <td className="p-3 text-[var(--text-secondary)] font-mono break-all">{safeValue(change.after)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-semibold text-xs text-[var(--text-secondary)]">JSON</h4>
                <CopyButton text={JSON.stringify(selectedEntry, null, 2)} size="sm" variant="ghost" />
              </div>
              <pre className="p-4 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] text-xs font-mono text-[var(--text-primary)] overflow-x-auto leading-relaxed max-h-72 tabular-nums">
                {JSON.stringify(selectedEntry, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </Modal>

      {/* Log Settings (Hot Config) & Purge Modal */}
      <Modal
        open={manageOpen}
        onClose={() => !settingsSaving && !purging && setManageOpen(false)}
        maxWidth="lg"
        title={
          <span className="flex items-center gap-2">
            <Settings2 className="w-4 h-4 text-[var(--action-primary)]" />
            <span>{t("admin.logs.manage_title")}</span>
          </span>
        }
        subtitle={t("admin.logs.manage_subtitle")}
      >
        <div className="space-y-5 text-sm">
          {manageError && (
            <p role="alert" className="text-xs px-3 py-2 rounded-lg bg-[var(--status-danger)]/10 text-[var(--status-danger)]">
              {manageError}
            </p>
          )}

          {/* Hot Configuration */}
          <form onSubmit={(e) => void saveLogSettings(e)} className="space-y-3 p-4 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)]">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-semibold text-sm text-[var(--text-primary)]">{t("admin.logs.settings_section")}</h4>
              <span className="text-xs text-[var(--text-muted)]">{t("admin.logs.settings_hot_hint")}</span>
            </div>

            {settingsLoading ? (
              <p className="text-xs text-[var(--text-muted)] py-2">{t("admin.project_logs.loading")}</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                    <span>{t("admin.logs.log_level_label")}</span>
                    <select
                      value={draftLogLevel}
                      onChange={(e) => setDraftLogLevel(e.target.value as "DEBUG" | "INFO" | "WARN" | "ERROR")}
                      disabled={settingsSaving}
                      className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                    >
                      {(["DEBUG", "INFO", "WARN", "ERROR"] as const).map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {lvl} ({levelLabel(lvl)})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                    <span>{t("admin.logs.retention_days_label")}</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={draftRetentionDays}
                      onChange={(e) => setDraftRetentionDays(Number(e.target.value))}
                      disabled={settingsSaving}
                      className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={draftProjectLogsEnabled}
                    onChange={(e) => setDraftProjectLogsEnabled(e.target.checked)}
                    disabled={settingsSaving}
                    className="rounded border-[var(--border-control)] accent-[var(--action-primary)]"
                  />
                  <span>{t("admin.logs.project_logs_enabled_label")}</span>
                </label>

                <div className="flex justify-end pt-1">
                  <Button type="submit" size="sm" variant="primary" loading={settingsSaving} disabled={!logSettings}>
                    {t("admin.logs.save_settings")}
                  </Button>
                </div>
              </>
            )}
          </form>

          {/* Purge Runtime Logs */}
          <div className="space-y-3 p-4 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)]">
            <div className="space-y-1">
              <h4 className="font-semibold text-sm text-[var(--text-primary)]">{t("admin.logs.purge_section")}</h4>
              <p className="text-xs text-[var(--text-muted)]">{t("admin.logs.purge_audit_note")}</p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                <span>{t("admin.logs.purge_mode_label")}</span>
                <select
                  value={purgeMode}
                  onChange={(e) => {
                    setPurgeMode(e.target.value as "older_than_days" | "before" | "all");
                    setConfirmPurge(false);
                  }}
                  disabled={purging}
                  className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                >
                  <option value="older_than_days">{t("admin.logs.purge_mode_days")}</option>
                  <option value="before">{t("admin.logs.purge_mode_before")}</option>
                  <option value="all">{t("admin.logs.purge_mode_all")}</option>
                </select>
              </label>

              {purgeMode === "older_than_days" && (
                <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                  <span>{t("admin.logs.purge_days_label")}</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={purgeDays}
                    onChange={(e) => setPurgeDays(Number(e.target.value))}
                    disabled={purging}
                    className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                  />
                </label>
              )}

              {purgeMode === "before" && (
                <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                  <span>{t("admin.logs.purge_before_label")}</span>
                  <input
                    type="datetime-local"
                    value={purgeBefore}
                    onChange={(e) => setPurgeBefore(e.target.value)}
                    disabled={purging}
                    className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                  />
                </label>
              )}

              <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                <span>{t("admin.project_logs.all_levels")}</span>
                <select
                  value={purgeLevel}
                  onChange={(e) => setPurgeLevel(e.target.value)}
                  disabled={purging}
                  className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                >
                  <option value="">{t("admin.project_logs.all_levels")}</option>
                  {["DEBUG", "INFO", "WARN", "ERROR"].map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {levelLabel(lvl)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-xs text-[var(--text-secondary)]">
                <span>{t("admin.logs.all_domains")}</span>
                <select
                  value={purgeDomain}
                  onChange={(e) => setPurgeDomain(e.target.value)}
                  disabled={purging}
                  className="w-full h-9 px-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)]"
                >
                  <option value="">{t("admin.logs.all_domains")}</option>
                  {DOMAIN_OPTIONS.map((dom) => (
                    <option key={dom} value={dom}>
                      {dom}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              {confirmPurge ? (
                <>
                  <span className="text-xs text-[var(--status-danger)]">{t("admin.logs.purge_confirm")}</span>
                  <Button type="button" size="sm" variant="ghost" disabled={purging} onClick={() => setConfirmPurge(false)}>
                    {t("admin.audit.btn_close")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    loading={purging}
                    icon={<Trash2 className="w-3.5 h-3.5" />}
                    onClick={() => void executePurgeLogs()}
                  >
                    {t("admin.logs.purge_action")}
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  icon={<Trash2 className="w-3.5 h-3.5 text-[var(--status-danger)]" />}
                  onClick={() => setConfirmPurge(true)}
                >
                  {t("admin.logs.purge_action")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
