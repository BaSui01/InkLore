/**
 * @inklore/admin-console - 顶部导航栏右上角用户菜单（下拉退出 / 登录）
 */

import { useEffect, useRef, useState } from "react";
import { ChevronDown, LogIn, LogOut, ShieldCheck } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { usePopoverPresence } from "@inklore/ui";
import { useAdminSession } from "../context/AdminSessionContext";

export function AdminUserMenu() {
  const { t } = useTranslation();
  const { isAuthenticated, snapshot, logout, setLoginModalOpen } = useAdminSession();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popover = usePopoverPresence(open);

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

  if (!isAuthenticated) {
    return (
      <button
        type="button"
        onClick={() => setLoginModalOpen(true)}
        className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-[var(--action-primary)] text-[var(--action-on-primary)] text-xs font-medium hover:opacity-90 transition-all active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        title={t("admin.sidebar.login_btn")}
        aria-label={t("admin.sidebar.login_btn")}
      >
        <LogIn className="w-3.5 h-3.5 shrink-0" />
        <span>{t("admin.sidebar.login_btn")}</span>
      </button>
    );
  }

  const displayName =
    snapshot.principal?.display_name ||
    snapshot.principal?.user_id ||
    t("admin.sidebar.session_authenticated");
  const avatarInitial = Array.from(displayName)[0]?.toUpperCase() || "A";
  const secondaryText =
    snapshot.principal?.user_id && snapshot.principal.user_id !== displayName
      ? snapshot.principal.user_id
      : t("admin.sidebar.session_authenticated");
  const isSuperAdmin = Boolean(snapshot.principal?.global_roles?.includes("super_admin"));

  const handleLogout = async () => {
    if (leaving) return;
    setLeaving(true);
    setOpen(false);
    try {
      await logout();
    } finally {
      setLeaving(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={displayName}
        title={displayName}
        className={`inline-flex items-center gap-2 h-8 pl-1.5 pr-2 rounded-lg bg-[var(--bg-paper)] border text-xs font-medium text-[var(--text-primary)] transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-fluid)] active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
          open
            ? "border-[var(--action-primary)]/45 bg-[var(--bg-subtle)]/75"
            : "border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]/60"
        }`}
      >
        <span className="relative w-5 h-5 rounded-full bg-[var(--action-primary)]/14 text-[var(--action-primary)] text-[10px] font-bold flex items-center justify-center shrink-0">
          {avatarInitial}
          <span
            className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--status-success)] ring-2 ring-[var(--bg-paper)]"
            aria-hidden="true"
          />
        </span>
        <span className="hidden sm:inline max-w-[120px] truncate">{displayName}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform duration-200 ease-[var(--ease-fluid)] shrink-0 ${
            open ? "rotate-180 text-[var(--text-primary)]" : "text-[var(--text-muted)]"
          }`}
          aria-hidden="true"
        />
      </button>

      {popover.rendered && (
        <div
          role="menu"
          data-state={popover.state}
          aria-label={displayName}
          className="inklore-glass-popover inklore-popover inklore-popover-top-right absolute right-0 mt-2 w-60 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_24px_56px_-12px_rgba(15,22,18,0.28)] p-2 z-50 text-xs"
        >
          <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-subtle)]">
            <span className="w-8 h-8 rounded-full bg-[var(--action-primary)]/14 text-[var(--action-primary)] text-xs font-bold flex items-center justify-center shrink-0">
              {avatarInitial}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold text-[var(--text-primary)] truncate">
                  {displayName}
                </span>
                {isSuperAdmin && (
                  <ShieldCheck
                    className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0"
                    aria-hidden="true"
                  />
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success)] shrink-0" />
                <span className="truncate">{secondaryText}</span>
              </div>
            </div>
          </div>

          <div className="my-1.5 border-t border-[var(--border-subtle)]" />

          <button
            type="button"
            role="menuitem"
            disabled={leaving}
            onClick={() => void handleLogout()}
            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 disabled:opacity-50 transition-[background-color,color,transform] duration-150 active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{t("admin.sidebar.logout_btn")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
