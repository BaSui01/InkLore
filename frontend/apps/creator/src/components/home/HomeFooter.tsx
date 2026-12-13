import { ArrowUpRight, BookOpen, Feather } from "lucide-react";
import { useI18n } from "@inklore/i18n";
import { type HomePageView } from "../../navigation";
import { scrollHomeTop } from "./HomeHeader";

export interface HomeFooterProps {
  isAuthenticated: boolean;
  onSelectPage: (page: HomePageView) => void;
  onStartGuide: () => void;
  onOpenDirectCreate?: () => void;
  onOpenTool: (view: "outline" | "worldview" | "analysis") => void;
}

export function HomeFooter({
  isAuthenticated,
  onSelectPage,
  onStartGuide,
  onOpenDirectCreate,
  onOpenTool,
}: HomeFooterProps) {
  const { t } = useI18n();

  const goPage = (page: HomePageView) => {
    onSelectPage(page);
    scrollHomeTop();
  };

  return (
    <footer className="home-footer-shell">
      <div className="home-container home-footer-grid">
        <div className="home-footer-brand-col">
          <span className="home-footer-brand">
            <Feather size={18} aria-hidden="true" />
            {t("home.brand")}
          </span>
          <p>{t("home.footer")}</p>
        </div>

        <div className="home-footer-col">
          <h3>{t("home.footer.colStudio")}</h3>
          <button type="button" onClick={() => goPage("home")}>
            {isAuthenticated ? t("home.nav.workspace") : t("home.nav.home")}
          </button>
          {isAuthenticated && (
            <button type="button" onClick={() => goPage("books")}>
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
          <button type="button" onClick={() => goPage("docs")}>
            <BookOpen size={13} aria-hidden="true" />
            {t("home.nav.docs")}
          </button>
          <button type="button" onClick={() => goPage("features")}>
            {t("home.nav.features")}
          </button>
          <button type="button" onClick={() => goPage("workflow")}>
            {t("home.nav.workflow")}
          </button>
          <button type="button" onClick={() => goPage("faq")}>
            {t("home.nav.faq")}
          </button>
        </div>
      </div>
    </footer>
  );
}
