import { ArrowUpRight, BookOpen, Feather, Languages, Moon, Sun } from "lucide-react";
import { useTheme } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { scrollHomeSection } from "./HomeHeader";

export interface HomeFooterProps {
  isAuthenticated: boolean;
  onStartGuide: () => void;
  onOpenDirectCreate?: () => void;
  onOpenTool: (view: "outline" | "worldview" | "analysis") => void;
  onOpenDocs: () => void;
}

export function HomeFooter({
  isAuthenticated,
  onStartGuide,
  onOpenDirectCreate,
  onOpenTool,
  onOpenDocs,
}: HomeFooterProps) {
  const { t, locale, setLocale } = useI18n();
  const { mode, setMode } = useTheme();

  return (
    <footer className="home-footer-shell">
      <div className="home-container home-footer-grid">
        <div className="home-footer-brand-col">
          <span className="home-footer-brand">
            <Feather size={18} aria-hidden="true" />
            {t("home.brand")}
          </span>
          <p>{t("home.footer")}</p>
          <p className="home-footer-note">{t("home.footer.recoveryNote")}</p>
          <div className="home-footer-toggles">
            <button
              type="button"
              onClick={() => setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")}
              aria-label={t("home.language")}
            >
              <Languages size={14} aria-hidden="true" />
              {locale === "zh-CN" ? "English" : "简体中文"}
            </button>
            <button
              type="button"
              onClick={() => setMode(mode === "light" ? "dark" : "light")}
              aria-label={t(mode === "light" ? "home.dark" : "home.light")}
            >
              {mode === "light" ? <Moon size={14} aria-hidden="true" /> : <Sun size={14} aria-hidden="true" />}
              {t(mode === "light" ? "home.dark" : "home.light")}
            </button>
          </div>
        </div>

        <div className="home-footer-col">
          <h3>{t("home.footer.colStudio")}</h3>
          <button type="button" onClick={() => scrollHomeSection("home-main")}>
            {isAuthenticated ? t("home.nav.workspace") : t("home.nav.home")}
          </button>
          {isAuthenticated && (
            <button type="button" onClick={() => scrollHomeSection("home-bookshelf")}>
              {t("home.myBooks")}
            </button>
          )}
          <button type="button" onClick={onStartGuide}>
            {t("home.newBook")}
          </button>
          {isAuthenticated && onOpenDirectCreate && (
            <button type="button" onClick={onOpenDirectCreate}>
              {t("home.quickCreate")}
            </button>
          )}
        </div>

        <div className="home-footer-col">
          <h3>{t("home.footer.colTools")}</h3>
          <button type="button" onClick={() => onOpenTool("outline")}>
            {t("home.tool.outline")}
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => onOpenTool("worldview")}>
            {t("home.tool.worldview")}
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => onOpenTool("analysis")}>
            {t("home.tool.analysis")}
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        </div>

        <div className="home-footer-col">
          <h3>{t("home.footer.colSupport")}</h3>
          <button type="button" onClick={onOpenDocs}>
            <BookOpen size={13} aria-hidden="true" />
            {t("home.nav.docs")}
          </button>
          {!isAuthenticated && (
            <button type="button" onClick={() => scrollHomeSection("home-faq")}>
              {t("home.nav.faq")}
            </button>
          )}
          <button type="button" onClick={() => scrollHomeSection("home-main")}>
            {t("home.backTop")}
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </footer>
  );
}
