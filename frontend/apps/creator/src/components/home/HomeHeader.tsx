import { useEffect, useRef, useState } from "react";
import { ChevronDown, Feather, Languages, LogOut, Menu, Moon, Settings, Sun, X } from "lucide-react";
import { Button, useTheme } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { useCreatorSession } from "../../context/CreatorSessionContext";
import { type HomePageView } from "../../navigation";
import { HomeNotice } from "./HomeNotice";
import { ProfileSettingsModal } from "./ProfileSettingsModal";

export function scrollHomeTop() {
  window.scrollTo({
    top: 0,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}

export interface HomeHeaderProps {
  activePage: HomePageView;
  onSelectPage: (page: HomePageView) => void;
}

export function HomeHeader({ activePage, onSelectPage }: HomeHeaderProps) {
  const { t, locale, setLocale } = useI18n();
  const { mode, setMode } = useTheme();
  const { principal, profile, logout, isAuthenticated, openAuthPage } = useCreatorSession();
  const [menu, setMenu] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const displayName = profile?.display_name || principal?.display_name || t("home.author");
  const avatarUrl = (profile?.avatar_url ?? principal?.avatar_url ?? "").trim();

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUrl]);

  useEffect(() => {
    if (!menu && !accountMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
        setAccountMenuOpen(false);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (accountMenuOpen && !accountMenuRef.current?.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [menu, accountMenuOpen]);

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

  const navTabs: Array<{ id: HomePageView; label: string }> = isAuthenticated
    ? [
        { id: "home", label: t("home.nav.workspace") },
        { id: "books", label: t("home.nav.books") },
        { id: "features", label: t("home.nav.features") },
        { id: "workflow", label: t("home.nav.workflow") },
        { id: "docs", label: t("home.nav.docs") },
      ]
    : [
        { id: "home", label: t("home.nav.home") },
        { id: "features", label: t("home.nav.features") },
        { id: "workflow", label: t("home.nav.workflow") },
        { id: "docs", label: t("home.nav.docs") },
        { id: "faq", label: t("home.nav.faq") },
      ];

  const handleSelect = (page: HomePageView) => {
    setMenu(false);
    onSelectPage(page);
    scrollHomeTop();
  };

  return (
    <>
      <header className="home-header">
        <div className="home-header-inner">
          <button
            type="button"
            className="home-brand"
            onClick={() => handleSelect("home")}
            aria-label={t("home.brandHome")}
          >
            <span className="home-brand-mark" aria-hidden="true">
              <Feather size={20} strokeWidth={1.6} />
            </span>
            <span className="home-brand-name">{t("home.brand")}</span>
          </button>

          <nav
            className={`home-navigation${menu ? " is-open" : ""}`}
            id="home-navigation"
            aria-label={t("home.navigation")}
          >
            <div className="home-nav-track">
              {navTabs.map((tab) => {
                const active = activePage === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    className={active ? "is-current" : ""}
                    aria-current={active ? "page" : undefined}
                    onClick={() => handleSelect(tab.id)}
                  >
                    {tab.label}
                  </button>
                );
              })}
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
            </div>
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
              <div ref={accountMenuRef} className="home-account-menu">
                <button
                  type="button"
                  className={`home-account-trigger${accountMenuOpen ? " is-open" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={accountMenuOpen}
                  aria-label={t("home.profile.settings")}
                  onClick={() => setAccountMenuOpen((prev) => !prev)}
                >
                  <span className="home-avatar" aria-hidden="true">
                    {avatarUrl && !avatarFailed ? (
                      <img
                        src={avatarUrl}
                        alt={displayName}
                        className="home-avatar-img"
                        onError={() => setAvatarFailed(true)}
                      />
                    ) : (
                      Array.from(displayName)[0]
                    )}
                  </span>
                  <span className="home-account-name">{displayName}</span>
                  <ChevronDown size={14} className="home-account-chevron" aria-hidden="true" />
                </button>

                {accountMenuOpen && (
                  <div className="home-account-dropdown" role="menu" aria-label={t("home.profile.settings")}>
                    <div className="home-account-dropdown-head">
                      <span className="home-avatar" aria-hidden="true">
                        {avatarUrl && !avatarFailed ? (
                          <img
                            src={avatarUrl}
                            alt={displayName}
                            className="home-avatar-img"
                            onError={() => setAvatarFailed(true)}
                          />
                        ) : (
                          Array.from(displayName)[0]
                        )}
                      </span>
                      <div className="home-account-dropdown-meta">
                        <strong>{displayName}</strong>
                        {profile?.email ? <span>{profile.email}</span> : null}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      className="home-account-dropdown-item"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setProfileModalOpen(true);
                      }}
                    >
                      <Settings size={15} aria-hidden="true" />
                      <span>{t("home.profile.settings")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="home-account-dropdown-item is-danger"
                      disabled={leaving}
                      onClick={() => {
                        setAccountMenuOpen(false);
                        void signOut();
                      }}
                    >
                      <LogOut size={15} aria-hidden="true" />
                      <span>{t("home.logout")}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <Button
                type="button"
                className="home-button home-button-primary home-button-sm"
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
              {menu ? <X size={20} /> : <Menu size={20} />}
            </Button>
          </div>
        </div>
      </header>
      {error != null && (
        <div className="home-container">
          <HomeNotice error={error} retry={() => setError(null)} />
        </div>
      )}
      {isAuthenticated && (
        <ProfileSettingsModal
          open={profileModalOpen}
          onClose={() => setProfileModalOpen(false)}
        />
      )}
    </>
  );
}
