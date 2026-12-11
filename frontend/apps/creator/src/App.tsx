import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { BarChart3, BookOpen, Check, ChevronDown, Compass, Feather, Globe, Languages, Library, LogOut, Moon, Search, SlidersHorizontal, Sun, User, X } from "lucide-react";
import { AppShell, type AppNavItem, AuthenticatedAssetProvider, Button, ErrorBoundary, SegmentedControl, ThemeProvider, cn, useAppShell, useImeComposition, useTheme } from "@inklore/ui";
import { I18nProvider, useI18n } from "@inklore/i18n";
import { creatorZhCN } from "@inklore/i18n/locales/creator-zh-CN";
import { type AgentApprovalMode, type Novel } from "@inklore/contracts";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";
import { CreatorSessionProvider, useCreatorSession } from "./context/CreatorSessionContext";
import { WorkspaceSyncProvider, useWorkspaceSync } from "./context/WorkspaceSyncContext";
import type { CreateNovelAgentRole } from "./components/home/CreateNovelDialog";

const HomeRoute = lazy(() => import("./routes/HomeRoute").then((m) => ({ default: m.HomeRoute })));
const EditorRoute = lazy(() => import("./routes/EditorRoute").then((m) => ({ default: m.EditorRoute })));
const OutlineRoute = lazy(() => import("./routes/OutlineRoute").then((m) => ({ default: m.OutlineRoute })));
const WorldviewRoute = lazy(() => import("./routes/WorldviewRoute").then((m) => ({ default: m.WorldviewRoute })));
const AnalysisRoute = lazy(() => import("./routes/AnalysisRoute").then((m) => ({ default: m.AnalysisRoute })));
const KnowledgeRoute = lazy(() => import("./routes/KnowledgeRoute").then((m) => ({ default: m.KnowledgeRoute })));
const CreatorLoginRoute = lazy(() => import("./routes/CreatorLoginRoute").then((m) => ({ default: m.CreatorLoginRoute })));
const CreatorAgentSettingsModal = lazy(() => import("./components/CreatorAgentSettingsModal").then((m) => ({ default: m.CreatorAgentSettingsModal })));
const CreatorCommandPalette = lazy(() => import("./components/CreatorCommandPalette").then((m) => ({ default: m.CreatorCommandPalette })));

import { AUTH_VIEWS, type CreatorView, type NavView, authPath, creatorPath, isHomeShellView, isPublicHomeView, navigateCreator, normalizeCreatorLocation, readCreatorLocation, subscribeCreatorLocation } from "./navigation";
export type { CreatorView, NavView } from "./navigation";

function RouteLoadingFallback({ fullScreen = false, label }: { fullScreen?: boolean; label: string }) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
        fullScreen ? "min-h-dvh w-full" : "flex-1 min-h-[280px] w-full"
      )}
    >
      <div className="w-7 h-7 border-2 border-[var(--action-primary)] border-t-transparent rounded-full animate-spin" />
      <p className="mt-3 text-xs font-mono tracking-wider">{label}</p>
    </div>
  );
}

