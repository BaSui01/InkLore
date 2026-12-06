import { Activity, ArrowUpRight, BookOpen, Clock3, Globe, Layers } from "lucide-react";
import { type Novel } from "@inklore/contracts";
import { NovelProgress } from "../NovelProgress";
import { useI18n } from "@inklore/i18n";

export function bookDate(value: string, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(locale, {
        timeZone: "Asia/Shanghai",
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(date);
}

export interface BookCardProps {
  novel: Novel;
  view?: "grid" | "list";
  onOpen: (id: string) => void;
  onOpenTool?: (id: string, view: "outline" | "worldview" | "analysis") => void;
}

export function BookCard({ novel, view = "grid", onOpen, onOpenTool }: BookCardProps) {
  const { t, locale } = useI18n();

  return (
    <article className={`home-book-card${view === "list" ? " is-list" : ""}`}>
      {view === "grid" && (
        <div className="home-book-cover" aria-hidden="true">
          <span className="home-book-spine" />
          <BookOpen size={22} strokeWidth={1.2} />
          <strong>{novel.title}</strong>
          <span>{novel.category || t("home.uncategorized")}</span>
          <i />
        </div>
      )}
      <div className="home-book-detail">
        <div className="home-book-meta">
          <span>{novel.category || t("home.uncategorized")}</span>
          <span className="home-status">{t(`home.status.${novel.status}`)}</span>
        </div>

        <h3>{novel.title}</h3>
        <p>{novel.summary || t("home.noSummary")}</p>
        <NovelProgress novel={novel} />

        <div className="home-book-bottom">
          <button
            type="button"
            className="home-book-continue"
            onClick={() => onOpen(novel.id)}
            aria-label={t("home.openBook", novel.title)}
          >
            {t("home.continue")}
            <ArrowUpRight size={15} aria-hidden="true" />
          </button>

          {onOpenTool && (
            <div className="home-book-tools" role="group" aria-label={t("home.toolsNavigation")}>
              <button
                type="button"
                onClick={() => onOpenTool(novel.id, "outline")}
                title={t("home.tool.outline")}
              >
                <Layers size={13} aria-hidden="true" />
                <span>{t("home.tool.outline")}</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTool(novel.id, "worldview")}
                title={t("home.tool.worldview")}
              >
                <Globe size={13} aria-hidden="true" />
                <span>{t("home.tool.worldview")}</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTool(novel.id, "analysis")}
                title={t("home.tool.analysis")}
              >
                <Activity size={13} aria-hidden="true" />
                <span>{t("home.tool.analysis")}</span>
              </button>
            </div>
          )}
        </div>

        <small className="home-book-date">
          <Clock3 size={12} aria-hidden="true" />
          <time dateTime={novel.updated_at}>{bookDate(novel.updated_at, locale)}</time>
          {t("home.beijingTime")}
        </small>
      </div>
    </article>
  );
}
