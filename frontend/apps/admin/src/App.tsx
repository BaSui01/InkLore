/**
 * @inklore/admin-console - 系统治理端主入口
 * 严格遵循 Dual-App Strict Isolation 与 Zero Hardcoding Contract
 * 全面接入纯净国际化体系、统一 AppShell 与 HTML5 History API 路径路由 (无 # 号)
 */

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Activity,
  Bot,
  Cpu,
  Feather,
  Globe,
  Layers,
  LogIn,
  LogOut,
  Mail,
  Moon,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
} from "lucide-react";
import {
  AppShell,
  type AppNavItem,
  CommandPalette,
  type CommandPaletteItem,
  ThemeProvider,
  isImeComposing,
  useAppShell,
  useTheme,
} from "@inklore/ui";
import { I18nProvider, useTranslation, LoadingSpinner } from "@inklore/i18n";
import { AdminSessionProvider, useAdminSession } from "./context/AdminSessionContext";
import { AdminShellProvider, useAdminShell } from "./components/AdminShellContext";
import { ThemeAppearancePopover } from "./components/ThemeAppearancePopover";
import { AdminLoginRoute } from "./routes/AdminLoginRoute";
import { LlmDashboardRoute } from "./routes/LlmDashboardRoute";
import { ChannelsRoute } from "./routes/ChannelsRoute";
import { ModelConfigRoute } from "./routes/ModelConfigRoute";
import { AgentGovernanceRoute } from "./routes/AgentGovernanceRoute";
import { LogsCenterRoute } from "./routes/LogsCenterRoute";
import { MailSettingsRoute } from "./routes/MailSettingsRoute";
import { UserManagementRoute } from "./routes/UserManagementRoute";
import {
  AdminView,
  AdminAuthView,
  AnyAdminView,
  VALID_ADMIN_VIEWS,
  AUTH_ADMIN_VIEWS,
  readAdminLocation,
  navigateAdmin,
  subscribeAdminLocation,
  normalizeAdminLocation,
} from "./navigation";

