import { useEffect, useState } from "react";
import { BookOpen, Feather, Languages, LogOut, Menu, Moon, Plus, Sun, X } from "lucide-react";
import { Button, useTheme } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { useCreatorSession } from "../../context/CreatorSessionContext";
import { HomeNotice } from "./HomeNotice";

export function scrollHomeSection(id: string) {
  const section = document.getElementById(id);
  section?.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
  section?.focus({ preventScroll: true });
}

export interface HomeHeaderProps {
  offline?: boolean;
  onOpenDocs: () => void;
  onQuickCreate?: () => void;
}

export function HomeHeader({ offline = false, onOpenDocs, onQuickCreate }: HomeHeaderProps) {
  const { t, locale, setLocale } = useI18n();
  const { mode, setMode } = useTheme();
  const { principal, logout, isAuthenticated, openAuthPage } = useCreatorSession();
  const [menu, setMenu] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menu]);

  const signOut = async () => {
    if (leaving) return;
    setLeaving(true);
    setError(null);
    try {
      await logout();
      setMenu(false);
    } catch (cause) {
      setError(cause);
    } finally {
      setLeaving(false);
    }
  };

  const go = (id: string) => {
    scrollHomeSection(id);
    setMenu(false);
  };

  return (
    <>
      <header className="home-header">
        <div className="home-header-inner">
          <button
            type="button"
            className="home-brand"
            onClick={() => go("home-main")}
            aria-label={t("home.brandHome")}
          >
            <span className="home-brand-mark" aria-hidden="true">
              <Feather size={22} strokeWidth={1.5} />
            </span>
            <span>
              {t("home.brand")}
              <small>{t("home.brandCaption")}</small>
            </span>
          </button>

          <nav
            className={`home-navigation${menu ? " is-open" : ""}`}
            id="home-navigation"
            aria-label={t("home.navigation")}
          >
            {isAuthenticated ? (
              <>
                <button type="button" className="is-current" onClick={() => go("home-main")} aria-current="page">
                  {t("home.nav.workspace")}
                </button>
                <button type="button" onClick={() => go("home-bookshelf")}>
                  {t("home.nav.books")}
                </button>
                <button type="button" onClick={() => go("home-features")}>
                  {t("home.nav.features")}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="is-current" onClick={() => go("home-main")} aria-current="page">
                  {t("home.nav.home")}
                </button>
                <button type="button" onClick={() => go("home-features")}>
                  {t("home.nav.features")}
                </button>
                <button type="button" onClick={() => go("home-guide")}>
                  {t("home.nav.workflow")}
                </button>
                <button type="button" onClick={() => go("home-faq")}>
                  {t("home.nav.faq")}
                </button>
              </>
            )}
            <button
              type="button"
              className="home-nav-docs-btn"
              onClick={() => {
                setMenu(false);
                onOpenDocs();
              }}
            >
              <BookOpen size={15} aria-hidden="true" />
              {t("home.nav.docs")}
            </button>
            {isAuthenticated && (
              <button
                type="button"
                className="home-mobile-logout"
                onClick={() => void signOut()}
                disabled={leaving}
              >
                {t("home.logout")}
              </button>
            )}
          </nav>

          <div className="home-header-actions">
            <Button
              type="button"
              variant="ghost"
              className="home-icon-button"
              title={t("home.language")}
              aria-label={t("home.language")}
              onClick={() => setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")}
            >
              <Languages size={18} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="home-icon-button"
              title={t(mode === "light" ? "home.dark" : "home.light")}
              aria-label={t(mode === "light" ? "home.dark" : "home.light")}
              onClick={() => setMode(mode === "light" ? "dark" : "light")}
            >
              {mode === "light" ? <Moon size={18} /> : <Sun size={18} />}
            </Button>

            {isAuthenticated ? (
              <>
                {onQuickCreate && (
                  <Button
                    type="button"
                    className="home-button home-button-primary home-header-create"
                    onClick={onQuickCreate}
                    disabled={offline}
                    title={offline ? t("home.offlineActionTip") : t("home.quickCreate")}
                    icon={<Plus size={16} />}
                  >
                    {t("home.quickCreate")}
                  </Button>
                )}
                <span className="home-account" title={principal?.display_name || t("home.author")}>
                  <span className="home-avatar" aria-hidden="true">
                    {Array.from(principal?.display_name || t("home.author"))[0]}
                  </span>
                  <span>{principal?.display_name || t("home.author")}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  className="home-icon-button home-logout"
                  aria-label={t("home.logout")}
                  title={t("home.logout")}
                  disabled={leaving}
                  onClick={() => void signOut()}
                >
                  <LogOut size={17} />
                </Button>
              </>
            ) : (
              <Button
                type="button"
                className="home-button home-button-primary"
                onClick={() => openAuthPage("login")}
              >
                {t("home.login")}
              </Button>
            )}

            <Button
              type="button"
              variant="ghost"
              className="home-icon-button home-menu-toggle"
              aria-controls="home-navigation"
              aria-expanded={menu}
              aria-label={t(menu ? "home.closeMenu" : "home.openMenu")}
              onClick={() => setMenu((prev) => !prev)}
            >
              {menu ? <X size={21} /> : <Menu size={21} />}
            </Button>
          </div>
        </div>
      </header>
      {error != null && (
        <div className="home-container">
          <HomeNotice error={error} retry={() => setError(null)} />
        </div>
      )}
    </>
  );
}
