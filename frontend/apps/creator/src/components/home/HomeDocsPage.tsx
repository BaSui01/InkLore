import { useMemo, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Compass,
  GitCompareArrows,
  Keyboard,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { Button, isImeComposing, useImeComposition } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";

export interface HomeDocsPageProps {
  isAuthenticated: boolean;
  onRestoreOnboarding?: () => void;
  onStartGuide: () => void;
  onBackHome: () => void;
}

type DocSectionId = "ch1" | "ch2" | "ch3" | "ch4" | "ch5";

export function HomeDocsPage({
  isAuthenticated,
  onRestoreOnboarding,
  onStartGuide,
  onBackHome,
}: HomeDocsPageProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<DocSectionId>("ch1");
  const ime = useImeComposition();

  const flowSteps = [
    t("home.docs.flow1"),
    t("home.docs.flow2"),
    t("home.docs.flow3"),
    t("home.docs.flow4"),
    t("home.docs.flow5"),
  ];

  const sections = useMemo(
    () => [
      {
        id: "ch1" as const,
        icon: Sparkles,
        nav: t("home.docs.ch1.nav"),
        title: t("home.docs.ch1.title"),
        paragraphs: [t("home.docs.ch1.body1"), t("home.docs.ch1.body2")],
      },
      {
        id: "ch2" as const,
        icon: Compass,
        nav: t("home.docs.ch2.nav"),
        title: t("home.docs.ch2.title"),
        paragraphs: [
          t("home.docs.ch2.step1"),
          t("home.docs.ch2.step2"),
          t("home.docs.ch2.step3"),
          t("home.docs.ch2.step4"),
        ],
      },
      {
        id: "ch3" as const,
        icon: GitCompareArrows,
        nav: t("home.docs.ch3.nav"),
        title: t("home.docs.ch3.title"),
        paragraphs: [t("home.docs.ch3.body1"), t("home.docs.ch3.body2")],
      },
      {
        id: "ch4" as const,
        icon: Keyboard,
        nav: t("home.docs.ch4.nav"),
        title: t("home.docs.ch4.title"),
        shortcuts: [
          { keys: "/", desc: t("home.docs.ch4.k1") },
          { keys: "Ctrl / Cmd + Enter", desc: t("home.docs.ch4.k2") },
          { keys: "Esc", desc: t("home.docs.ch4.k3") },
        ],
      },
      {
        id: "ch5" as const,
        icon: ShieldAlert,
        nav: t("home.docs.ch5.nav"),
        title: t("home.docs.ch5.title"),
        paragraphs: [t("home.docs.ch5.body1"), t("home.docs.ch5.body2")],
      },
    ],
    [t]
  );

  const needle = query.trim().toLocaleLowerCase();
  const visibleSections = useMemo(() => {
    if (!needle) return sections;
    return sections.filter((section) => {
      const text = [
        section.nav,
        section.title,
        ...(section.paragraphs ?? []),
        ...(section.shortcuts?.flatMap((s) => [s.keys, s.desc]) ?? []),
      ]
        .join("\n")
        .toLocaleLowerCase();
      return text.includes(needle);
    });
  }, [sections, needle]);

  const jumpTo = (id: DocSectionId) => {
    setActiveId(id);
    const el = document.getElementById(`home-doc-${id}`);
    el?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "start",
    });
  };

  return (
    <section className="home-container home-docs-page" aria-labelledby="home-docs-title">
      <div className="home-docs-page-head">
        <div>
          <h1 id="home-docs-title">{t("home.docs.title")}</h1>
          <p>{t("home.docs.subtitle")}</p>
        </div>
        <div className="home-docs-page-actions">
          {isAuthenticated && onRestoreOnboarding && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                onRestoreOnboarding();
                onBackHome();
              }}
            >
              {t("home.docs.restoreOnboarding")}
            </Button>
          )}
          <Button type="button" variant="primary" size="sm" onClick={onStartGuide}>
            {t("home.newBook")}
          </Button>
        </div>
      </div>

      <div className="home-docs-flow-banner" aria-label={t("home.docs.flowTitle")}>
        <span className="home-docs-flow-label">{t("home.docs.flowTitle")}</span>
        <div className="home-docs-flow-steps">
          {flowSteps.map((step, idx) => (
            <div key={step} className="home-docs-flow-item">
              <span>{step}</span>
              {idx < flowSteps.length - 1 && <ArrowRight size={14} aria-hidden="true" />}
            </div>
          ))}
        </div>
      </div>

      <div className="home-docs-page-grid">
        <aside className="home-docs-toc" aria-label={t("home.docs.title")}>
          <div className="home-docs-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onCompositionStart={ime.handleCompositionStart}
              onCompositionEnd={ime.handleCompositionEnd}
              onKeyDown={(event) => {
                if (ime.shouldBlockKeyAction(event)) return;
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  setQuery("");
                }
              }}
              placeholder={t("home.docs.searchPlaceholder")}
              aria-label={t("home.docs.searchPlaceholder")}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("home.clearSearch")}
                className="home-docs-clear"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>

          <nav className="home-docs-toc-list">
            {sections.map((section) => {
              const Icon = section.icon;
              return (
                <button
                  key={section.id}
                  type="button"
                  className={activeId === section.id ? "is-active" : ""}
                  onClick={() => {
                    if (query) setQuery("");
                    jumpTo(section.id);
                  }}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span>{section.nav}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="home-docs-content">
          {visibleSections.length === 0 ? (
            <div className="home-docs-empty">
              <BookOpen size={26} aria-hidden="true" />
              <p>{t("home.docs.searchEmpty")}</p>
              <Button type="button" variant="secondary" size="sm" onClick={() => setQuery("")}>
                {t("home.docs.resetFilter")}
              </Button>
            </div>
          ) : (
            <div className="home-docs-list">
              {visibleSections.map((section) => {
                const Icon = section.icon;
                return (
                  <article key={section.id} id={`home-doc-${section.id}`} className="home-docs-card">
                    <header>
                      <Icon size={18} aria-hidden="true" />
                      <h2>{section.title}</h2>
                    </header>
                    {section.paragraphs?.map((para, idx) => (
                      <p key={idx}>{para}</p>
                    ))}
                    {section.shortcuts && (
                      <ul className="home-docs-shortcuts">
                        {section.shortcuts.map((item) => (
                          <li key={item.keys}>
                            <kbd>{item.keys}</kbd>
                            <span>{item.desc}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
