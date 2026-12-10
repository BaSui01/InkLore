import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, BookOpen, Clock3, Globe, Layers, Library, Settings2 } from "lucide-react";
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
  onOpenTool?: (id: string, view: "outline" | "worldview" | "analysis" | "knowledge") => void;
  onEditSettings?: (novel: Novel) => void;
}

export function BookCard({ novel, view = "grid", onOpen, onOpenTool, onEditSettings }: BookCardProps) {
  const { t, locale } = useI18n();
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    setCoverFailed(false);
  }, [novel.cover_file_id]);

  const coverUrl = novel.cover_file_id ? `/v1/platform/files/${novel.cover_file_id}/download` : "";
  const showCoverImage = Boolean(coverUrl) && !coverFailed;
  const visibleTags = (novel.tags ?? []).filter((tag) => tag.trim().length > 0);
  const displayTags = visibleTags.slice(0, 3);
  const extraTagCount = Math.max(0, visibleTags.length - displayTags.length);
  const summaryCopy = novel.logline?.trim() || novel.summary || t("home.noSummary");

  return (
    <article className={`home-book-card${view === "list" ? " is-list" : ""}`}>
      {view === "grid" && (
        <div className={`home-book-cover${showCoverImage ? " has-image" : ""}`} aria-hidden="true">
          {showCoverImage ? (
            <>
              <img
                src={coverUrl}
                alt={novel.title}
                className="home-book-cover-img"
                onError={() => setCoverFailed(true)}
              />
              <div className="home-book-cover-overlay">
                <strong>{novel.title}</strong>
                <span>{novel.category || t("home.uncategorized")}</span>
              </div>
            </>
          ) : (
            <>
              <span className="home-book-spine" />
              <BookOpen size={22} strokeWidth={1.2} />
              <strong>{novel.title}</strong>
              <span>{novel.category || t("home.uncategorized")}</span>
              <i />
            </>
          )}
        </div>
      )}
      <div className="home-book-detail">
        <div className="home-book-meta">
          <span>{novel.category || t("home.uncategorized")}</span>
          <div className="home-book-meta-right">
            <span className="home-status">{t(`home.status.${novel.status}`)}</span>
            {onEditSettings && (
              <button
                type="button"
                className="home-book-settings-btn"
                onClick={() => onEditSettings(novel)}
                title={t("home.novelSettings")}
                aria-label={t("home.novelSettings")}
              >
                <Settings2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <h3>{novel.title}</h3>
        <p>{summaryCopy}</p>
        {displayTags.length > 0 && (
          <div className="home-book-tags" aria-label={t("home.tags")}>
            {displayTags.map((tag) => (
              <span key={tag} className="home-book-tag">
                {tag}
              </span>
            ))}
            {extraTagCount > 0 && <span className="home-book-tag is-extra">+{extraTagCount}</span>}
          </div>
        )}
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
                onClick={() => onOpenTool(novel.id, "knowledge")}
                title={t("home.tool.knowledge")}
              >
                <Library size={13} aria-hidden="true" />
                <span>{t("home.nav.knowledge")}</span>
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
