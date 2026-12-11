import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckSquare,
  Feather,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import {
  type AgentApprovalMode,
  type CatalogDefinition,
  type CatalogWorkflow,
  type LlmModel,
  type Novel,
} from "@inklore/contracts";
import { getApiSDK, safeErrorText } from "@inklore/transport";
import { Button, Modal, SkeletonCard, isImeComposing, useImeComposition, useToast } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { useHomeBookshelf } from "../domains/content/useHomeBookshelf";
import { HomeHeader, scrollHomeTop } from "../components/home/HomeHeader";
import { HomeNotice } from "../components/home/HomeNotice";
import { BookCard, bookDate } from "../components/home/BookCard";
import {
  HomeIllustration,
  HomeProofStrip,
  HomeFeaturesSection,
  HomeWorkflowSection,
  HomeFaqSection,
} from "../components/home/HomeShowcase";
import { HomeWorkspaceHub } from "../components/home/HomeWorkspaceHub";
import { HomeDocsPage } from "../components/home/HomeDocsPage";
import { HomeFooter } from "../components/home/HomeFooter";
import { CreateNovelDialog, type CreateNovelAgentRole } from "../components/home/CreateNovelDialog";
import { NovelSettingsModal } from "../components/home/NovelSettingsModal";
import { useCreatorSession } from "../context/CreatorSessionContext";
import {
  isWorkspaceCapableDefinition,
  resolveDefaultOrchestrator,
  resolveDefaultWorkflow,
  type OrchestrationSelectionMode,
} from "../features/agent-workbench";
import { type HomePageView } from "../navigation";
import "../components/home/home.css";

export interface HomeRouteProps {
  activePage: HomePageView;
  onSelectPage: (page: HomePageView) => void;
  idea: string;
  onIdeaChange: (idea: string) => void;
  onOpenNovel: (
    novelId: string,
    agentLaunch?: {
      role: CreateNovelAgentRole;
      instruction?: string;
      definitionId?: string;
      workflowId?: string;
      approvalMode?: AgentApprovalMode;
      autoStart?: boolean;
    }
  ) => void;
  onNavigate: (view: "outline" | "worldview" | "analysis" | "knowledge", novelId?: string) => void;
  onOpenAgentSettings?: () => void;
}

const IDEA_DRAFT_KEY = "inklore.creator.home.idea_draft";
const ONBOARDING_HIDDEN_KEY = "inklore.creator.home.onboarding_hidden";

