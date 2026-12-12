import { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AuthenticatedAssetProvider, ErrorBoundary, ThemeProvider, cn } from "@inklore/ui";
import { I18nProvider, useI18n } from "@inklore/i18n";
import { creatorZhCN } from "@inklore/i18n/locales/creator-zh-CN";
import { type AgentApprovalMode } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { CreatorSessionProvider, useCreatorSession } from "./context/CreatorSessionContext";
import { WorkspaceSyncProvider } from "./context/WorkspaceSyncContext";
import type { CreateNovelAgentRole } from "./components/home/CreateNovelDialog";
import type { WorkbenchSettingsTab } from "./features/agent-workbench";

const HomeRoute = lazy(() => import("./routes/HomeRoute").then((m) => ({ default: m.HomeRoute })));
const EditorRoute = lazy(() => import("./routes/EditorRoute").then((m) => ({ default: m.EditorRoute })));
const CreatorLoginRoute = lazy(() => import("./routes/CreatorLoginRoute").then((m) => ({ default: m.CreatorLoginRoute })));
const CreatorAgentSettingsModal = lazy(() => import("./components/CreatorAgentSettingsModal").then((m) => ({ default: m.CreatorAgentSettingsModal })));

import {
  AUTH_VIEWS,
  type CreatorView,
  type EditorPanelTarget,
  authPath,
  creatorPath,
  editorPath,
  isHomeShellView,
  isPublicHomeView,
  navigateCreator,
  normalizeCreatorLocation,
  readCreatorLocation,
  subscribeCreatorLocation,
} from "./navigation";
export type { CreatorView, EditorPanelTarget, NavView } from "./navigation";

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

function CreatorContent() {
  const { isAuthenticated, snapshot } = useCreatorSession();
  const { t } = useI18n();
  const api = useMemo(() => getApiSDK(), []);
  const [route, setRoute] = useState(() => {
    normalizeCreatorLocation();
    return readCreatorLocation();
  });
  const { view: currentView, returnTo, novelId: activeNovelId, panel: activePanel } = route;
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
  const [settingsModalTab, setSettingsModalTab] = useState<WorkbenchSettingsTab | null>(null);
  const openSettings = useCallback((tab: WorkbenchSettingsTab = "agent") => {
    setSettingsModalTab(tab);
  }, []);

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

  const hasWorkspaceEditorParam = useMemo(() => {
    const query = new URLSearchParams(window.location.search);
    return query.get("agentWorkspace") === "1" || query.has("agentRun");
  }, [route]);

  const needsNovelResolveForPanel =
    isAuthenticated &&
    snapshot.status !== "bootstrapping" &&
    currentView === "editor" &&
    !activeNovelId &&
    !pendingAgentLaunch &&
    !hasWorkspaceEditorParam &&
    Boolean(activePanel) &&
    activePanel !== "knowledge";

  const canRenderEditor =
    currentView === "editor" &&
    (Boolean(activeNovelId) ||
      Boolean(pendingAgentLaunch) ||
      hasWorkspaceEditorParam ||
      activePanel === "knowledge");

  const navigateTo = useCallback(
    (view: CreatorView, target?: string, replace = false) => {
      if (AUTH_VIEWS.includes(view)) {
        navigateCreator(authPath(view, target), replace);
        return;
      }
      const nextNovelId = target !== undefined ? target : activeNovelId;
      navigateCreator(creatorPath(view, nextNovelId || undefined), replace);
    },
    [activeNovelId]
  );

  // 核心鉴权与路由收口守卫
  useEffect(() => {
    if (snapshot.status === "bootstrapping") return;

    if (!isAuthenticated) {
      if (!isPublicHomeView(currentView) && !AUTH_VIEWS.includes(currentView)) {
        navigateTo("login", window.location.pathname + window.location.search, true);
      }
      return;
    }

    if (AUTH_VIEWS.includes(currentView)) {
      navigateCreator(returnTo || "/", true);
      return;
    }

    if (
      currentView === "editor" &&
      !activeNovelId &&
      !pendingAgentLaunch &&
      !hasWorkspaceEditorParam &&
      !activePanel
    ) {
      navigateCreator("/", true);
    }
  }, [
    isAuthenticated,
    snapshot.status,
    currentView,
    returnTo,
    activeNovelId,
    pendingAgentLaunch,
    hasWorkspaceEditorParam,
    activePanel,
    navigateTo,
  ]);

  // 兼容不带 novelId 访问 /outline、/worldview、/analysis 时自动解析最近作品
  useEffect(() => {
    if (!needsNovelResolveForPanel || !activePanel) return;
    let active = true;
    api.content
      .listNovels({ limit: 1 })
      .then((items) => {
        if (!active) return;
        if (items && items.length > 0) {
          navigateCreator(editorPath(items[0].id, activePanel), true);
        } else {
          navigateCreator("/", true);
        }
      })
      .catch(() => {
        if (active) navigateCreator("/", true);
      });
    return () => {
      active = false;
    };
  }, [api, needsNovelResolveForPanel, activePanel]);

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
              onNavigate={(panel, targetNovelId) =>
                navigateCreator(editorPath(targetNovelId, panel))
              }
              idea={homeIdea}
              onIdeaChange={setHomeIdea}
              onOpenSettings={isAuthenticated ? openSettings : undefined}
            />
          </Suspense>
        </ErrorBoundary>
        {isAuthenticated && settingsModalTab !== null ? (
          <Suspense fallback={null}>
            <CreatorAgentSettingsModal
              open={settingsModalTab !== null}
              initialTab={settingsModalTab}
              onClose={() => setSettingsModalTab(null)}
            />
          </Suspense>
        ) : null}
      </>
    );
  }

  // 会话初始化引导中或正在解析快捷面板目标作品：展示居中优雅加载指示器
  if (snapshot.status === "bootstrapping" || needsNovelResolveForPanel) {
    return (
      <div className="h-dvh w-full flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
        <div className="w-8 h-8 border-2 border-[var(--action-primary)] border-t-transparent rounded-full animate-spin" />
        <p className="mt-4 text-xs font-mono tracking-wider">{t("common.loading")}</p>
      </div>
    );
  }

  // 未登录或处于鉴权路由：直接渲染全屏鉴权页面 (login / register / forgot-password)
  if (!isAuthenticated || AUTH_VIEWS.includes(currentView)) {
    const authMode = (AUTH_VIEWS.includes(currentView) ? currentView : "login") as
      | "login"
      | "register"
      | "forgot-password";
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

  // 全屏创作室
  if (canRenderEditor) {
    return (
      <ErrorBoundary resetKey={`editor:${activeNovelId}:${snapshot.sessionEpoch}`} fullScreen>
        <Suspense fallback={<RouteLoadingFallback fullScreen label={t("common.loading")} />}>
          <EditorRoute
            key={`${snapshot.sessionEpoch}:${editorSessionKeyRef.current}`}
            novelId={activeNovelId}
            initialPanel={activePanel ?? null}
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

  return <RouteLoadingFallback fullScreen label={t("common.loading")} />;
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
