/**
 * @inklore/admin-console - 系统治理端主入口
 * 严格遵循 Dual-App Strict Isolation 与 Zero Hardcoding Contract
 * 全面接入纯净国际化体系、统一 AppShell 与 HTML5 History API 路径路由 (无 # 号)
 */

import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo } from "react";
import {
  Activity,
  Bot,
  Cpu,
  Feather,
  Globe,
  Layers,
  Mail,
  Moon,
  Server,
  ShieldCheck,
  Sun,
  Users,
  Wallet,
} from "lucide-react";
import {
  AppShell,
  type AppNavItem,
  ErrorBoundary,
  ThemeProvider,
  useAppShell,
  useTheme,
} from "@inklore/ui";
import { I18nProvider, useTranslation, LoadingSpinner } from "@inklore/i18n";
import { adminZhCNBundle } from "@inklore/i18n/locales/admin-zh-CN";
import { AdminSessionProvider, useAdminSession } from "./context/AdminSessionContext";
import { AdminShellProvider, useAdminShell } from "./components/AdminShellContext";
import { AdminUserMenu } from "./components/AdminUserMenu";
import { ThemeAppearancePopover } from "./components/ThemeAppearancePopover";

const AdminLoginRoute = lazy(() => import("./routes/AdminLoginRoute").then((m) => ({ default: m.AdminLoginRoute })));
const LlmDashboardRoute = lazy(() => import("./routes/LlmDashboardRoute").then((m) => ({ default: m.LlmDashboardRoute })));
const ChannelsRoute = lazy(() => import("./routes/ChannelsRoute").then((m) => ({ default: m.ChannelsRoute })));
const ModelConfigRoute = lazy(() => import("./routes/ModelConfigRoute").then((m) => ({ default: m.ModelConfigRoute })));
const AgentGovernanceRoute = lazy(() => import("./routes/AgentGovernanceRoute").then((m) => ({ default: m.AgentGovernanceRoute })));
const McpServersRoute = lazy(() => import("./routes/McpServersRoute").then((m) => ({ default: m.McpServersRoute })));
const LogsCenterRoute = lazy(() => import("./routes/LogsCenterRoute").then((m) => ({ default: m.LogsCenterRoute })));
const MailSettingsRoute = lazy(() => import("./routes/MailSettingsRoute").then((m) => ({ default: m.MailSettingsRoute })));
const UserManagementRoute = lazy(() => import("./routes/UserManagementRoute").then((m) => ({ default: m.UserManagementRoute })));
const UserQuotasRoute = lazy(() => import("./routes/UserQuotasRoute").then((m) => ({ default: m.UserQuotasRoute })));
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
  const { mode, setMode } = useTheme();
  const { collapsed, mobileNavOpen } = useAppShell();

  const isCompact = collapsed && !mobileNavOpen;
  const toggleLanguage = () => setLocale(locale.startsWith("zh") ? "en-US" : "zh-CN");
  const toggleTheme = () => setMode(mode === "dark" ? "light" : "dark");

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
          className="p-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] hover:border-[var(--border-control)] transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer w-full flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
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
          className="p-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] hover:border-[var(--border-control)] transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer w-full flex items-center justify-center font-mono text-[10px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          title={t("admin.sidebar.lang_switch")}
          aria-label={t("admin.sidebar.lang_switch")}
        >
          {locale.startsWith("zh") ? "EN" : "中"}
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-1.5">
      <button
        type="button"
        onClick={toggleTheme}
        className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] hover:border-[var(--border-control)] text-xs font-medium transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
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
        className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-decorative)] hover:border-[var(--border-control)] text-xs font-medium transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        title={t("admin.sidebar.lang_switch")}
        aria-label={t("admin.sidebar.lang_switch")}
      >
        <Globe className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        <span className="font-mono">{locale.startsWith("zh") ? "EN" : "中"}</span>
      </button>
    </div>
  );
}

