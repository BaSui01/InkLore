import { useState } from "react";
import { ArrowRight, BookOpen, Check, FileText, GitCompareArrows, Layers, Sparkles, X } from "lucide-react";
import { useI18n } from "@inklore/i18n";

export interface HomeHeroPreviewProps {
  onTryLogin: () => void;
}

export function HomeHeroPreview({ onTryLogin }: HomeHeroPreviewProps) {
  const { t } = useI18n();
  const [diffDecision, setDiffDecision] = useState<"pending" | "adopted" | "kept">("pending");

  return (
    <aside className="home-preview-stage" aria-label={t("home.illustration.label")}>
      <div className="home-preview-window">
        <div className="home-preview-chrome">
          <div className="home-preview-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <span className="home-preview-title">{t("home.preview.windowTitle")}</span>
          <span className="home-preview-meta">{t("home.preview.meta")}</span>
          <span className="home-preview-pill">
            <GitCompareArrows size={12} aria-hidden="true" />
            {t("home.preview.badge")}
          </span>
        </div>

        <div className="home-preview-workspace">
          <div className="home-preview-sidebar" aria-hidden="true">
            <div className="home-preview-sidebar-head">
              <Layers size={13} />
              <span>{t("home.preview.outline1")}</span>
            </div>
            <div className="home-preview-chapter is-active">
              <FileText size={12} />
              <span>{t("home.preview.outline2")}</span>
            </div>
            <div className="home-preview-chapter">
              <FileText size={12} />
              <span>{t("home.preview.outline3")}</span>
            </div>
            <button type="button" className="home-preview-sidebar-cta" onClick={onTryLogin}>
              <BookOpen size={12} />
              <span>{t("home.login")}</span>
              <ArrowRight size={12} />
            </button>
          </div>

          <div className="home-preview-body">
            <div className="home-preview-prose">
              <h3>{t("home.preview.chapterTitle")}</h3>
              <p>{t("home.preview.para1")}</p>
              <p className="home-preview-highlight">{t("home.preview.para2")}</p>
            </div>

            <div className="home-preview-diff" role="region" aria-label={t("home.preview.diffTitle")}>
              <div className="home-preview-diff-head">
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("home.preview.diffTitle")}</span>
              </div>
              <div className="home-preview-diff-lines">
                {diffDecision !== "adopted" && (
                  <div className={`home-preview-diff-line is-del${diffDecision === "kept" ? " is-resolved" : ""}`}>
                    <span aria-hidden="true">-</span>
                    <span>{t("home.preview.diffDel")}</span>
                  </div>
                )}
                {diffDecision !== "kept" && (
                  <div className={`home-preview-diff-line is-add${diffDecision === "adopted" ? " is-resolved" : ""}`}>
                    <span aria-hidden="true">+</span>
                    <span>{t("home.preview.diffAdd")}</span>
                  </div>
                )}
              </div>
              <div className="home-preview-diff-actions">
                <button
                  type="button"
                  className={`home-preview-action is-adopt${diffDecision === "adopted" ? " is-active" : ""}`}
                  onClick={() => setDiffDecision(diffDecision === "adopted" ? "pending" : "adopted")}
                >
                  <Check size={13} aria-hidden="true" />
                  {t("home.preview.adopt")}
                </button>
                <button
                  type="button"
                  className={`home-preview-action is-dismiss${diffDecision === "kept" ? " is-active" : ""}`}
                  onClick={() => setDiffDecision(diffDecision === "kept" ? "pending" : "kept")}
                >
                  <X size={13} aria-hidden="true" />
                  {t("home.preview.dismiss")}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
