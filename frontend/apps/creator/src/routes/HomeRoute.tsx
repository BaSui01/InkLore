import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Feather,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  WifiOff,
  X,
} from "lucide-react";
import { Button, SkeletonCard, isImeComposing, useImeComposition } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { useHomeBookshelf } from "../domains/content/useHomeBookshelf";
import { HomeHeader, scrollHomeSection } from "../components/home/HomeHeader";
import { HomeNotice } from "../components/home/HomeNotice";
import { BookCard, bookDate } from "../components/home/BookCard";
import { HomeIllustration, HomeFeatures } from "../components/home/HomeShowcase";
import { HomeWorkspaceHub } from "../components/home/HomeWorkspaceHub";
import { HomeDocsDrawer } from "../components/home/HomeDocsDrawer";
import { HomeFooter } from "../components/home/HomeFooter";
import { CreateNovelDialog } from "../components/home/CreateNovelDialog";
import { useCreatorSession } from "../context/CreatorSessionContext";
import "../components/home/home.css";

export interface HomeRouteProps {
  idea: string;
  onIdeaChange: (idea: string) => void;
  onOpenNovel: (novelId: string) => void;
  onNavigate: (view: "outline" | "worldview" | "analysis" | "agent-guide", novelId?: string) => void;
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

function HomePage({ onOpenNovel, onNavigate, idea, onIdeaChange }: HomeRouteProps) {
  const { t, locale } = useI18n();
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
  const [docsOpen, setDocsOpen] = useState(false);
  const [toolGuardHint, setToolGuardHint] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(() => !readStoredFlag(ONBOARDING_HIDDEN_KEY));
  const [showAuthTour, setShowAuthTour] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchIme = useImeComposition();
  const hydratedDraftRef = useRef(false);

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
    if (!isAuthenticated || isBootstrapping) return;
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
  }, [isAuthenticated, isBootstrapping]);

  useEffect(() => {
    if (novels.length > 0 && toolGuardHint) {
      setToolGuardHint(false);
    }
  }, [novels.length, toolGuardHint]);

  const number = new Intl.NumberFormat(locale);
  const latest = isAuthenticated ? novels[0] : undefined;
  const unavailable = shelf.forbidden || (!query.data && query.isError);
  const hasSnapshot = !!query.data && !shelf.forbidden;

  const startGuide = () => {
    if (offline) return;
    if (isAuthenticated) onNavigate("agent-guide");
    else openAuthPage("login");
  };

  const openDirectCreate = () => {
    if (offline) return;
    if (!isAuthenticated) {
      openAuthPage("login");
      return;
    }
    setToolGuardHint(false);
    setCreateDialogOpen(true);
  };

  const handleOpenTool = (view: "outline" | "worldview" | "analysis", targetNovelId?: string) => {
    if (!isAuthenticated) {
      openAuthPage("login");
      return;
    }
    const resolvedId = targetNovelId ?? latest?.id;
    if (!resolvedId) {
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
      if (!offline) onNavigate("agent-guide");
    } else {
      openAuthPage("login");
    }
  };

  const starterChips = [
    { label: t("home.hero.chip1.label"), idea: t("home.hero.chip1.idea") },
    { label: t("home.hero.chip2.label"), idea: t("home.hero.chip2.idea") },
    { label: t("home.hero.chip3.label"), idea: t("home.hero.chip3.idea") },
  ];

  return (
    <div className="creator-home" lang={locale}>
      <a
        className="home-skip"
        href="#home-main"
        onClick={(event) => {
          event.preventDefault();
          scrollHomeSection("home-main");
        }}
      >
        {t("home.skip")}
      </a>

      <HomeHeader
        offline={offline}
        onOpenDocs={() => setDocsOpen(true)}
        onQuickCreate={isAuthenticated ? openDirectCreate : undefined}
      />

      <main id="home-main" tabIndex={-1}>
        {offline && (
          <div className="home-offline" role="status">
            <WifiOff size={17} aria-hidden="true" />
            <span>{t("home.offline")}</span>
          </div>
        )}

        {isBootstrapping ? (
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
        ) : !isAuthenticated ? (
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
                        if (!offline) startGuide();
                      }
                    }}
                    rows={3}
                    placeholder={t("home.ideaPlaceholder")}
                    aria-describedby="home-idea-help"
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
                    <small id="home-idea-help">
                      <Sparkles size={14} aria-hidden="true" />
                      {t("home.ideaHelp")}
                    </small>
                    <Button
                      type="button"
                      className="home-composer-submit"
                      variant="ghost"
                      onClick={startGuide}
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
                    onClick={startGuide}
                    disabled={offline}
                    title={offline ? t("home.offlineActionTip") : undefined}
                    icon={<Sparkles size={17} />}
                  >
                    {t("home.newBook")}
                  </Button>
                  <Button
                    type="button"
                    className="home-button home-button-secondary"
                    onClick={() => scrollHomeSection("home-guide")}
                  >
                    {t("home.startGuide")}
                  </Button>
                  <button
                    type="button"
                    className="home-text-button"
                    onClick={() => setDocsOpen(true)}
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

            <HomeFeatures
              isAuthenticated={false}
              onCreate={startGuide}
              onSelectBlueprint={handleSelectBlueprint}
              onOpenDocs={() => setDocsOpen(true)}
            />
          </>
        ) : (
          <>
            <HomeWorkspaceHub
              displayName={principal?.display_name || t("home.author")}
              idea={idea}
              onIdeaChange={handleIdeaChange}
              onStartGuide={startGuide}
              onOpenDirectCreate={openDirectCreate}
              onOpenDocs={() => setDocsOpen(true)}
              latestNovel={latest}
              novelsCount={novels.length}
              loading={query.isPending}
              unavailable={unavailable}
              offline={offline}
              showChecklist={showOnboarding}
              onToggleChecklist={handleToggleOnboarding}
              onOpenNovel={onOpenNovel}
              onOpenTool={(view, id) => handleOpenTool(view, id)}
            />

            <section
              className="home-bookshelf home-container"
              aria-labelledby="home-bookshelf-title"
              aria-busy={query.isFetching}
            >
              <div className="home-section-heading">
                <div>
                  <h2 id="home-bookshelf-title" tabIndex={-1}>
                    <span id="home-bookshelf" />
                    {t("home.myBooks")}
                  </h2>
                  <p>
                    {t("home.booksKicker")} · {t("home.booksDescription")}
                  </p>
                </div>
                <div className="home-section-actions">
                  <Button
                    type="button"
                    className="home-button home-button-secondary"
                    onClick={openDirectCreate}
                    disabled={offline}
                    title={offline ? t("home.offlineActionTip") : undefined}
                    icon={<Plus size={16} />}
                  >
                    {t("home.quickCreate")}
                  </Button>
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

              {query.isError && (
                <HomeNotice
                  error={query.error}
                  stale={hasSnapshot}
                  busy={query.isFetching}
                  retry={() => void query.refetch()}
                />
              )}

              {hasSnapshot && (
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
                  <Button type="button" className="home-button home-button-secondary" onClick={() => setDocsOpen(true)}>
                    {t("home.nav.docs")}
                  </Button>
                </div>
              )}

              {hasSnapshot && filtered.length > 0 && (
                <div className={`home-book-grid${viewMode === "list" ? " is-list" : ""}`}>
                  {filtered.map((novel, index) => (
                    <div
                      key={novel.id}
                      className="home-book-slot inklore-stagger-item"
                      style={{ "--stagger-index": index } as CSSProperties}
                    >
                      <BookCard
                        novel={novel}
                        view={viewMode}
                        onOpen={onOpenNovel}
                        onOpenTool={(id, view) => handleOpenTool(view, id)}
                      />
                    </div>
                  ))}
                </div>
              )}

              {hasSnapshot && filtered.length === 0 && (
                <div className="home-empty">
                  <span className="home-empty-icon">
                    {shelf.search ? <Search size={28} /> : <BookOpen size={28} />}
                  </span>
                  <h3>
                    {t(
                      shelf.search
                        ? "home.searchEmpty"
                        : shelf.status === "archived"
                          ? "home.archiveEmpty"
                          : "home.empty"
                    )}
                  </h3>
                  <p>
                    {t(
                      shelf.search
                        ? "home.searchEmptyHint"
                        : shelf.status === "archived"
                          ? "home.archiveEmptyHint"
                          : "home.emptyHint"
                    )}
                  </p>
                  <div className="home-empty-actions">
                    {shelf.search ? (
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
                    ) : shelf.status === "archived" ? (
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
                          className="home-button home-button-primary"
                          onClick={startGuide}
                          disabled={offline}
                          icon={<Sparkles size={16} />}
                        >
                          {t("home.newBook")}
                        </Button>
                        <Button
                          type="button"
                          className="home-button home-button-secondary"
                          onClick={openDirectCreate}
                          disabled={offline}
                          icon={<Plus size={16} />}
                        >
                          {t("home.quickCreate")}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}

              {hasSnapshot && !query.hasNextPage && novels.length > 0 && (
                <p className="home-all-loaded">{t("home.allLoaded", number.format(novels.length))}</p>
              )}

              {query.hasNextPage && !shelf.forbidden && (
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

            <div className="home-container home-tour-toggle-wrap" id="home-features" tabIndex={-1}>
              <button
                type="button"
                className="home-tour-toggle"
                aria-expanded={showAuthTour}
                onClick={() => setShowAuthTour((prev) => !prev)}
              >
                <span>{t(showAuthTour ? "home.hub.toggleShowcaseHide" : "home.hub.toggleShowcaseShow")}</span>
                {showAuthTour ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
              </button>
            </div>

            {showAuthTour && (
              <HomeFeatures
                isAuthenticated={true}
                onCreate={startGuide}
                onOpenDocs={() => setDocsOpen(true)}
              />
            )}
          </>
        )}
      </main>

      <HomeFooter
        isAuthenticated={isAuthenticated}
        onStartGuide={startGuide}
        onOpenDirectCreate={isAuthenticated ? openDirectCreate : undefined}
        onOpenTool={(view) => handleOpenTool(view)}
        onOpenDocs={() => setDocsOpen(true)}
      />

      <CreateNovelDialog
        open={createDialogOpen}
        summary={idea}
        client={shelf.client}
        offline={offline}
        onClose={() => setCreateDialogOpen(false)}
        onCreated={(novel) => {
          setCreateDialogOpen(false);
          handleIdeaChange("");
          void queryClient.invalidateQueries({ queryKey: ["creator-home-books"] });
          onOpenNovel(novel.id);
        }}
      />

      <HomeDocsDrawer
        open={docsOpen}
        onClose={() => setDocsOpen(false)}
        isAuthenticated={isAuthenticated}
        onRestoreOnboarding={() => handleToggleOnboarding(true)}
      />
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