function AdminAuthenticatedShell({
  currentView,
  onNavigate,
}: {
  currentView: AdminView;
  onNavigate: (view: AdminView) => void;
}) {
  const { t } = useTranslation();
  const { snapshot } = useAdminSession();
  const { setHeaderLeftEl, setHeaderActionsEl } = useAdminShell();

  const isSuperAdmin = Boolean(snapshot.principal?.global_roles?.includes("super_admin"));

  const navItems = useMemo<AppNavItem[]>(() => {
    const gatewaySection = t("admin.sidebar.section_gateway");
    const governanceSection = t("admin.sidebar.section_governance");
    const base: AppNavItem[] = [
      { id: "dashboard", label: t("admin.sidebar.nav_dashboard"), icon: <Activity className="w-4 h-4" />, section: gatewaySection },
      { id: "channels", label: t("admin.sidebar.nav_channels"), icon: <Layers className="w-4 h-4" />, section: gatewaySection },
      { id: "models", label: t("admin.sidebar.nav_models"), icon: <Cpu className="w-4 h-4" />, section: gatewaySection },
      { id: "users", label: t("admin.sidebar.nav_users"), icon: <Users className="w-4 h-4" />, section: governanceSection },
      { id: "quotas", label: t("admin.sidebar.nav_quotas"), icon: <Wallet className="w-4 h-4" />, section: governanceSection },
      { id: "agents", label: t("admin.sidebar.nav_agents"), icon: <Bot className="w-4 h-4" />, section: governanceSection },
      { id: "mcp-servers", label: t("admin.sidebar.nav_mcp"), icon: <Server className="w-4 h-4" />, section: governanceSection },
      { id: "logs", label: t("admin.sidebar.nav_logs"), icon: <ShieldCheck className="w-4 h-4" />, section: governanceSection },
    ];
    if (isSuperAdmin) {
      base.push({ id: "mail-settings", label: t("mail.title"), icon: <Mail className="w-4 h-4" />, section: governanceSection });
    }
    return base;
  }, [t, isSuperAdmin]);

  return (
    <AppShell
      audience="admin"
      storageKeyPrefix="inklore_admin"
      defaultSidebarWidth={216}
      collapsedWidth={64}
      reorderable={false}
      navItems={navItems}
      activeNavId={currentView}
      onSelectNav={(id) => onNavigate(id as AdminView)}
      brandTitle={
        <span className="inklore-brand-serif font-bold tracking-[0.08em]">
          {t("admin.sidebar.brand")}
        </span>
      }
      brandIcon={
        <span className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/14 border border-[var(--action-primary)]/30 flex items-center justify-center text-[var(--action-primary)] shadow-[var(--accent-glow,none)]">
          <Feather className="w-4 h-4" strokeWidth={1.7} />
        </span>
      }
      onBrandClick={() => onNavigate("dashboard")}
      headerTitle={
        <div ref={setHeaderLeftEl} className="flex items-center gap-2.5 min-w-0 flex-wrap" />
      }
      headerActions={
        <div className="flex items-center gap-2 flex-wrap">
          <div ref={setHeaderActionsEl} className="flex items-center gap-2 flex-wrap" />
          <ThemeAppearancePopover />
          <AdminUserMenu />
        </div>
      }
      sidebarFooter={<AdminSidebarFooter />}
      mainClassName="flex-1 min-w-0 flex flex-col"
    >
      <div
        key={`${snapshot.principal?.tenant_id || "anonymous"}:${currentView}`}
        className="inklore-route-enter inklore-glass-canvas flex-1 flex flex-col min-w-0 min-h-0 bg-[var(--bg-canvas)]"
      >
        <ErrorBoundary resetKey={`${snapshot.principal?.tenant_id || "anonymous"}:${currentView}`}>
          <Suspense
            fallback={
              <div className="flex-1 min-h-[280px] flex flex-col items-center justify-center text-[var(--text-secondary)]">
                <LoadingSpinner size={28} />
                <p className="mt-3 text-xs font-mono tracking-wider">{t("common.loading")}</p>
              </div>
            }
          >
            {currentView === "dashboard" && <LlmDashboardRoute />}
            {currentView === "channels" && <ChannelsRoute />}
            {currentView === "models" && <ModelConfigRoute />}
            {currentView === "users" && <UserManagementRoute />}
            {currentView === "quotas" && <UserQuotasRoute />}
            {currentView === "agents" && <AgentGovernanceRoute />}
            {currentView === "mcp-servers" && <McpServersRoute />}
            {currentView === "logs" && <LogsCenterRoute />}
            {currentView === "mail-settings" && <MailSettingsRoute />}
          </Suspense>
        </ErrorBoundary>
      </div>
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
      <div className="h-dvh w-full flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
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
      <ErrorBoundary resetKey={authMode} fullScreen>
        <Suspense
          fallback={
            <div className="h-dvh w-full flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
              <LoadingSpinner size={36} />
              <p className="mt-4 text-xs font-mono tracking-wider">{t("common.loading")}</p>
            </div>
          }
        >
          <AdminLoginRoute
            mode={authMode}
            onNavigateMode={(mode) => navigateTo(mode === "forgot-password" ? mode : "login", returnToView)}
            onSuccess={() => {
              const nextView = returnToView || "dashboard";
              navigateTo(nextView, undefined, true);
            }}
          />
        </Suspense>
      </ErrorBoundary>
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

const loadAdminEnDict = () =>
  import("@inklore/i18n/locales/admin-en-US").then((m) => m.adminEnUSBundle);

export function AdminApp() {
  useEffect(() => {
    normalizeAdminLocation();
  }, []);

  return (
    <I18nProvider defaultLocale="zh-CN" zhDict={adminZhCNBundle} loadEnDict={loadAdminEnDict}>
      <ThemeProvider audience="admin" defaultMode="dark" defaultAccent="glacier" defaultSurface="glass">
        <ErrorBoundary fullScreen>
          <AdminSessionProvider>
            <AdminRouter />
          </AdminSessionProvider>
        </ErrorBoundary>
      </ThemeProvider>
    </I18nProvider>
  );
}
