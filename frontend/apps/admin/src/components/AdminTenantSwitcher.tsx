/**
 * @inklore/admin-console - 顶栏悬浮胶囊租户切换器
 * 仅展示与切换来自真实 /v1/platform/tenants API 的租户，无任何伪造数据。
 */

import { useEffect, useRef, useState } from "react";
import { Building2, Check, ChevronDown, Loader2 } from "lucide-react";
import { PlatformTenantSummary } from "@inklore/contracts";
import { usePopoverPresence, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { fetchAdminTenants } from "../api/adminApi";
import { useAdminSession } from "../context/AdminSessionContext";

export function AdminTenantSwitcher() {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated, snapshot, switchTenant } = useAdminSession();

  const [open, setOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [tenantNames, setTenantNames] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popover = usePopoverPresence(open);

  const currentTenantId = snapshot.principal?.tenant_id || "";
  const isSuperAdmin = Boolean(snapshot.principal?.global_roles?.includes("super_admin"));

  useEffect(() => {
    setLoaded(false);
    if (!isAuthenticated || !isSuperAdmin) {
      setTenants([]);
    }
  }, [snapshot.sessionEpoch, isAuthenticated, isSuperAdmin]);

  useEffect(() => {
    if (!open || loaded || !isAuthenticated || !isSuperAdmin) return;
    let active = true;
    setLoadingList(true);
    fetchAdminTenants()
      .then((list) => {
        if (!active) return;
        setTenants(list);
        setTenantNames((prev) => {
          const next = { ...prev };
          for (const item of list) {
            if (item.id && item.name) next[item.id] = item.name;
          }
          return next;
        });
        setLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        toast.error(t("admin.sidebar.tenant_switch_failed"));
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => {
      active = false;
    };
  }, [open, loaded, isAuthenticated, isSuperAdmin, toast, t]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  if (!isAuthenticated || !currentTenantId || !isSuperAdmin) {
    return null;
  }

  const activeTenant = tenants.find((item) => item.id === currentTenantId);
  const resolvedName = activeTenant?.name || tenantNames[currentTenantId];
  const displayLabel = resolvedName || `${currentTenantId.slice(0, 8)}…`;

  const handleSelectTenant = async (tenant: PlatformTenantSummary) => {
    if (tenant.id === currentTenantId || switchingId) {
      setOpen(false);
      return;
    }
    setSwitchingId(tenant.id);
    try {
      await switchTenant(tenant.id);
      if (tenant.name) {
        setTenantNames((prev) => ({ ...prev, [tenant.id]: tenant.name }));
      }
      setOpen(false);
    } catch {
      toast.error(t("admin.sidebar.tenant_switch_failed"));
    } finally {
      setSwitchingId(null);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("admin.sidebar.tenant_scope")}
        title={`${t("admin.sidebar.tenant_scope")}: ${resolvedName || currentTenantId}`}
        className={`inline-flex items-center gap-1.5 h-8.5 px-2.5 rounded-xl bg-[var(--bg-subtle)] border text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
          open
            ? "border-[var(--action-primary)]/45 text-[var(--text-primary)]"
            : "border-[var(--border-decorative)] hover:border-[var(--border-control)]"
        }`}
      >
        <Building2 className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
        <span className="hidden md:inline max-w-[112px] truncate font-mono tabular-nums">
          {displayLabel}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-200 shrink-0 ${
            open ? "rotate-180 text-[var(--text-primary)]" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {popover.rendered && (
        <div
          role="listbox"
          data-state={popover.state}
          aria-label={t("admin.sidebar.tenant_scope")}
          className="inklore-glass-popover inklore-popover inklore-popover-top-right absolute right-0 mt-2 w-60 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_24px_56px_-12px_rgba(0,0,0,0.45)] p-2 z-50 text-xs space-y-1"
        >
          <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
            {t("admin.sidebar.tenant_scope")}
          </div>

          {loadingList ? (
            <div className="py-4 flex items-center justify-center text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
          ) : tenants.length === 0 ? (
            <div className="px-2.5 py-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-primary)] font-mono truncate">
              {currentTenantId}
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-0.5 pt-0.5">
              {tenants.map((tenant) => {
                const selected = tenant.id === currentTenantId;
                const busy = switchingId === tenant.id;
                return (
                  <button
                    key={tenant.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={Boolean(switchingId)}
                    onClick={() => void handleSelectTenant(tenant)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left transition-all duration-150 cursor-pointer ${
                      selected
                        ? "bg-[var(--action-primary)]/12 text-[var(--text-primary)] font-semibold border border-[var(--action-primary)]/28"
                        : "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{tenant.name}</div>
                      <div className="text-[10px] font-mono tabular-nums text-[var(--text-muted)] truncate">
                        {tenant.id}
                      </div>
                    </div>
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--action-primary)] shrink-0" />
                    ) : (
                      selected && <Check className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
