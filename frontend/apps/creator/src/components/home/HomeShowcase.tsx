import { useState } from "react";
import {
  Activity,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Feather,
  GitCompareArrows,
  Globe,
  Layers,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Button } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { HomeHeroPreview } from "./HomeHeroPreview";
import "./home-showcase.css";

export interface HomeFeaturesProps {
  isAuthenticated?: boolean;
  onCreate: () => void;
  onSelectBlueprint?: (ideaText: string) => void;
  onOpenDocs?: () => void;
}

export function HomeIllustration({ onTryLogin }: { onTryLogin?: () => void }) {
  return <HomeHeroPreview onTryLogin={onTryLogin ?? (() => {})} />;
}

export const HeroArtwork = HomeIllustration;

export function HomeProofStrip() {
  const { t } = useI18n();
  const items = [
    { value: t("home.proof.1.value"), label: t("home.proof.1.label") },
    { value: t("home.proof.2.value"), label: t("home.proof.2.label") },
    { value: t("home.proof.3.value"), label: t("home.proof.3.label") },
    { value: t("home.proof.4.value"), label: t("home.proof.4.label") },
  ];

  return (
    <section className="ih-proof-strip" aria-label={t("home.nav.features")}>
      <div className="ih-proof-grid">
        {items.map((item) => (
          <div key={item.value} className="ih-proof-item">
            <strong>{item.value}</strong>
            <span>{item.label}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function HomeStarterBlueprints({
  onSelectBlueprint,
}: {
  onSelectBlueprint: (ideaText: string) => void;
}) {
  const { t } = useI18n();
  const blueprints = [
    {
      id: "1",
      genre: t("home.blueprints.1.genre"),
      title: t("home.blueprints.1.title"),
      desc: t("home.blueprints.1.desc"),
      tags: t("home.blueprints.1.tags"),
      idea: t("home.blueprints.1.idea"),
    },
    {
      id: "2",
      genre: t("home.blueprints.2.genre"),
      title: t("home.blueprints.2.title"),
      desc: t("home.blueprints.2.desc"),
      tags: t("home.blueprints.2.tags"),
      idea: t("home.blueprints.2.idea"),
    },
    {
      id: "3",
      genre: t("home.blueprints.3.genre"),
      title: t("home.blueprints.3.title"),
      desc: t("home.blueprints.3.desc"),
      tags: t("home.blueprints.3.tags"),
      idea: t("home.blueprints.3.idea"),
    },
  ];

  return (
    <section className="ih-blueprints" id="home-blueprints" aria-labelledby="ih-blueprints-title">
      <div className="ih-section-head">
        <h2 id="ih-blueprints-title">{t("home.blueprints.title")}</h2>
        <p>{t("home.blueprints.desc")}</p>
      </div>
      <div className="ih-blueprints-grid">
        {blueprints.map((bp) => (
          <article key={bp.id} className="ih-blueprint-card">
            <span className="ih-blueprint-genre">{bp.genre}</span>
            <h3>{bp.title}</h3>
            <p>{bp.desc}</p>
            <div className="ih-blueprint-tags">{bp.tags}</div>
            <button
              type="button"
              className="ih-blueprint-action"
              onClick={() => onSelectBlueprint(bp.idea)}
            >
              {t("home.blueprints.use")}
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

export function HomeFeatures({
  isAuthenticated = false,
  onCreate,
  onSelectBlueprint,
  onOpenDocs,
}: HomeFeaturesProps) {
  const { t } = useI18n();
  const [activeStage, setActiveStage] = useState<0 | 1 | 2 | 3>(0);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const stages = [
    {
      label: t("home.stage.tab1"),
      title: t("home.stage.tab1.title"),
      desc: t("home.stage.tab1.desc"),
      points: [t("home.stage.tab1.p1"), t("home.stage.tab1.p2")],
      icon: Sparkles,
    },
    {
      label: t("home.stage.tab2"),
      title: t("home.stage.tab2.title"),
      desc: t("home.stage.tab2.desc"),
      points: [t("home.stage.tab2.p1"), t("home.stage.tab2.p2")],
      icon: Globe,
    },
    {
      label: t("home.stage.tab3"),
      title: t("home.stage.tab3.title"),
      desc: t("home.stage.tab3.desc"),
      points: [t("home.stage.tab3.p1"), t("home.stage.tab3.p2")],
      icon: GitCompareArrows,
    },
    {
      label: t("home.stage.tab4"),
      title: t("home.stage.tab4.title"),
      desc: t("home.stage.tab4.desc"),
      points: [t("home.stage.tab4.p1"), t("home.stage.tab4.p2")],
      icon: Activity,
    },
  ];

  const faqs = [
    { q: t("home.faq.q1"), a: t("home.faq.a1") },
    { q: t("home.faq.q2"), a: t("home.faq.a2") },
    { q: t("home.faq.q3"), a: t("home.faq.a3") },
    { q: t("home.faq.q4"), a: t("home.faq.a4") },
  ];

  const currentStage = stages[activeStage];

  return (
    <div className="ih-showcase">
      {!isAuthenticated && <HomeProofStrip />}

      {!isAuthenticated && onSelectBlueprint && (
        <HomeStarterBlueprints onSelectBlueprint={onSelectBlueprint} />
      )}

      <section className="ih-bento-section" id="home-features" tabIndex={-1} aria-labelledby="ih-bento-title">
        <div className="ih-section-head">
          <h2 id="ih-bento-title">{t("home.bento.title")}</h2>
          <p>{t("home.bento.desc")}</p>
        </div>

        <div className="ih-bento-grid">
          <article className="ih-bento-card ih-bento-card--wide">
            <div className="ih-bento-copy">
              <span className="ih-bento-tag">{t("home.bento.editor.tag")}</span>
              <h3>{t("home.bento.editor.title")}</h3>
              <p>{t("home.bento.editor.desc")}</p>
            </div>
            <div className="ih-micro-diff" aria-hidden="true">
              <div className="ih-micro-diff-del">{t("home.bento.editor.before")}</div>
              <div className="ih-micro-diff-add">{t("home.bento.editor.after")}</div>
            </div>
          </article>

          <article className="ih-bento-card ih-bento-card--medium">
            <div className="ih-bento-copy">
              <span className="ih-bento-tag">{t("home.bento.world.tag")}</span>
              <h3>{t("home.bento.world.title")}</h3>
              <p>{t("home.bento.world.desc")}</p>
            </div>
            <div className="ih-micro-graph" aria-hidden="true">
              <svg viewBox="0 0 260 112" fill="none" xmlns="http://www.w3.org/2000/svg">
                <line x1="56" y1="56" x2="132" y2="28" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.5" />
                <line x1="56" y1="56" x2="132" y2="86" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.5" />
                <line x1="132" y1="28" x2="210" y2="56" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.5" strokeDasharray="3 3" />
                <circle cx="56" cy="56" r="10" fill="var(--action-primary)" />
                <circle cx="132" cy="28" r="8" fill="var(--status-warning)" />
                <circle cx="132" cy="86" r="8" fill="var(--action-primary)" fillOpacity="0.72" />
                <circle cx="210" cy="56" r="7" fill="var(--border-control)" />
              </svg>
              <div className="ih-micro-graph-labels">
                <span>{t("home.bento.world.node1")}</span>
                <span>{t("home.bento.world.node2")}</span>
                <span>{t("home.bento.world.node3")}</span>
              </div>
            </div>
          </article>

          <article className="ih-bento-card">
            <div className="ih-bento-copy">
              <span className="ih-bento-tag">{t("home.bento.outline.tag")}</span>
              <h3>{t("home.bento.outline.title")}</h3>
              <p>{t("home.bento.outline.desc")}</p>
            </div>
            <div className="ih-micro-tree" aria-hidden="true">
              <div className="ih-micro-tree-root">
                <Layers size={14} />
                <span>{t("home.bento.outline.v1")}</span>
              </div>
              <div className="ih-micro-tree-branch">
                <span>{t("home.bento.outline.c1")}</span>
                <span>{t("home.bento.outline.c2")}</span>
              </div>
            </div>
          </article>

          <article className="ih-bento-card">
            <div className="ih-bento-copy">
              <span className="ih-bento-tag">{t("home.bento.analysis.tag")}</span>
              <h3>{t("home.bento.analysis.title")}</h3>
              <p>{t("home.bento.analysis.desc")}</p>
            </div>
            <div className="ih-micro-metrics" aria-hidden="true">
              <span>{t("home.bento.analysis.m1")}</span>
              <span>{t("home.bento.analysis.m2")}</span>
              <span>{t("home.bento.analysis.m3")}</span>
            </div>
          </article>

          <article className="ih-bento-card">
            <div className="ih-bento-copy">
              <span className="ih-bento-tag">{t("home.bento.safety.tag")}</span>
              <h3>{t("home.bento.safety.title")}</h3>
              <p>{t("home.bento.safety.desc")}</p>
            </div>
            <div className="ih-micro-badges" aria-hidden="true">
              <span>
                <ShieldCheck size={13} />
                {t("home.bento.safety.b1")}
              </span>
              <span>{t("home.bento.safety.b2")}</span>
              <span>{t("home.bento.safety.b3")}</span>
            </div>
          </article>
        </div>
      </section>

      <section className="ih-stage-section" id="home-guide" tabIndex={-1} aria-labelledby="ih-stage-title">
        <div className="ih-section-head">
          <h2 id="ih-stage-title">{t("home.stage.title")}</h2>
          <p>{t("home.stage.desc")}</p>
        </div>

        <div className="ih-stage-tabs" role="tablist" aria-label={t("home.stage.title")}>
          {stages.map((stage, idx) => {
            const Icon = stage.icon;
            const selected = activeStage === idx;
            return (
              <button
                key={stage.label}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`ih-stage-tab${selected ? " is-active" : ""}`}
                onClick={() => setActiveStage(idx as 0 | 1 | 2 | 3)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{stage.label}</span>
              </button>
            );
          })}
        </div>

        <div className="ih-stage-panel" role="tabpanel">
          <div className="ih-stage-copy">
            <h3>{currentStage.title}</h3>
            <p>{currentStage.desc}</p>
            <ul>
              {currentStage.points.map((point) => (
                <li key={point}>
                  <Check size={15} aria-hidden="true" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="ih-stage-visual" aria-hidden="true">
            {activeStage === 0 && (
              <div className="ih-stage-mock">
                <div className="ih-stage-mock-row">
                  <span className="ih-stage-pill is-primary">{t("home.newBook")}</span>
                  <span className="ih-stage-pill">{t("home.quickCreate")}</span>
                </div>
                <div className="ih-stage-mock-card">
                  <strong>{t("home.guide.proposal")}</strong>
                  <p>{t("home.hero.chip1.idea")}</p>
                </div>
              </div>
            )}
            {activeStage === 1 && (
              <div className="ih-stage-mock">
                <div className="ih-stage-mock-row">
                  <span className="ih-stage-pill is-primary">{t("home.tool.outline")}</span>
                  <span className="ih-stage-pill">{t("home.tool.worldview")}</span>
                </div>
                <div className="ih-stage-mock-card">
                  <strong>{t("home.bento.outline.v1")}</strong>
                  <p>
                    {t("home.bento.outline.c1")} · {t("home.bento.outline.c2")} · {t("home.bento.world.node1")}
                  </p>
                </div>
              </div>
            )}
            {activeStage === 2 && (
              <div className="ih-stage-mock">
                <div className="ih-stage-mock-card is-del">{t("home.bento.editor.before")}</div>
                <div className="ih-stage-mock-card is-add">{t("home.bento.editor.after")}</div>
              </div>
            )}
            {activeStage === 3 && (
              <div className="ih-stage-mock">
                <div className="ih-stage-bars">
                  <span style={{ height: "54%" }} />
                  <span style={{ height: "72%" }} />
                  <span style={{ height: "88%" }} />
                  <span style={{ height: "64%" }} />
                  <span style={{ height: "92%" }} />
                </div>
                <div className="ih-stage-mock-row">
                  <span className="ih-stage-pill is-primary">{t("home.bento.analysis.m1")}</span>
                  <span className="ih-stage-pill">{t("home.bento.analysis.m2")}</span>
                  <span className="ih-stage-pill">{t("home.bento.safety.b3")}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="ih-trust-section" aria-labelledby="ih-trust-title">
        <div className="ih-trust-copy">
          <h2 id="ih-trust-title">{t("home.trust.title")}</h2>
          <p>{t("home.trust.desc")}</p>
          <div className="ih-trust-rules">
            <div>
              <h3>{t("home.trust.rule1.title")}</h3>
              <p>{t("home.trust.rule1.desc")}</p>
            </div>
            <div>
              <h3>{t("home.trust.rule2.title")}</h3>
              <p>{t("home.trust.rule2.desc")}</p>
            </div>
            <div>
              <h3>{t("home.trust.rule3.title")}</h3>
              <p>{t("home.trust.rule3.desc")}</p>
            </div>
          </div>
        </div>

        <aside className="ih-trust-gate" aria-hidden="true">
          <div className="ih-trust-gate-head">
            <ShieldCheck size={18} />
            <span>{t("home.trust.cardTitle")}</span>
          </div>
          <p className="ih-trust-gate-status">{t("home.trust.cardStatus")}</p>
          <div className="ih-trust-gate-pair">
            <div className="is-ai">
              <Sparkles size={15} />
              <span>{t("home.trust.cardAi")}</span>
            </div>
            <div className="is-human">
              <Feather size={15} />
              <span>{t("home.trust.cardHuman")}</span>
            </div>
          </div>
        </aside>
      </section>

      <section className="ih-faq-section" id="home-faq" tabIndex={-1} aria-labelledby="ih-faq-title">
        <div className="ih-section-head">
          <h2 id="ih-faq-title">{t("home.faq.title")}</h2>
        </div>
        <div className="ih-faq-list">
          {faqs.map((item, idx) => {
            const expanded = openFaq === idx;
            return (
              <div key={item.q} className={`ih-faq-item${expanded ? " is-open" : ""}`}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpenFaq(expanded ? null : idx)}
                >
                  <span>{item.q}</span>
                  <ChevronDown size={18} aria-hidden="true" />
                </button>
                {expanded && <p>{item.a}</p>}
              </div>
            );
          })}
        </div>
      </section>

      <section className="ih-closing" aria-labelledby="ih-closing-title">
        <div className="ih-closing__copy">
          <h2 id="ih-closing-title">{t("home.closing.title")}</h2>
          <p>{t("home.closing.description")}</p>
        </div>
        <div className="ih-closing__actions">
          {onOpenDocs && (
            <Button
              type="button"
              variant="secondary"
              size="lg"
              icon={<BookOpen size={17} />}
              onClick={onOpenDocs}
            >
              {t("home.closing.docs")}
            </Button>
          )}
          <Button
            type="button"
            className="ih-closing__action"
            variant="primary"
            size="lg"
            icon={<Feather size={17} strokeWidth={1.8} />}
            onClick={onCreate}
          >
            {t("home.closing.action")}
            <ArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />
          </Button>
        </div>
      </section>
    </div>
  );
}
