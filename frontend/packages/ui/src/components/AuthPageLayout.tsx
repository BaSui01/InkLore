import React, { useState, useRef, useEffect } from "react";
import { useTranslation } from "@inklore/i18n";
import { useTheme } from "../theme/ThemeProvider";
import { THEME_ACCENT_PRESETS, type ThemeAccent } from "../theme/tokens";
import { Sun, Moon, Globe, Palette, Check } from "lucide-react";
import "./AuthPageLayout.css";

const ACCENT_OPTIONS: Array<{ id: ThemeAccent; labelKey: string }> = [
  { id: "glacier", labelKey: "admin.appearance.accent_glacier" },
  { id: "sage", labelKey: "admin.appearance.accent_sage" },
  { id: "cyan", labelKey: "admin.appearance.accent_cyan" },
  { id: "amethyst", labelKey: "admin.appearance.accent_amethyst" },
  { id: "rose", labelKey: "admin.appearance.accent_rose" },
  { id: "amber", labelKey: "admin.appearance.accent_amber" },
  { id: "obsidian", labelKey: "admin.appearance.accent_obsidian" },
];

export interface AuthPageLayoutProps {
  audience?: "creator" | "admin";
  className?: string;
  children: React.ReactNode;
}

export function AuthPageLayout({
  className,
  children,
}: AuthPageLayoutProps) {
  const { t, locale, setLocale } = useTranslation();
  const { mode: themeMode, setMode: setThemeMode, accent, setAccent } = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!paletteOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (paletteRef.current && !paletteRef.current.contains(e.target as Node)) {
        setPaletteOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPaletteOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [paletteOpen]);

  const activeSwatch = THEME_ACCENT_PRESETS[accent][themeMode].swatch;

  return (
    <div className={`auth-shell min-h-screen w-full flex flex-col text-[var(--text-primary)] overflow-x-hidden ${className || ""}`}>
      {/* Full-bleed dynamic liquid glass ambient backdrop */}
      <div className="auth-liquid-backdrop" aria-hidden="true">
        <div className="auth-liquid-orb auth-liquid-orb-1" />
        <div className="auth-liquid-orb auth-liquid-orb-2" />
        <div className="auth-liquid-orb auth-liquid-orb-3" />
        <div className="auth-liquid-mesh" />
        <div className="auth-liquid-veil" />
        <svg className="auth-liquid-noise" width="100%" height="100%">
          <filter id="auth-grain">
            <feTurbulence type="fractalNoise" baseFrequency="0.72" numOctaves="3" stitchTiles="stitch" />
          </filter>
          <rect width="100%" height="100%" filter="url(#auth-grain)" opacity="0.04" />
        </svg>
      </div>

      {/* Cardless form floating directly on the dynamic liquid glass background */}
      <main className="auth-main">
        <div className="auth-center-stage">
          <div className="auth-form-stage">
            <div className="auth-form-column">{children}</div>
          </div>
        </div>

        <footer className="auth-footer">
          <div className="auth-copyright">{t("auth.footer_copyright")}</div>
          <div className="flex items-center gap-1">
            {/* Multi-theme accent switcher */}
            <div ref={paletteRef} className="relative">
              <button
                type="button"
                onClick={() => setPaletteOpen((prev) => !prev)}
                className="auth-utility-button px-2"
                title={t("admin.appearance.title")}
                aria-label={t("admin.appearance.title")}
                aria-expanded={paletteOpen}
              >
                <Palette />
                <span
                  className="w-2.5 h-2.5 rounded-full ring-1 ring-black/15 dark:ring-white/25 shrink-0"
                  style={{ backgroundColor: activeSwatch }}
                />
              </button>

              {paletteOpen && (
                <div
                  role="dialog"
                  aria-label={t("admin.appearance.title")}
                  className="auth-theme-popover absolute right-0 bottom-11 w-52 rounded-2xl p-2.5 z-50 space-y-1.5"
                >
                  <div className="px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {t("admin.appearance.accent_label")}
                  </div>
                  <div className="grid grid-cols-1 gap-0.5">
                    {ACCENT_OPTIONS.map((item) => {
                      const swatch = THEME_ACCENT_PRESETS[item.id][themeMode].swatch;
                      const selected = accent === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setAccent(item.id);
                            setPaletteOpen(false);
                          }}
                          className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                            selected
                              ? "bg-[var(--action-primary)]/16 text-[var(--text-primary)] font-semibold"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/60 hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-3 h-3 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/20"
                              style={{ backgroundColor: swatch }}
                            />
                            <span className="truncate">{t(item.labelKey)}</span>
                          </span>
                          {selected && <Check className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setThemeMode(themeMode === "dark" ? "light" : "dark")}
              className="auth-utility-button"
              title={themeMode === "dark" ? t("auth.theme_light") : t("auth.theme_dark")}
            >
              {themeMode === "dark" ? <Moon /> : <Sun />}
            </button>
            <button
              type="button"
              onClick={() => setLocale(locale.startsWith("zh") ? "en-US" : "zh-CN")}
              className="auth-utility-button auth-language-button"
              title={t("admin.sidebar.lang_switch")}
            >
              <Globe />
              <span>{locale.startsWith("zh") ? "EN" : "中"}</span>
            </button>
          </div>
        </footer>
      </main>
    </div>
  );
}
