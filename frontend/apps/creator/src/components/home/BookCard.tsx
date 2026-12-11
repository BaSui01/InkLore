import { useEffect, useState } from "react";
import {
  Activity,
  Archive,
  ArrowUpRight,
  BookOpen,
  Check,
  Clock3,
  Globe,
  Layers,
  Library,
  RotateCcw,
  Settings2,
  Trash2,
} from "lucide-react";
import { type Novel } from "@inklore/contracts";
import { AuthenticatedImage } from "@inklore/ui";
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
  selectionMode?: boolean;
  selected?: boolean;
  actionBusy?: boolean;
  onToggleSelect?: (novel: Novel) => void;
  onOpen: (id: string) => void;
  onOpenTool?: (id: string, view: "outline" | "worldview" | "analysis" | "knowledge") => void;
  onEditSettings?: (novel: Novel) => void;
  onArchive?: (novel: Novel) => void;
  onRestore?: (novel: Novel) => void;
  onDelete?: (novel: Novel) => void;
}

export function BookCard({
  novel,
  view = "grid",
  selectionMode = false,
  selected = false,
  actionBusy = false,
  onToggleSelect,
  onOpen,
  onOpenTool,
  onEditSettings,
  onArchive,
  onRestore,
  onDelete,
}: BookCardProps) {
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
  const isDeleted = novel.status === "deleted";
  const statusText = isDeleted ? "已删除" : t(`home.status.${novel.status}`);

  return (
    <article
      className={`home-book-card inklore-cv-auto${view === "list" ? " is-list" : ""}${selected ? " is-selected" : ""}${
        selectionMode ? " is-selecting" : ""
      }`}
    >
      {onToggleSelect && (
        <button
          type="button"
          disabled={actionBusy}
          aria-pressed={selected}
          aria-label={selected ? `取消选择 ${novel.title}` : `选择 ${novel.title}`}
          title={selected ? "取消选择" : "勾选用于批量操作"}
          className={`home-book-select-btn${selected ? " is-checked" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(novel);
          }}
        >
          {selected ? <Check size={12} strokeWidth={2.5} aria-hidden="true" /> : null}
        </button>
      )}
      {view === "grid" && (
        <div className={`home-book-cover${showCoverImage ? " has-image" : ""}`} aria-hidden="true">
          {showCoverImage ? (
            <>
              <AuthenticatedImage
                src={coverUrl}
                alt={novel.title}
                loading="lazy"
                decoding="async"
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
            <span className={`home-status${isDeleted ? " is-deleted" : ""}`}>{statusText}</span>
            {!isDeleted && onEditSettings && (
              <button
                type="button"
                className="home-book-settings-btn"
                disabled={actionBusy}
                onClick={() => onEditSettings(novel)}
                title={t("home.novelSettings")}
                aria-label={t("home.novelSettings")}
              >
                <Settings2 size={14} aria-hidden="true" />
              </button>
            )}
            {novel.status === "active" && onArchive && (
              <button
                type="button"
                className="home-book-settings-btn"
                disabled={actionBusy}
                onClick={() => onArchive(novel)}
                title="归档作品"
                aria-label={`归档 ${novel.title}`}
              >
                <Archive size={13.5} aria-hidden="true" />
              </button>
            )}
            {(novel.status === "archived" || isDeleted) && onRestore && (
              <button
                type="button"
                className="home-book-settings-btn"
                disabled={actionBusy}
                onClick={() => onRestore(novel)}
                title={isDeleted ? "从回收站恢复" : "恢复至创作中"}
                aria-label={isDeleted ? `恢复 ${novel.title}` : `取消归档 ${novel.title}`}
              >
                <RotateCcw size={13.5} aria-hidden="true" />
              </button>
            )}
            {!isDeleted && onDelete && (
              <button
                type="button"
                className="home-book-settings-btn is-danger"
                disabled={actionBusy}
                onClick={() => onDelete(novel)}
                title="移至回收站"
                aria-label={`删除 ${novel.title}`}
              >
                <Trash2 size={13.5} aria-hidden="true" />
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
          {isDeleted ? (
            onRestore ? (
              <button
                type="button"
                className="home-book-continue"
                disabled={actionBusy}
                onClick={() => onRestore(novel)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                恢复至书架
              </button>
            ) : null
          ) : (
            <button
              type="button"
              className="home-book-continue"
              onClick={() => onOpen(novel.id)}
              aria-label={t("home.openBook", novel.title)}
            >
              {t("home.continue")}
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}

          {!isDeleted && onOpenTool && (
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