function readStoredFlag(key: string): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeStoredFlag(key: string, value: boolean) {
  try {
    if (typeof localStorage !== "undefined") {
      if (value) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota / privacy errors
  }
}

function HomePage({
  activePage,
  onSelectPage,
  onOpenNovel,
  onNavigate,
  idea,
  onIdeaChange,
  onOpenAgentSettings,
}: HomeRouteProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { isAuthenticated, principal, snapshot, openAuthPage } = useCreatorSession();
  const isBootstrapping = snapshot.status === "bootstrapping";
  const shelf = useHomeBookshelf(isAuthenticated && !isBootstrapping);
  const { query, novels, filtered } = shelf;

  const [offline, setOffline] = useState(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false
  );
  const [searchFocused, setSearchFocused] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createRole, setCreateRole] = useState<CreateNovelAgentRole>("architect");
  const [toolGuardHint, setToolGuardHint] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(() => !readStoredFlag(ONBOARDING_HIDDEN_KEY));
  const [homeModels, setHomeModels] = useState<LlmModel[]>([]);
  const [homeModelsLoaded, setHomeModelsLoaded] = useState(false);
  const [homeModelsError, setHomeModelsError] = useState<unknown>(null);
  const [homeDefinitions, setHomeDefinitions] = useState<CatalogDefinition[]>([]);
  const [homeWorkflows, setHomeWorkflows] = useState<CatalogWorkflow[]>([]);
  const [orchestrationMode, setOrchestrationMode] = useState<OrchestrationSelectionMode>("auto");
  const [selectedDefinitionId, setSelectedDefinitionId] = useState("");
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [approvalMode, setApprovalMode] = useState<AgentApprovalMode>("decision_auto");
  const [editingNovel, setEditingNovel] = useState<Novel | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmDeleteNovels, setConfirmDeleteNovels] = useState<Novel[] | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchIme = useImeComposition();
  const hydratedDraftRef = useRef(false);

  useEffect(() => {
    setSelectedIds([]);
  }, [shelf.status]);

  const toggleSelectNovel = (target: Novel) => {
    setSelectedIds((prev) =>
      prev.includes(target.id) ? prev.filter((id) => id !== target.id) : [...prev, target.id]
    );
  };

  const executeShelfMutation = async (
    targets: Novel[],
    action: "archive" | "restore" | "delete"
  ) => {
    if (targets.length === 0 || batchBusy || offline) return;
    setBatchBusy(true);
    const sdk = getApiSDK();
    try {
      const results = await Promise.allSettled(
        targets.map((item) => {
          const key = crypto.randomUUID();
          if (action === "archive") return sdk.content.archiveNovel(item.id, item.revision, key);
          if (action === "restore") return sdk.content.restoreNovel(item.id, item.revision, key);
          return sdk.content.deleteNovel(item.id, item.revision, key);
        })
      );
      const okIds = new Set<string>();
      let firstError: unknown = null;
      results.forEach((res, idx) => {
        if (res.status === "fulfilled") {
          okIds.add(targets[idx]!.id);
        } else if (!firstError) {
          firstError = res.reason;
        }
      });

      if (okIds.size > 0) {
        setSelectedIds((prev) => prev.filter((id) => !okIds.has(id)));
        void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
        if (action === "archive") {
          toast.success(okIds.size === 1 ? `已归档《${targets[0]!.title}》` : `已归档 ${okIds.size} 部作品`);
        } else if (action === "restore") {
          toast.success(okIds.size === 1 ? `已恢复《${targets[0]!.title}》` : `已恢复 ${okIds.size} 部作品`);
        } else {
          toast.success(
            okIds.size === 1
              ? `已将《${targets[0]!.title}》移至回收站（30 天内可恢复）`
              : `已将 ${okIds.size} 部作品移至回收站（30 天内可恢复）`
          );
        }
      }

      if (firstError) {
        toast.error(safeErrorText(firstError, t));
      }
      if (okIds.size === targets.length && action === "delete") {
        setConfirmDeleteNovels(null);
      }
    } finally {
      setBatchBusy(false);
    }
  };

  useEffect(() => {
    scrollHomeTop();
  }, [activePage]);

  useEffect(() => {
    if (!isAuthenticated || isBootstrapping) {
      setHomeModels([]);
      setHomeModelsLoaded(false);
      setHomeModelsError(null);
      setHomeDefinitions([]);
      setHomeWorkflows([]);
      setOrchestrationMode("auto");
      setSelectedDefinitionId("");
      setSelectedWorkflowId("");
      return;
    }
    let cancelled = false;
    setHomeModelsLoaded(false);
    setHomeModelsError(null);
    const api = getApiSDK();
    void Promise.allSettled([
      api.llm.listModels({ limit: 50 }),
      api.agent.listCatalogDefinitions(),
      api.agent.listCatalogWorkflows(),
    ]).then(([modelsRes, defsRes, workflowsRes]) => {
      if (cancelled) return;
      if (modelsRes.status === "fulfilled") {
        setHomeModels(modelsRes.value);
      } else {
        setHomeModelsError(modelsRes.reason);
      }
      setHomeModelsLoaded(true);
      if (defsRes.status === "fulfilled") {
        const defs = defsRes.value;
        setHomeDefinitions(defs);
        setSelectedDefinitionId((prev) =>
          prev && defs.some((item) => item.id === prev) ? prev : ""
        );
      }
      if (workflowsRes.status === "fulfilled") {
        const wfs = workflowsRes.value;
        setHomeWorkflows(wfs);
        setSelectedWorkflowId((prev) =>
          prev && wfs.some((item) => item.id === prev) ? prev : ""
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, isBootstrapping]);

  useEffect(() => {
    if (hydratedDraftRef.current) return;
    hydratedDraftRef.current = true;
    try {
      const saved = sessionStorage.getItem(IDEA_DRAFT_KEY);
      if (saved && !idea) {
        onIdeaChange(saved);
      }
    } catch {
      // Ignore storage errors
    }
  }, [idea, onIdeaChange]);

  const handleIdeaChange = (next: string) => {
    onIdeaChange(next);
    try {
      if (next) sessionStorage.setItem(IDEA_DRAFT_KEY, next);
      else sessionStorage.removeItem(IDEA_DRAFT_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated || isBootstrapping || activePage !== "books") return;
    const handleGlobalKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isImeComposing(event)) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          target.closest("[contenteditable='true']")
        ) {
          return;
        }
      }
      if (searchInputRef.current) {
        event.preventDefault();
        searchInputRef.current.focus();
        searchInputRef.current.select();
      }
    };
    window.addEventListener("keydown", handleGlobalKey);
    return () => window.removeEventListener("keydown", handleGlobalKey);
  }, [isAuthenticated, isBootstrapping, activePage]);

  useEffect(() => {
    if (novels.length > 0 && toolGuardHint) {
      setToolGuardHint(false);
    }
  }, [novels.length, toolGuardHint]);

  const number = new Intl.NumberFormat(locale);
  const latest = isAuthenticated ? novels[0] : undefined;
  const unavailable = shelf.forbidden || (!query.data && query.isError);
  const hasSnapshot = !!query.data && !shelf.forbidden;

  const openDirectCreate = (role: CreateNovelAgentRole = "architect") => {
    if (offline) return;
    if (!isAuthenticated) {
      openAuthPage("login");
      return;
    }
    setToolGuardHint(false);
    setCreateRole(role);
    setCreateDialogOpen(true);
  };

  const startWorkspaceRun = () => {
    if (offline) return;
    if (!isAuthenticated) {
      openAuthPage("login");
      return;
    }
    const trimmedIdea = idea.trim();
    const autoLeadDef = resolveDefaultOrchestrator(homeDefinitions, "workspace");
    const autoInceptionWorkflow = resolveDefaultWorkflow(
      homeWorkflows,
      autoLeadDef,
      "workspace"
    );

    if (orchestrationMode === "workflow" && selectedWorkflowId) {
      const chosenWf = homeWorkflows.find((w) => w.id === selectedWorkflowId);
      const isWorkspaceWf = !chosenWf?.scene || chosenWf.scene !== "chapter";
      const targetNovelId = isWorkspaceWf ? "" : (latest?.id ?? "");
      onOpenNovel(targetNovelId, {
        role: isWorkspaceWf ? "architect" : "writer",
        instruction: trimmedIdea || undefined,
        definitionId: autoLeadDef?.id,
        workflowId: selectedWorkflowId,
        approvalMode,
        autoStart: Boolean(trimmedIdea),
      });
      return;
    }

    const selectedDef =
      orchestrationMode === "manual" && selectedDefinitionId
        ? homeDefinitions.find((item) => item.id === selectedDefinitionId)
        : undefined;

    if (!selectedDef) {
      onOpenNovel("", {
        role: "architect",
        instruction: trimmedIdea || undefined,
        definitionId: autoLeadDef?.id,
        workflowId: autoInceptionWorkflow?.id,
        approvalMode,
        autoStart: Boolean(trimmedIdea),
      });
      return;
    }

    if (isWorkspaceCapableDefinition(selectedDef)) {
      onOpenNovel("", {
        role: "architect",
        instruction: trimmedIdea || undefined,
        definitionId: selectedDef.id,
        approvalMode,
        autoStart: Boolean(trimmedIdea),
      });
      return;
    }

    if (latest) {
      onOpenNovel(latest.id, {
        role: "writer",
        instruction: trimmedIdea || undefined,
        definitionId: selectedDef.id,
        approvalMode,
        autoStart: Boolean(trimmedIdea),
      });
      return;
    }

    onOpenNovel("", {
      role: "architect",
      instruction: trimmedIdea || undefined,
      definitionId: autoLeadDef?.id,
      workflowId: autoInceptionWorkflow?.id,
      approvalMode,
      autoStart: Boolean(trimmedIdea),
    });
  };

  const startWriter = () => {
    if (offline) return;
    if (!isAuthenticated) {
      openAuthPage("login");
      return;
    }
    if (!idea.trim() && latest) {
      const autoLeadDef = resolveDefaultOrchestrator(homeDefinitions, "chapter");
      onOpenNovel(latest.id, {
        role: "writer",
        definitionId: selectedDefinitionId || autoLeadDef?.id,
        workflowId: orchestrationMode === "workflow" ? selectedWorkflowId || undefined : undefined,
        approvalMode,
      });
      return;
    }
    startWorkspaceRun();
  };

  const handleOpenTool = (
    view: "outline" | "worldview" | "analysis" | "knowledge",
    targetNovelId?: string
  ) => {
    if (!isAuthenticated) {
      openAuthPage("login");
      return;
    }
    const resolvedId = targetNovelId ?? latest?.id;
    if (!resolvedId && view !== "knowledge") {
      setToolGuardHint(true);
      if (!offline) {
        setCreateDialogOpen(true);
      }
      return;
    }
    onNavigate(view, resolvedId);
  };

  const handleToggleOnboarding = (visible: boolean) => {
    setShowOnboarding(visible);
    writeStoredFlag(ONBOARDING_HIDDEN_KEY, !visible);
  };

  const handleSelectBlueprint = (ideaText: string) => {
    handleIdeaChange(ideaText);
    if (isAuthenticated) {
      openDirectCreate("architect");
    } else {
      openAuthPage("login");
    }
  };

  const starterChips = [
    { label: t("home.hero.chip1.label"), idea: t("home.hero.chip1.idea") },
    { label: t("home.hero.chip2.label"), idea: t("home.hero.chip2.idea") },
    { label: t("home.hero.chip3.label"), idea: t("home.hero.chip3.idea") },
  ];

  const renderBookshelfContent = (compactRecent = false) => {
    const displayedNovels = compactRecent ? novels.slice(0, 4) : filtered;

    return (
      <section
        className="home-bookshelf home-container"
        aria-labelledby="home-bookshelf-title"
        aria-busy={query.isFetching}
      >
        <div className="home-section-heading">
          <div>
            <h2 id="home-bookshelf-title" tabIndex={-1}>
              {compactRecent ? t("home.hub.recentBooks") : t("home.myBooks")}
            </h2>
            <p>
              {t("home.booksKicker")} · {t("home.booksDescription")}
            </p>
          </div>
          <div className="home-section-actions">
            {compactRecent && novels.length > 0 && (
              <Button
                type="button"
                className="home-button home-button-secondary"
                onClick={() => onSelectPage("books")}
              >
                {t("home.hub.allBooks", number.format(novels.length))}
                <ArrowRight size={15} aria-hidden="true" />
              </Button>
            )}
            {!compactRecent && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  className="home-button home-button-secondary"
                  onClick={() => {
                    setBatchMode((prev) => {
                      const next = !prev;
                      if (!next) setSelectedIds([]);
                      return next;
                    });
                  }}
                  disabled={offline}
                  icon={<CheckSquare size={15} />}
                >
                  {batchMode || selectedIds.length > 0 ? "退出批量" : "批量管理"}
                </Button>
                <Button
                  type="button"
                  className="home-button home-button-primary"
                  onClick={() => openDirectCreate("architect")}
                  disabled={offline}
                  title={offline ? t("home.offlineActionTip") : t("home.quickCreateTip")}
                  icon={<Plus size={16} />}
                >
                  {t("home.quickCreate")}
                </Button>
              </div>
            )}
          </div>
        </div>

        {toolGuardHint && (
          <div className="home-guard-banner" role="status">
            <BookOpen size={17} aria-hidden="true" />
            <span>{t("home.tool.needBook")}</span>
            <button type="button" onClick={() => setToolGuardHint(false)} aria-label={t("home.close")}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        )}

        {!compactRecent && (
          <div className="home-shelf-toolbar">
            <div className="home-filter-group" role="group" aria-label={t("home.filter")}>
              <button
                type="button"
                className={shelf.status === "active" ? "is-active" : ""}
                aria-pressed={shelf.status === "active"}
                onClick={() => shelf.setStatus("active")}
              >
                {t("home.status.active")}
              </button>
              <button
                type="button"
                className={shelf.status === "archived" ? "is-active" : ""}
                aria-pressed={shelf.status === "archived"}
                onClick={() => shelf.setStatus("archived")}
              >
                {t("home.status.archived")}
              </button>
              <button
                type="button"
                className={shelf.status === "deleted" ? "is-active" : ""}
                aria-pressed={shelf.status === "deleted"}
                onClick={() => shelf.setStatus("deleted")}
              >
                回收站
              </button>
            </div>

            <div className="home-search-actions">
              <label className="home-search">
                <Search size={16} aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={shelf.search}
                  onChange={(event) => shelf.setSearch(event.target.value)}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => setSearchFocused(false)}
                  onCompositionStart={searchIme.handleCompositionStart}
                  onCompositionEnd={searchIme.handleCompositionEnd}
                  onKeyDown={(event) => {
                    if (searchIme.shouldBlockKeyAction(event)) return;
                    if (event.key === "Escape" && shelf.search) {
                      event.preventDefault();
                      shelf.setSearch("");
                    }
                  }}
                  placeholder={t("home.search")}
                  aria-label={t("home.search")}
                />
                {shelf.search ? (
                  <button
                    type="button"
                    className="home-search-clear"
                    onClick={() => {
                      shelf.setSearch("");
                      searchInputRef.current?.focus();
                    }}
                    aria-label={t("home.clearSearch")}
                    title={t("home.clearSearch")}
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                ) : !searchFocused ? (
                  <kbd className="home-search-kbd" aria-hidden="true">
                    /
                  </kbd>
                ) : null}
              </label>

              <div className="home-view-switch" role="group" aria-label={t("home.view.grid")}>
                <button
                  type="button"
                  className={viewMode === "grid" ? "is-active" : ""}
                  aria-pressed={viewMode === "grid"}
                  aria-label={t("home.view.grid")}
                  title={t("home.view.grid")}
                  onClick={() => setViewMode("grid")}
                >
                  <LayoutGrid size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={viewMode === "list" ? "is-active" : ""}
                  aria-pressed={viewMode === "list"}
                  aria-label={t("home.view.list")}
                  title={t("home.view.list")}
                  onClick={() => setViewMode("list")}
                >
                  <List size={16} aria-hidden="true" />
                </button>
              </div>

              <Button
                type="button"
                className="home-icon-button"
                variant="ghost"
                onClick={() => void query.refetch()}
                disabled={query.isFetching || offline}
                title={offline ? t("home.offlineActionTip") : t("home.refresh")}
                aria-label={t("home.refresh")}
              >
                <RefreshCw size={17} className={query.isFetching ? "home-spinning" : ""} />
              </Button>
            </div>
          </div>
        )}

        {query.isError && (
          <HomeNotice
            error={query.error}
            stale={hasSnapshot}
            busy={query.isFetching}
            retry={() => void query.refetch()}
          />
        )}

        {!compactRecent && hasSnapshot && (
          <div className="home-shelf-summary">
            <span>
              {t("home.loaded", number.format(novels.length))}
              {query.hasNextPage ? t("home.moreAvailable") : ""}
            </span>
            <span>
              {t(
                "home.loadedWords",
                number.format(novels.reduce((count, novel) => count + novel.word_count, 0))
              )}
            </span>
            {latest && <span>{t("home.lastUpdated", bookDate(latest.updated_at, locale))}</span>}
          </div>
        )}

        {query.isPending && (
          <div className="home-book-grid" role="status" aria-label={t("home.loading")}>
            <SkeletonCard lines={3} showFooter />
            <SkeletonCard lines={3} showFooter />
          </div>
        )}

        {shelf.forbidden && (
          <div className="home-empty">
            <span className="home-empty-icon">
              <BookOpen size={28} />
            </span>
            <h3>{t("home.error.denied")}</h3>
            <p>{t("home.error.hint")}</p>
            <Button type="button" className="home-button home-button-secondary" onClick={() => onSelectPage("docs")}>
              {t("home.nav.docs")}
            </Button>
          </div>
        )}

        {hasSnapshot && displayedNovels.length > 0 && (
          <div className={`home-book-grid${!compactRecent && viewMode === "list" ? " is-list" : ""}`}>
            {displayedNovels.map((novel, index) => (
              <div
                key={novel.id}
                className="home-book-slot inklore-stagger-item"
                style={{ "--stagger-index": index } as CSSProperties}
              >
                <BookCard
                  novel={novel}
                  view={compactRecent ? "grid" : viewMode}
                  selectionMode={!compactRecent && (batchMode || selectedIds.length > 0)}
                  selected={!compactRecent && selectedIds.includes(novel.id)}
                  actionBusy={batchBusy || offline}
                  onToggleSelect={!compactRecent ? toggleSelectNovel : undefined}
                  onOpen={onOpenNovel}
                  onOpenTool={(id, view) => handleOpenTool(view, id)}
                  onEditSettings={(targetNovel) => setEditingNovel(targetNovel)}
                  onArchive={
                    !compactRecent && novel.status === "active"
                      ? (targetNovel) => void executeShelfMutation([targetNovel], "archive")
                      : undefined
                  }
                  onRestore={
                    !compactRecent && (novel.status === "archived" || novel.status === "deleted")
                      ? (targetNovel) => void executeShelfMutation([targetNovel], "restore")
                      : undefined
                  }
                  onDelete={
                    !compactRecent && novel.status !== "deleted"
                      ? (targetNovel) => setConfirmDeleteNovels([targetNovel])
                      : undefined
                  }
                />
              </div>
            ))}
          </div>
        )}

        {hasSnapshot && displayedNovels.length === 0 && (
          <div className="home-empty">
            <span className="home-empty-icon">
              {!compactRecent && shelf.search ? <Search size={28} /> : <BookOpen size={28} />}
            </span>
            <h3>
              {!compactRecent && shelf.search
                ? t("home.searchEmpty")
                : !compactRecent && shelf.status === "deleted"
                  ? "回收站为空"
                  : !compactRecent && shelf.status === "archived"
                    ? t("home.archiveEmpty")
                    : t("home.empty")}
            </h3>
            <p>
              {!compactRecent && shelf.search
                ? t("home.searchEmptyHint")
                : !compactRecent && shelf.status === "deleted"
                  ? "删除的作品会保留 30 天，期间可在此随时恢复。"
                  : !compactRecent && shelf.status === "archived"
                    ? t("home.archiveEmptyHint")
                    : t("home.emptyHint")}
            </p>
            <div className="home-empty-actions">
              {!compactRecent && shelf.search ? (
                <>
                  <Button
                    type="button"
                    className="home-button home-button-secondary"
                    onClick={() => shelf.setSearch("")}
                  >
                    {t("home.clearSearch")}
                  </Button>
                  {query.hasNextPage && (
                    <Button
                      type="button"
                      className="home-button home-button-primary"
                      onClick={() => void query.fetchNextPage()}
                      loading={query.isFetchingNextPage}
                      disabled={query.isFetching || offline}
                    >
                      {t("home.loadMore")}
                    </Button>
                  )}
                </>
              ) : !compactRecent && (shelf.status === "archived" || shelf.status === "deleted") ? (
                <Button
                  type="button"
                  className="home-button home-button-secondary"
                  onClick={() => shelf.setStatus("active")}
                >
                  {t("home.backToActive")}
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    className="home-button home-button-secondary home-hub-action-btn"
                    onClick={() => openDirectCreate("architect")}
                    disabled={offline}
                    title={offline ? t("home.offlineActionTip") : t("home.quickCreateTip")}
                    icon={<Plus size={16} />}
                  >
                    {t("home.quickCreate")}
                  </Button>
                  <Button
                    type="button"
                    className="home-button home-button-primary home-hub-action-btn"
                    onClick={startWriter}
                    disabled={offline}
                    title={offline ? t("home.offlineActionTip") : t("home.newBookTip")}
                    icon={<Sparkles size={16} />}
                  >
                    {t("home.newBook")}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {!compactRecent && hasSnapshot && !query.hasNextPage && novels.length > 0 && (
          <p className="home-all-loaded">{t("home.allLoaded", number.format(novels.length))}</p>
        )}

        {!compactRecent && query.hasNextPage && !shelf.forbidden && (
          <div className="home-load-more">
            <Button
              type="button"
              className="home-button home-button-secondary"
              onClick={() => void query.fetchNextPage()}
              loading={query.isFetchingNextPage}
              disabled={query.isFetching || offline}
            >
              {t("home.loadMore")}
            </Button>
            <small>{t("home.searchScope")}</small>
          </div>
        )}
      </section>
    );
  };

  const renderActivePage = () => {
    if (isBootstrapping) {
      return (
        <section className="home-container home-bootstrap" aria-busy="true" aria-label={t("home.bootstrapping")}>
          <div className="home-bootstrap-head">
            <span className="home-loading-orbit" aria-hidden="true" />
            <span>{t("home.bootstrapping")}</span>
          </div>
          <div className="home-bootstrap-grid">
            <SkeletonCard lines={4} showFooter />
            <SkeletonCard lines={3} showFooter />
          </div>
        </section>
      );
    }

    if (activePage === "features") {
      return (
        <HomeFeaturesSection
          onSelectBlueprint={handleSelectBlueprint}
          onOpenWorkflow={() => onSelectPage("workflow")}
        />
      );
    }

    if (activePage === "workflow") {
      return (
        <HomeWorkflowSection
          onCreate={startWriter}
          onOpenDocs={() => onSelectPage("docs")}
        />
      );
    }

    if (activePage === "docs") {
      return (
        <HomeDocsPage
          isAuthenticated={isAuthenticated}
          onRestoreOnboarding={() => handleToggleOnboarding(true)}
          onStartGuide={startWriter}
          onBackHome={() => onSelectPage("home")}
        />
      );
    }

    if (activePage === "faq") {
      return (
        <HomeFaqSection
          onCreate={startWriter}
          onOpenDocs={() => onSelectPage("docs")}
        />
      );
    }

    if (activePage === "books") {
      return renderBookshelfContent(false);
    }

    // activePage === "home"
    if (!isAuthenticated) {
      return (
        <>
          <section className="home-hero home-container" aria-labelledby="home-title">
            <div className="home-hero-copy">
              <h1 id="home-title">
                {t("home.titleFirst")}
                <br />
                <em>{t("home.titleSecond")}</em>
                <span className="home-title-period">。</span>
              </h1>
              <p className="home-hero-description">{t("home.description")}</p>

              <div className="home-composer">
                <div className="home-composer-heading">
                  <Feather size={16} aria-hidden="true" />
                  <label htmlFor="home-idea">{t("home.ideaLabel")}</label>
                  <span>{t("home.ideaBadge")}</span>
                </div>
                <textarea
                  id="home-idea"
                  value={idea}
                  onChange={(event) => handleIdeaChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                      event.preventDefault();
                      if (!offline) startWriter();
                    }
                  }}
                  rows={3}
                  placeholder={t("home.ideaPlaceholder")}
                />
                <div className="home-starter-chips" aria-label={t("home.hero.chipsLabel")}>
                  {starterChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      className="home-starter-chip"
                      onClick={() => handleIdeaChange(chip.idea)}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <div className="home-composer-footer">
                  <Button
                    type="button"
                    className="home-composer-submit"
                    variant="ghost"
                    onClick={startWriter}
                    disabled={offline}
                    title={offline ? t("home.offlineActionTip") : t("home.startWithIdea")}
                    aria-label={t("home.startWithIdea")}
                  >
                    <ArrowRight size={19} />
                  </Button>
                </div>
              </div>

              <div className="home-hero-actions">
                <Button
                  type="button"
                  className="home-button home-button-primary"
                  onClick={startWriter}
                  disabled={offline}
                  title={offline ? t("home.offlineActionTip") : undefined}
                  icon={<Sparkles size={17} />}
                >
                  {t("home.newBook")}
                </Button>
                <Button
                  type="button"
                  className="home-button home-button-secondary"
                  onClick={() => onSelectPage("features")}
                >
                  {t("home.hero.exploreFeatures")}
                </Button>
                <button
                  type="button"
                  className="home-text-button"
                  onClick={() => onSelectPage("docs")}
                >
                  {t("home.nav.docs")}
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </div>

              <p className="home-hero-footnote">{t("home.authorControl")}</p>
            </div>

            <div className="home-hero-visual">
              <HomeIllustration onTryLogin={() => openAuthPage("login")} />
            </div>
          </section>

          <HomeProofStrip />
        </>
      );
    }

    return (
      <>
        <HomeWorkspaceHub
          displayName={principal?.display_name || t("home.author")}
          idea={idea}
          onIdeaChange={handleIdeaChange}
          onStartWriter={startWorkspaceRun}
          onOpenDirectCreate={openDirectCreate}
          onOpenDocs={() => onSelectPage("docs")}
          latestNovel={latest}
          novelsCount={novels.length}
          loading={query.isPending}
          unavailable={unavailable}
          offline={offline}
          showChecklist={showOnboarding}
          onToggleChecklist={handleToggleOnboarding}
          onOpenNovel={(id) => onOpenNovel(id)}
          onOpenTool={(view, id) => handleOpenTool(view, id)}
          models={homeModels}
          modelsLoaded={homeModelsLoaded}
          modelsError={homeModelsError}
          definitions={homeDefinitions}
          workflows={homeWorkflows}
          orchestrationMode={orchestrationMode}
          selectedDefinitionId={selectedDefinitionId}
          selectedWorkflowId={selectedWorkflowId}
          onSelectAutoMode={() => {
            setOrchestrationMode("auto");
            setSelectedDefinitionId("");
            setSelectedWorkflowId("");
          }}
          onSelectDefinition={(id) => {
            setOrchestrationMode("manual");
            setSelectedDefinitionId(id);
            setSelectedWorkflowId("");
          }}
          onSelectWorkflow={(id) => {
            if (!id) {
              setOrchestrationMode("auto");
              setSelectedWorkflowId("");
            } else {
              setOrchestrationMode("workflow");
              setSelectedWorkflowId(id);
            }
          }}
          approvalMode={approvalMode}
          onSelectApprovalMode={setApprovalMode}
          onOpenAgentSettings={onOpenAgentSettings}
        />
        {renderBookshelfContent(true)}
      </>
    );
  };

  return (
    <div className="creator-home" lang={locale}>
      <a
        className="home-skip"
        href="#home-main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("home-main")?.focus();
        }}
      >
        {t("home.skip")}
      </a>

      <HomeHeader
        activePage={activePage}
        onSelectPage={onSelectPage}
        onOpenAgentSettings={onOpenAgentSettings}
      />

      <main id="home-main" className="home-main-stage" tabIndex={-1}>
        {offline && (
          <div className="home-offline" role="status">
            <WifiOff size={17} aria-hidden="true" />
            <span>{t("home.offline")}</span>
          </div>
        )}

        {renderActivePage()}
      </main>

      <HomeFooter
        isAuthenticated={isAuthenticated}
        onSelectPage={onSelectPage}
        onStartGuide={startWriter}
        onOpenDirectCreate={isAuthenticated ? () => openDirectCreate("architect") : undefined}
        onOpenTool={(view) => handleOpenTool(view)}
      />

      <CreateNovelDialog
        open={createDialogOpen}
        summary={idea}
        client={shelf.client}
        offline={offline}
        defaultRole={createRole}
        onClose={() => setCreateDialogOpen(false)}
        onCreated={(novel, role, summaryText) => {
          setCreateDialogOpen(false);
          handleIdeaChange("");
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
          onOpenNovel(novel.id, {
            role,
            instruction: summaryText.trim() || undefined,
            definitionId: selectedDefinitionId || undefined,
            approvalMode,
          });
        }}
      />

      <NovelSettingsModal
        open={editingNovel !== null}
        novel={editingNovel}
        offline={offline}
        onClose={() => setEditingNovel(null)}
        onSaved={(updated) => {
          setEditingNovel(updated);
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
        }}
        onCopied={() => {
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
        }}
        onArchived={() => {
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
        }}
        onRestored={() => {
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
        }}
        onDeleted={() => {
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
        }}
      />

      {activePage === "books" && (batchMode || selectedIds.length > 0) && (() => {
        const selectedNovels = filtered.filter((item) => selectedIds.includes(item.id));
        const allSelected =
          filtered.length > 0 && filtered.every((item) => selectedIds.includes(item.id));
        return (
          <div className="home-batch-pill-wrap" role="region" aria-label="书架批量操作栏">
            <div className="home-batch-pill">
              <span className="home-batch-count">
                已选 <strong className="tabular-nums">{selectedIds.length}</strong> 部
              </span>
              <button
                type="button"
                className="home-batch-btn"
                disabled={filtered.length === 0 || batchBusy}
                onClick={() =>
                  setSelectedIds(allSelected ? [] : filtered.map((item) => item.id))
                }
              >
                {allSelected ? "取消全选" : `全选当前 (${filtered.length})`}
              </button>
              {shelf.status === "active" && (
                <button
                  type="button"
                  className="home-batch-btn"
                  disabled={selectedNovels.length === 0 || batchBusy || offline}
                  onClick={() => void executeShelfMutation(selectedNovels, "archive")}
                >
                  <Archive size={13} aria-hidden="true" />
                  <span>批量归档</span>
                </button>
              )}
              {(shelf.status === "archived" || shelf.status === "deleted") && (
                <button
                  type="button"
                  className="home-batch-btn is-primary"
                  disabled={selectedNovels.length === 0 || batchBusy || offline}
                  onClick={() => void executeShelfMutation(selectedNovels, "restore")}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>批量恢复</span>
                </button>
              )}
              {shelf.status !== "deleted" && (
                <button
                  type="button"
                  className="home-batch-btn is-danger"
                  disabled={selectedNovels.length === 0 || batchBusy || offline}
                  onClick={() => setConfirmDeleteNovels(selectedNovels)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>批量删除</span>
                </button>
              )}
              <button
                type="button"
                className="home-batch-btn"
                disabled={batchBusy}
                onClick={() => {
                  setBatchMode(false);
                  setSelectedIds([]);
                }}
              >
                退出
              </button>
            </div>
          </div>
        );
      })()}

      <Modal
        open={confirmDeleteNovels !== null && confirmDeleteNovels.length > 0}
        onClose={() => {
          if (!batchBusy) setConfirmDeleteNovels(null);
        }}
        maxWidth="md"
        title={
          confirmDeleteNovels && confirmDeleteNovels.length > 1
            ? `确认删除选中的 ${confirmDeleteNovels.length} 部作品`
            : "确认移至回收站"
        }
        subtitle="删除后的作品将在回收站保留 30 天，期间可随时恢复"
        footer={
          <div className="flex items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              disabled={batchBusy}
              onClick={() => setConfirmDeleteNovels(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              icon={<Trash2 className="w-3.5 h-3.5" />}
              loading={batchBusy}
              disabled={offline || !confirmDeleteNovels?.length}
              onClick={() =>
                confirmDeleteNovels && void executeShelfMutation(confirmDeleteNovels, "delete")
              }
            >
              确认移至回收站
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-xs text-[var(--text-secondary)]">
          <div className="flex items-start gap-2.5 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-[var(--status-danger)]">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              以下作品将从「创作中 / 已归档」移除并转入「回收站」（章节、大纲与世界观设定均完整保留 30 天）：
            </span>
          </div>
          <ul className="max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
            {(confirmDeleteNovels ?? []).map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2 text-[var(--text-primary)]">
                <span className="truncate font-semibold">《{item.title}》</span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  {number.format(item.word_count)} 字
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Modal>
    </div>
  );
}

export function HomeRoute(props: HomeRouteProps) {
  const { snapshot } = useCreatorSession();
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    [snapshot.sessionEpoch]
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <QueryClientProvider client={client}>
      <HomePage {...props} />
    </QueryClientProvider>
  );
}