function AdminSidebarFooter() {
  const { t, locale, setLocale } = useTranslation();
  const { mode, setMode, surface, setSurface } = useTheme();
  const { isAuthenticated, snapshot, logout, setLoginModalOpen } = useAdminSession();
  const { collapsed, mobileNavOpen } = useAppShell();

  const isCompact = collapsed && !mobileNavOpen;
  const toggleLanguage = () => setLocale(locale.startsWith("zh") ? "en-US" : "zh-CN");
  const toggleTheme = () => setMode(mode === "dark" ? "light" : "dark");

  const displayName =
    snapshot.principal?.display_name ||
    snapshot.principal?.user_id ||
    t("admin.sidebar.session_authenticated");
  const avatarInitial = Array.from(displayName)[0]?.toUpperCase() || "A";
  const themeLabel = mode === "dark" ? t("auth.theme_light") : t("auth.theme_dark");
  const compactThemeText =
    mode === "dark"
      ? locale.startsWith("zh")
        ? "浅色"
        : "Light"
      : locale.startsWith("zh")
      ? "深色"
      : "Dark";

  if (isCompact) {
    return (
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={toggleTheme}
          className="p-2 rounded-lg bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] transition-colors cursor-pointer w-full flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          title={themeLabel}
          aria-label={themeLabel}
        >
          {mode === "dark" ? (
            <Moon className="w-3.5 h-3.5 text-[var(--action-primary)]" />
          ) : (
            <Sun className="w-3.5 h-3.5 text-[var(--status-warning)]" />
          )}
        </button>
        <button
          type="button"
          onClick={toggleLanguage}
          className="p-2 rounded-lg bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] transition-colors cursor-pointer w-full flex items-center justify-center font-mono text-[10px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          title={t("admin.sidebar.lang_switch")}
          aria-label={t("admin.sidebar.lang_switch")}
        >
          {locale.startsWith("zh") ? "EN" : "中"}
        </button>
        {isAuthenticated ? (
          <button
            type="button"
            onClick={() => logout()}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 transition-colors cursor-pointer w-full flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            title={t("admin.sidebar.logout_btn")}
            aria-label={t("admin.sidebar.logout_btn")}
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setLoginModalOpen(true)}
            className="p-2 rounded-lg text-[var(--action-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer w-full flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            title={t("admin.sidebar.login_btn")}
            aria-label={t("admin.sidebar.login_btn")}
          >
            <LogIn className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={toggleTheme}
          className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] text-xs font-medium transition-colors cursor-pointer min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          title={themeLabel}
          aria-label={themeLabel}
        >
          {mode === "dark" ? (
            <Moon className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
          ) : (
            <Sun className="w-3.5 h-3.5 text-[var(--status-warning)] shrink-0" />
          )}
          <span className="truncate">{compactThemeText}</span>
        </button>

        <button
          type="button"
          onClick={toggleLanguage}
          className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          title={t("admin.sidebar.lang_switch")}
          aria-label={t("admin.sidebar.lang_switch")}
        >
          <Globe className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span className="font-mono">{locale.startsWith("zh") ? "EN" : "中"}</span>
        </button>
      </div>

      <div className="px-2.5 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-full bg-[var(--action-primary)]/14 text-[var(--action-primary)] text-[11px] font-bold flex items-center justify-center shrink-0">
            {avatarInitial}
          </span>
          <div className="min-w-0">
            <div className="text-xs text-[var(--text-primary)] truncate font-medium leading-tight">
              {isAuthenticated ? displayName : t("admin.sidebar.session_anonymous")}
            </div>
            <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)] leading-tight mt-0.5">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isAuthenticated ? "bg-[var(--status-success)]" : "bg-[var(--status-warning)]"
                }`}
              />
              <span>
                {isAuthenticated
                  ? t("admin.sidebar.session_authenticated")
                  : t("admin.sidebar.session_anonymous")}
              </span>
            </div>
          </div>
        </div>
        {isAuthenticated ? (
          <button
            type="button"
            onClick={() => logout()}
            className="text-[var(--text-muted)] hover:text-[var(--status-danger)] transition-colors p-1.5 rounded-lg hover:bg-[var(--status-danger)]/10 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            title={t("admin.sidebar.logout_btn")}
            aria-label={t("admin.sidebar.logout_btn")}
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setLoginModalOpen(true)}
            className="text-[var(--action-primary)] hover:opacity-80 transition-colors flex items-center gap-1 text-xs font-semibold cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            title={t("admin.sidebar.login_btn")}
            aria-label={t("admin.sidebar.login_btn")}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>{t("admin.sidebar.login_btn")}</span>
          </button>
        )}
      </div>
    </>
  );
}

function AdminAuthenticatedShell({
  currentView,
  onNavigate,
}: {
  currentView: AdminView;
  onNavigate: (view: AdminView) => void;
}) {
  const { t, locale, setLocale } = useTranslation();
  const { mode, setMode, surface, setSurface } = useTheme();
  const { snapshot } = useAdminSession();
  const { setHeaderLeftEl, setHeaderActionsEl } = useAdminShell();
  const [cmdOpen, setCmdOpen] = useState(false);

  const isSuperAdmin = Boolean(snapshot.principal?.global_roles?.includes("super_admin"));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const navItems = useMemo<AppNavItem[]>(() => {
    const base: AppNavItem[] = [
      { id: "dashboard", label: t("admin.sidebar.nav_dashboard"), icon: <Activity className="w-4 h-4" /> },
      { id: "channels", label: t("admin.sidebar.nav_channels"), icon: <Layers className="w-4 h-4" /> },
      { id: "models", label: t("admin.sidebar.nav_models"), icon: <Cpu className="w-4 h-4" /> },
      { id: "users", label: t("admin.sidebar.nav_users"), icon: <Users className="w-4 h-4" /> },
      { id: "agents", label: t("admin.sidebar.nav_agents"), icon: <Bot className="w-4 h-4" /> },
      { id: "logs", label: t("admin.sidebar.nav_logs"), icon: <ShieldCheck className="w-4 h-4" /> },
    ];
    if (isSuperAdmin) {
      base.push({ id: "mail-settings", label: t("mail.title"), icon: <Mail className="w-4 h-4" /> });
    }
    return base;
  }, [t, isSuperAdmin]);

  return (
    <AppShell
      audience="admin"
      storageKeyPrefix="inklore_admin"
      reorderable={true}
      navItems={navItems}
      activeNavId={currentView}
      onSelectNav={(id) => onNavigate(id as AdminView)}
      brandTitle={
        <span className="inklore-brand-serif font-bold tracking-[0.08em]">
          {t("admin.sidebar.brand")}
        </span>
      }
      brandSubtitle={t("admin.sidebar.brand_subtitle")}
      brandIcon={
        <span className="w-8 h-8 rounded-[4px_12px_4px_12px] bg-[var(--text-primary)] flex items-center justify-center text-[var(--bg-paper)] shadow-xs">
          <Feather className="w-4 h-4" strokeWidth={1.6} />
        </span>
      }
      onBrandClick={() => onNavigate("dashboard")}
      navSectionTitle={t("admin.sidebar.section_title")}
      headerTitle={
        <div ref={setHeaderLeftEl} className="flex items-center gap-2.5 min-w-0 flex-wrap" />
      }
      headerActions={
        <div className="flex items-center gap-2 flex-wrap">
          <div ref={setHeaderActionsEl} className="flex items-center gap-2 flex-wrap" />
          <ThemeAppearancePopover />
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="hidden sm:inline-flex items-center gap-2 h-8 px-2.5 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-decorative)] text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-control)] transition-colors cursor-pointer"
            aria-label="Command Palette"
          >
            <Search className="w-3.5 h-3.5" />
            <kbd className="inklore-kbd">Ctrl K</kbd>
          </button>
        </div>
      }
      sidebarFooter={<AdminSidebarFooter />}
      mainClassName="flex-1 min-w-0 flex flex-col"
    >
      <div
        key={`${snapshot.principal?.tenant_id || "anonymous"}:${currentView}`}
        className="inklore-route-enter inklore-glass-canvas flex-1 flex flex-col min-w-0 min-h-0 bg-[var(--bg-canvas)]"
      >
        {currentView === "dashboard" && <LlmDashboardRoute />}
        {currentView === "channels" && <ChannelsRoute />}
        {currentView === "models" && <ModelConfigRoute />}
        {currentView === "users" && <UserManagementRoute />}
        {currentView === "agents" && <AgentGovernanceRoute />}
        {currentView === "logs" && <LogsCenterRoute />}
        {currentView === "mail-settings" && <MailSettingsRoute />}
      </div>
      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        items={[
          ...navItems.map(
            (item): CommandPaletteItem => ({
              id: `nav-${item.id}`,
              group: "治理控制台",
              label: item.label,
              icon: item.icon,
              onSelect: () => onNavigate(item.id as AdminView),
            })
          ),
          {
            id: "toggle-theme",
            group: "外观与偏好",
            label: mode === "dark" ? t("auth.theme_light") : t("auth.theme_dark"),
            icon: mode === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />,
            onSelect: () => setMode(mode === "dark" ? "light" : "dark"),
          },
          {
            id: "toggle-surface",
            group: "外观与偏好",
            label: t("admin.appearance.cmd_toggle_surface"),
            icon: <Sparkles className="w-4 h-4" />,
            onSelect: () => setSurface(surface === "glass" ? "solid" : "glass"),
          },
          {
            id: "toggle-lang",
            group: "外观与偏好",
            label: locale.startsWith("zh") ? "Switch to English" : "切换为简体中文",
            icon: <Globe className="w-4 h-4" />,
            onSelect: () => setLocale(locale.startsWith("zh") ? "en-US" : "zh-CN"),
          },
        ]}
      />
    </AppShell>
  );
}

function AdminRouter() {
  const { t } = useTranslation();
  const { isAuthenticated, snapshot } = useAdminSession();
  const [currentView, setCurrentView] = useState<AnyAdminView>(() => readAdminLocation().view);
  const [returnToView, setReturnToView] = useState<AdminView | undefined>(() => readAdminLocation().returnTo);

  useEffect(() => {
    const handleLocationChange = () => {
      const loc = readAdminLocation();
      setCurrentView(loc.view);
      if (loc.returnTo) {
        setReturnToView(loc.returnTo);
      } else if (!AUTH_ADMIN_VIEWS.includes(loc.view as AdminAuthView)) {
        setReturnToView(undefined);
      }
    };

    return subscribeAdminLocation(handleLocationChange);
  }, []);

  const navigateTo = useCallback((view: AnyAdminView, returnTo?: AdminView, replace = false) => {
    navigateAdmin(view, returnTo, replace);
  }, []);

  useEffect(() => {
    if (snapshot.status === "bootstrapping") return;

    if (!isAuthenticated) {
      if (!AUTH_ADMIN_VIEWS.includes(currentView as AdminAuthView)) {
        const targetToReturn = VALID_ADMIN_VIEWS.includes(currentView as AdminView)
          ? (currentView as AdminView)
          : undefined;
        navigateTo("login", targetToReturn, true);
      }
    } else if (AUTH_ADMIN_VIEWS.includes(currentView as AdminAuthView)) {
      const nextView = returnToView || "dashboard";
      navigateTo(nextView, undefined, true);
    }
  }, [isAuthenticated, snapshot.status, currentView, returnToView, navigateTo]);

  if (snapshot.status === "bootstrapping") {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
        <LoadingSpinner size={36} />
        <p className="mt-4 text-xs font-mono tracking-wider">{t("common.loading")}</p>
      </div>
    );
  }

  if (!isAuthenticated || AUTH_ADMIN_VIEWS.includes(currentView as AdminAuthView)) {
    const authMode = (
      AUTH_ADMIN_VIEWS.includes(currentView as AdminAuthView) ? currentView : "login"
    ) as AdminAuthView;
    return (
      <AdminLoginRoute
        mode={authMode}
        onNavigateMode={(mode) => navigateTo(mode === "forgot-password" ? mode : "login", returnToView)}
        onSuccess={() => {
          const nextView = returnToView || "dashboard";
          navigateTo(nextView, undefined, true);
        }}
      />
    );
  }

  return (
    <AdminShellProvider>
      <AdminAuthenticatedShell
        currentView={currentView as AdminView}
        onNavigate={(v) => navigateTo(v)}
      />
    </AdminShellProvider>
  );
}

export function AdminApp() {
  useEffect(() => {
    normalizeAdminLocation();
  }, []);

  return (
    <I18nProvider defaultLocale="zh-CN">
      <AdminSessionProvider>
        <ThemeProvider audience="admin" defaultMode="light">
          <AdminRouter />
        </ThemeProvider>
      </AdminSessionProvider>
    </I18nProvider>
  );
}