function CreatorSidebarFooter({ onOpenAgentSettings }: { onOpenAgentSettings?: () => void }) {
  const { collapsed, mobileNavOpen } = useAppShell();
  const isCompact = collapsed && !mobileNavOpen;
  const { mode, setMode } = useTheme();
  const { t, locale, setLocale } = useI18n();
  const { isAuthenticated, principal, logout, openAuthPage } = useCreatorSession();

  return (
    <div className="space-y-1.5">
      {isAuthenticated ? (
        <div
          className={
            isCompact
              ? "flex items-center justify-center py-1.5"
              : "flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-xs"
          }
        >
          <div className="flex items-center gap-2 min-w-0">
            <div
              className="w-6 h-6 rounded-full bg-[var(--action-primary)]/15 text-[var(--action-primary)] flex items-center justify-center shrink-0 font-semibold"
              title={principal?.display_name || t("home.author")}
            >
              <User className="w-3.5 h-3.5" />
            </div>
            {!isCompact && (
              <span className="font-medium text-[var(--text-primary)] truncate">
                {principal?.display_name || t("home.author")}
              </span>
            )}
          </div>
          {!isCompact && (
            <button
              type="button"
              onClick={() => void logout()}
              className="text-[var(--text-muted)] hover:text-[var(--status-danger)] transition-colors p-1 rounded-md hover:bg-[var(--bg-subtle)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              title={t("home.logout")}
              aria-label={t("home.logout")}
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => openAuthPage("login")}
          className={
            isCompact
              ? "w-full p-2 rounded-xl flex items-center justify-center text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10 transition-colors cursor-pointer"
              : "w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10 transition-colors cursor-pointer"
          }
          title={t("home.login")}
          aria-label={t("home.login")}
        >
          <User className="w-4 h-4 shrink-0" />
          {!isCompact && <span className="truncate">{t("home.login")}</span>}
        </button>
      )}

      {isAuthenticated && onOpenAgentSettings ? (
        <button
          type="button"
          onClick={onOpenAgentSettings}
          className={
            isCompact
              ? "w-full p-2 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              : "w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          }
          title={t("agentWorkbench.openAgentSettings")}
          aria-label={t("agentWorkbench.openAgentSettings")}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 text-[var(--action-primary)]" />
          {!isCompact && <span className="truncate">{t("agentWorkbench.openAgentSettings")}</span>}
        </button>
      ) : null}

      <div className={isCompact ? "flex flex-col gap-1" : "grid grid-cols-2 gap-1.5"}>
        <button
          type="button"
          onClick={() => setMode(mode === "dark" ? "light" : "dark")}
          className={
            isCompact
              ? "w-full p-2 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              : "flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          }
          title={t(mode === "dark" ? "home.light" : "home.dark")}
          aria-label={t(mode === "dark" ? "home.light" : "home.dark")}
        >
          {mode === "dark" ? (
            <Sun className="w-3.5 h-3.5 text-[var(--status-warning)] shrink-0" />
          ) : (
            <Moon className="w-3.5 h-3.5 shrink-0" />
          )}
          {!isCompact && (
            <span className="truncate">{mode === "dark" ? t("theme.lightShort") : t("theme.darkShort")}</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")}
          className={
            isCompact
              ? "w-full p-2 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              : "flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          }
          title={t("home.language")}
          aria-label={t("home.language")}
        >
          <Languages className="w-3.5 h-3.5 shrink-0" />
          {!isCompact && (
            <span className="truncate font-mono text-[11px]">
              {locale === "zh-CN" ? "EN" : "中"}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

interface NovelSwitcherProps {
  novels: Novel[];
  loading: boolean;
  activeNovelId: string;
  onSelectNovel: (novelId: string) => void;
}

function NovelSwitcher({ novels, loading, activeNovelId, onSelectNovel }: NovelSwitcherProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const ime = useImeComposition();

  const activeNovel = useMemo(
    () => novels.find((item) => item.id === activeNovelId) ?? null,
    [novels, activeNovelId]
  );

  const filteredNovels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return novels;
    return novels.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.category && item.category.toLowerCase().includes(q))
    );
  }, [novels, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const handlePointerDown = (e: PointerEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    if (novels.length > 6) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, novels.length]);

  const triggerLabel = activeNovel
    ? activeNovel.title
    : loading
      ? t("novel.switcher.loading")
      : novels.length === 0
        ? t("novel.switcher.empty")
        : t("novel.switcher.select");

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        disabled={novels.length === 0 && !loading}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("novel.switcher.label")}
        className={cn(
          "h-8 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer select-none disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
          open
            ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/40 text-[var(--action-primary)] font-medium"
            : "bg-[var(--bg-paper)] border-[var(--border-decorative)] text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]"
        )}
      >
        <BookOpen
          className={cn(
            "w-3.5 h-3.5 shrink-0",
            open ? "text-[var(--action-primary)]" : "text-[var(--action-primary)]"
          )}
          aria-hidden="true"
        />
        <span className="text-[11px] text-[var(--text-muted)] shrink-0">{t("novel.switcher.badge")}</span>
        <span className="truncate max-w-[140px] font-medium">{triggerLabel}</span>
        <ChevronDown
          className={cn(
            "w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150",
            open && "rotate-180 text-[var(--action-primary)]"
          )}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={t("novel.switcher.label")}
          className="absolute left-0 top-full mt-1.5 z-50 w-72 max-h-80 bg-[var(--bg-surface)] border border-[var(--border-decorative)] rounded-xl shadow-[0_16px_40px_-10px_rgba(20,25,21,0.22)] flex flex-col overflow-hidden text-[var(--text-primary)]"
        >
          {novels.length > 6 && (
            <div className="p-2 border-b border-[var(--border-subtle)] shrink-0">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onCompositionStart={ime.handleCompositionStart}
                  onCompositionEnd={ime.handleCompositionEnd}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !ime.shouldBlockKeyAction(e)) {
                      e.stopPropagation();
                      setOpen(false);
                    }
                  }}
                  placeholder={t("novel.switcher.filterPlaceholder")}
                  aria-label={t("novel.switcher.filterPlaceholder")}
                  className="w-full h-8 pl-8 pr-7 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-decorative)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("novel.switcher.clearFilter")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="p-1.5 overflow-y-auto flex-1 space-y-0.5">
            {loading && novels.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[var(--text-muted)]">
                {t("novel.switcher.loading")}
              </div>
            ) : filteredNovels.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[var(--text-muted)]">
                {t("novel.switcher.noMatch")}
              </div>
            ) : (
              filteredNovels.map((novel) => {
                const selected = novel.id === activeNovelId;
                return (
                  <button
                    key={novel.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelectNovel(novel.id);
                      setOpen(false);
                    }}
                    className={cn(
                      "w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                      selected
                        ? "bg-[var(--action-primary)]/10 text-[var(--action-primary)] font-semibold"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                    )}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={cn(
                          "w-4 h-4 rounded-sm flex items-center justify-center shrink-0",
                          selected ? "text-[var(--action-primary)]" : "text-transparent"
                        )}
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                      <span className="truncate">{novel.title}</span>
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                      {t("home.words", novel.word_count.toLocaleString())}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CreatorContent() {
  const { isAuthenticated, snapshot } = useCreatorSession();
  const { versions: syncVersions } = useWorkspaceSync();
  const { t } = useI18n();
  const api = useMemo(() => getApiSDK(), []);
  const [route, setRoute] = useState(() => { normalizeCreatorLocation(); return readCreatorLocation(); });
  const { view: currentView, returnTo, novelId: activeNovelId } = route;
  const [homeIdea, setHomeIdea] = useState("");
  const [pendingAgentLaunch, setPendingAgentLaunch] = useState<{
    novelId: string;
    role: CreateNovelAgentRole;
    instruction?: string;
    definitionId?: string;
    workflowId?: string;
    approvalMode?: AgentApprovalMode;
    autoStart?: boolean;
  } | null>(null);
  const [novels, setNovels] = useState<Novel[]>([]);
  const [novelsLoading, setNovelsLoading] = useState(false);
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false);

  const editorSessionKeyRef = useRef(0);
  const prevEditorNovelIdRef = useRef(activeNovelId);
  const justBoundNovelRef = useRef(false);
  if (prevEditorNovelIdRef.current !== activeNovelId) {
    if (!justBoundNovelRef.current) {
      editorSessionKeyRef.current += 1;
    }
    justBoundNovelRef.current = false;
    prevEditorNovelIdRef.current = activeNovelId;
  }

  useEffect(() => subscribeCreatorLocation(() => setRoute(readCreatorLocation())), []);

  const isWorkspaceView =
    currentView === "outline" ||
    currentView === "worldview" ||
    currentView === "analysis" ||
    currentView === "knowledge";

  const hasWorkspaceEditorParam = useMemo(() => {
    const query = new URLSearchParams(window.location.search);
    return query.get("agentWorkspace") === "1" || query.has("agentRun");
  }, [route]);

  const canRenderEditor =
    currentView === "editor" &&
    (Boolean(activeNovelId) || Boolean(pendingAgentLaunch) || hasWorkspaceEditorParam);

  useEffect(() => {
    if (!isAuthenticated || snapshot.status === "bootstrapping") {
      setNovels([]);
      return;
    }
    if (!isWorkspaceView) return;

    let active = true;
    setNovelsLoading(true);
    api.content
      .listNovels({ limit: 50 })
      .then((items) => {
        if (!active) return;
        setNovels(items || []);
      })
      .catch((err) => {
        if (!active) return;
        reportSafeDiagnostic("creator.workspace_fetch_novels_failed", err);
      })
      .finally(() => {
        if (active) setNovelsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [api, isAuthenticated, snapshot.status, snapshot.sessionEpoch, isWorkspaceView, syncVersions.novel]);

  const resolvedNovelId = activeNovelId || novels[0]?.id || "";

  useEffect(() => {
    if (!isAuthenticated || snapshot.status === "bootstrapping") return;
    if (isWorkspaceView && !activeNovelId && novels[0]?.id) {
      navigateCreator(creatorPath(currentView, novels[0].id), true);
    }
  }, [isAuthenticated, snapshot.status, isWorkspaceView, activeNovelId, novels, currentView]);

  const navigateTo = useCallback((view: CreatorView, target?: string, replace = false) => {
    if (AUTH_VIEWS.includes(view)) {
      navigateCreator(authPath(view, target), replace);
      return;
    }
    const nextNovelId = target !== undefined ? target : activeNovelId || resolvedNovelId;
    navigateCreator(creatorPath(view, nextNovelId || undefined), replace);
  }, [activeNovelId, resolvedNovelId]);

  // 核心鉴权守卫：当未登录且尝试访问受保护页面时，强重定向至登录页并保留 returnTo 目标
  useEffect(() => {
    if (snapshot.status === "bootstrapping") return;

    if (!isAuthenticated) {
      if (!isPublicHomeView(currentView) && !AUTH_VIEWS.includes(currentView)) {
        navigateTo("login", window.location.pathname + window.location.search, true);
      }
    } else {
      if (currentView === "editor" && !activeNovelId && !pendingAgentLaunch && !hasWorkspaceEditorParam) {
        navigateCreator("/", true);
      }
      // 认证完成后替换登录历史项，返回经过白名单检查的来源路径。
      if (AUTH_VIEWS.includes(currentView)) {
        navigateCreator(returnTo || "/", true);
      }
    }
  }, [
    isAuthenticated,
    snapshot.status,
    currentView,
    returnTo,
    activeNovelId,
    pendingAgentLaunch,
    hasWorkspaceEditorParam,
    navigateTo,
  ]);

  const handleOpenNovel = useCallback(
    (
      novelId: string,
      agentLaunch?: {
        role: CreateNovelAgentRole;
        instruction?: string;
        definitionId?: string;
        workflowId?: string;
        approvalMode?: AgentApprovalMode;
        autoStart?: boolean;
      }
    ) => {
      if (agentLaunch) {
        setPendingAgentLaunch({ novelId, ...agentLaunch });
        const query = new URLSearchParams({
          agentOpen: "1",
          agentRole: agentLaunch.role,
        });
        if (novelId) {
          query.set("novelId", novelId);
        } else {
          query.set("agentWorkspace", "1");
        }
        if (agentLaunch.approvalMode) {
          query.set("approvalMode", agentLaunch.approvalMode);
        }
        navigateCreator(`/editor?${query.toString()}`);
        return;
      }
      setPendingAgentLaunch(null);
      navigateCreator(creatorPath("editor", novelId));
    },
    []
  );

  const navItems: AppNavItem[] = useMemo(
    () => [
      { id: "home", label: t("home.nav.home"), icon: <Compass className="w-4 h-4" /> },
      { id: "editor", label: t("nav.writingStudio"), icon: <Feather className="w-4 h-4" /> },
      { id: "outline", label: t("nav.threeLevelOutline"), icon: <BookOpen className="w-4 h-4" /> },
      { id: "worldview", label: t("nav.worldSettingAndKG"), icon: <Globe className="w-4 h-4" /> },
      { id: "knowledge", label: t("home.nav.knowledge"), icon: <Library className="w-4 h-4" /> },
      { id: "analysis", label: t("nav.pacingAnalysis"), icon: <BarChart3 className="w-4 h-4" /> },
    ],
    [t]
  );

  // 首页与公开导览页无需阻塞会话校验；个人数据由内部按会话加载。
  if (isHomeShellView(currentView)) {
    return (
      <>
        <ErrorBoundary resetKey={currentView} fullScreen>
          <Suspense fallback={<RouteLoadingFallback fullScreen label={t("common.loading")} />}>
            <HomeRoute
              activePage={currentView}
              onSelectPage={(page) => navigateTo(page)}
              onOpenNovel={handleOpenNovel}
              onNavigate={navigateTo}
              idea={homeIdea}
              onIdeaChange={setHomeIdea}
              onOpenAgentSettings={isAuthenticated ? () => setAgentSettingsOpen(true) : undefined}
            />
          </Suspense>
        </ErrorBoundary>
        {isAuthenticated && agentSettingsOpen ? (
          <Suspense fallback={null}>
            <CreatorAgentSettingsModal
              open={agentSettingsOpen}
              onClose={() => setAgentSettingsOpen(false)}
            />
          </Suspense>
        ) : null}
      </>
    );
  }

  // 会话初始化引导中：展示居中优雅加载指示器，避免未鉴权闪烁
  if (snapshot.status === "bootstrapping") {
    return (
      <div className="h-dvh w-full flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
        <div className="w-8 h-8 border-2 border-[var(--action-primary)] border-t-transparent rounded-full animate-spin" />
        <p className="mt-4 text-xs font-mono tracking-wider">{t("common.loading")}</p>
      </div>
    );
  }

  // 未登录或处于鉴权路由：直接渲染全屏鉴权页面 (login / register / forgot-password)
  if (!isAuthenticated || AUTH_VIEWS.includes(currentView)) {
    const authMode = (AUTH_VIEWS.includes(currentView) ? currentView : "login") as "login" | "register" | "forgot-password";
    return (
      <ErrorBoundary resetKey={authMode} fullScreen>
        <Suspense fallback={<RouteLoadingFallback fullScreen label={t("common.loading")} />}>
          <CreatorLoginRoute
            mode={authMode}
            onNavigateMode={(m) => navigateTo(m, returnTo)}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // 当处于编辑器视图时，彻底独立全屏，绝不渲染外层导航侧栏与外层顶栏！
  if (canRenderEditor) {
    return (
      <ErrorBoundary resetKey={`editor:${activeNovelId}:${snapshot.sessionEpoch}`} fullScreen>
        <Suspense fallback={<RouteLoadingFallback fullScreen label={t("common.loading")} />}>
          <EditorRoute
            key={`${snapshot.sessionEpoch}:${editorSessionKeyRef.current}`}
            novelId={activeNovelId}
            initialAgentLaunch={
              pendingAgentLaunch?.novelId === activeNovelId ? pendingAgentLaunch : null
            }
            onConsumeAgentLaunch={() => setPendingAgentLaunch(null)}
            onNovelBound={(newId) => {
              justBoundNovelRef.current = true;
              setPendingAgentLaunch(null);
              const nextParams = new URLSearchParams(window.location.search);
              nextParams.set("novelId", newId);
              nextParams.set("agentOpen", "1");
              navigateCreator(`/editor?${nextParams.toString()}`, true);
            }}
            onBack={() => navigateTo("home")}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const workspaceView = (
    currentView === "outline" ||
    currentView === "worldview" ||
    currentView === "analysis" ||
    currentView === "knowledge"
      ? currentView
      : "outline"
  ) as "outline" | "worldview" | "analysis" | "knowledge";

  const headerTitle =
    workspaceView === "outline"
      ? t("nav.threeLevelOutline")
      : workspaceView === "worldview"
        ? t("nav.worldSettingAndKG")
        : workspaceView === "knowledge"
          ? t("knowledge.title")
          : t("nav.pacingAnalysisTitle");

  const headerSubtitle =
    workspaceView === "outline"
      ? t("nav.threeLevelOutlineDesc")
      : workspaceView === "worldview"
        ? t("nav.worldSettingAndKGDesc")
        : workspaceView === "knowledge"
          ? t("knowledge.subtitle")
          : t("nav.pacingAnalysisDesc");

  return (
    <AppShell
      audience="creator"
      storageKeyPrefix="inklore_creator"
      reorderable={true}
      navItems={navItems}
      activeNavId={workspaceView}
      onSelectNav={(id) => {
        if (id === "editor") {
          if (resolvedNovelId) {
            handleOpenNovel(resolvedNovelId);
          } else {
            navigateTo("home");
          }
          return;
        }
        navigateTo(id as NavView);
      }}
      brandTitle={<span className="inklore-brand-serif tracking-[0.06em]">{t("home.brand")}</span>}
      brandSubtitle={t("brand.creatorBadge")}
      brandIcon={
        <div className="w-8 h-8 rounded-[4px_12px_4px_12px] bg-[var(--action-primary)] flex items-center justify-center text-[var(--action-on-primary)] shrink-0 shadow-xs">
          <Feather className="w-4 h-4" strokeWidth={1.6} />
        </div>
      }
      onBrandClick={() => navigateTo("home")}
      navSectionTitle={t("brand.creatorNavGroup")}
      headerTitle={headerTitle}
      headerSubtitle={headerSubtitle}
      headerCenter={
        <div className="flex items-center gap-2.5 min-w-0">
          <NovelSwitcher
            novels={novels}
            loading={novelsLoading}
            activeNovelId={resolvedNovelId}
            onSelectNovel={(nextNovelId) => navigateTo(workspaceView, nextNovelId)}
          />
          <SegmentedControl
            size="sm"
            ariaLabel={t("brand.creatorNavGroup")}
            value={workspaceView}
            onChange={(nextView) => navigateTo(nextView)}
            options={[
              { value: "outline", label: t("nav.threeLevelOutline"), icon: <BookOpen className="w-3.5 h-3.5" /> },
              { value: "worldview", label: t("nav.worldSettingAndKG"), icon: <Globe className="w-3.5 h-3.5" /> },
              { value: "knowledge", label: t("home.nav.knowledge"), icon: <Library className="w-3.5 h-3.5" /> },
              { value: "analysis", label: t("nav.pacingAnalysis"), icon: <BarChart3 className="w-3.5 h-3.5" /> },
            ]}
          />
        </div>
      }
      headerActions={
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            icon={<Compass className="w-3.5 h-3.5" />}
            onClick={() => navigateTo("home")}
          >
            {t("home.myBooks")}
          </Button>
        </div>
      }
      sidebarFooter={<CreatorSidebarFooter onOpenAgentSettings={() => setAgentSettingsOpen(true)} />}
      mainClassName="min-h-0 overflow-hidden"
    >
      {agentSettingsOpen ? (
        <Suspense fallback={null}>
          <CreatorAgentSettingsModal
            open={agentSettingsOpen}
            onClose={() => setAgentSettingsOpen(false)}
            novelId={resolvedNovelId || undefined}
          />
        </Suspense>
      ) : null}
      <Suspense fallback={null}>
        <CreatorCommandPalette
          actions={[
          {
            id: "ws-home",
            group: "导航",
            label: "前往作品书架",
            icon: <Compass className="w-3.5 h-3.5" />,
            onSelect: () => navigateTo("home"),
          },
          {
            id: "ws-outline",
            group: "导航",
            label: "打开三级大纲",
            icon: <BookOpen className="w-3.5 h-3.5" />,
            onSelect: () => navigateTo("outline"),
          },
          {
            id: "ws-worldview",
            group: "导航",
            label: "打开世界观与关系图谱",
            icon: <Globe className="w-3.5 h-3.5" />,
            onSelect: () => navigateTo("worldview"),
          },
          {
            id: "ws-knowledge",
            group: "导航",
            label: "打开知识库与灵感拆书",
            icon: <Library className="w-3.5 h-3.5" />,
            onSelect: () => navigateTo("knowledge"),
          },
          {
            id: "ws-analysis",
            group: "导航",
            label: "打开节奏张力分析",
            icon: <BarChart3 className="w-3.5 h-3.5" />,
            onSelect: () => navigateTo("analysis"),
          },
          {
            id: "ws-settings",
            group: "配置",
            label: "打开 Agent 模型与偏好设置",
            icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
            onSelect: () => setAgentSettingsOpen(true),
          },
        ]}
        />
      </Suspense>
      <div key={workspaceView} className="inklore-route-enter h-full">
        <ErrorBoundary resetKey={`${workspaceView}:${resolvedNovelId}:${snapshot.sessionEpoch}`}>
          <Suspense fallback={<RouteLoadingFallback label={t("common.loading")} />}>
          {workspaceView === "outline" && (
            <OutlineRoute
              key={`${snapshot.sessionEpoch}:${resolvedNovelId || "empty"}`}
              novelId={resolvedNovelId || undefined}
              onOpenChapter={(chapterId) =>
                navigateCreator(`/editor?${new URLSearchParams({ novelId: resolvedNovelId || "", chapterId })}`)
              }
              onOpenAgentAssist={(nId: string, instruction?: string) =>
                handleOpenNovel(nId, { role: "architect", instruction })
              }
            />
          )}
          {workspaceView === "worldview" && (
            <WorldviewRoute
              key={`${snapshot.sessionEpoch}:${resolvedNovelId || "empty"}`}
              novelId={resolvedNovelId || undefined}
              onOpenAgentAssist={(nId: string, instruction?: string) =>
                handleOpenNovel(nId, { role: "architect", instruction })
              }
            />
          )}
          {workspaceView === "knowledge" && (
            <KnowledgeRoute
              key={`${snapshot.sessionEpoch}:${resolvedNovelId || "global"}`}
              novelId={resolvedNovelId || undefined}
            />
          )}
          {workspaceView === "analysis" && (
            <AnalysisRoute
              key={`${snapshot.sessionEpoch}:${resolvedNovelId || "empty"}`}
              novelId={resolvedNovelId || undefined}
            />
          )}
          </Suspense>
        </ErrorBoundary>
      </div>
    </AppShell>
  );
}
const loadCreatorEnDict = () =>
  import("@inklore/i18n/locales/creator-en-US").then((m) => m.creatorEnUS);

const loadCreatorFileBlob = (fileId: string, signal?: AbortSignal) =>
  getApiSDK().files.downloadBlob(fileId, signal).then((result) => result.blob);

export function CreatorApp() {
  return (
    <I18nProvider zhDict={creatorZhCN} loadEnDict={loadCreatorEnDict}>
      <ThemeProvider audience="creator" defaultMode="light">
        <ErrorBoundary fullScreen>
          <CreatorSessionProvider>
            <AuthenticatedAssetProvider loadFileBlob={loadCreatorFileBlob}>
              <WorkspaceSyncProvider>
                <CreatorContent />
              </WorkspaceSyncProvider>
            </AuthenticatedAssetProvider>
          </CreatorSessionProvider>
        </ErrorBoundary>
      </ThemeProvider>
    </I18nProvider>
  );
}
