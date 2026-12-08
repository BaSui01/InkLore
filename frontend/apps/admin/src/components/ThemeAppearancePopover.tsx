/**
 * @inklore/admin-console - 外观、液态玻璃与主题配色切换浮层
 */

import { useEffect, useRef, useState } from "react";
import { Check, Moon, Palette, Sparkles, Square, Sun } from "lucide-react";
import {
  THEME_ACCENT_PRESETS,
  type ThemeAccent,
  usePopoverPresence,
  useTheme,
} from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";

const ACCENT_ITEMS: Array<{ id: ThemeAccent; labelKey: string }> = [
  { id: "sage", labelKey: "admin.appearance.accent_sage" },
  { id: "glacier", labelKey: "admin.appearance.accent_glacier" },
  { id: "amethyst", labelKey: "admin.appearance.accent_amethyst" },
  { id: "rose", labelKey: "admin.appearance.accent_rose" },
  { id: "amber", labelKey: "admin.appearance.accent_amber" },
  { id: "obsidian", labelKey: "admin.appearance.accent_obsidian" },
];

export function ThemeAppearancePopover() {
  const { t } = useTranslation();
  const { mode, setMode, accent, setAccent, surface, setSurface } = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popover = usePopoverPresence(open);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const activeSwatch = THEME_ACCENT_PRESETS[accent][mode].swatch;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t("admin.appearance.title")}
        title={t("admin.appearance.title")}
        className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-[var(--bg-paper)] border text-xs font-medium transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-fluid)] active:scale-[0.97] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
          open
            ? "border-[var(--action-primary)]/45 bg-[var(--bg-subtle)]/75 text-[var(--text-primary)]"
            : "border-[var(--border-decorative)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-control)]"
        }`}
      >
        <Palette className="w-3.5 h-3.5 text-[var(--action-primary)]" />
        <span
          className="w-2.5 h-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/20 shrink-0"
          style={{ backgroundColor: activeSwatch }}
        />
        <span className="hidden lg:inline">{t("admin.appearance.button")}</span>
      </button>

      {popover.rendered && (
        <div
          role="dialog"
          data-state={popover.state}
          aria-label={t("admin.appearance.title")}
          className="inklore-glass-popover inklore-popover inklore-popover-top-right absolute right-0 mt-2 w-72 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_24px_56px_-12px_rgba(15,22,18,0.28)] p-4 space-y-3.5 z-50 text-xs"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <span className="font-semibold text-[var(--text-primary)]">
              {t("admin.appearance.title")}
            </span>
            <span className="text-[11px] font-mono text-[var(--text-muted)] uppercase">
              {surface === "glass" ? "Glass" : "Matte"}
            </span>
          </div>

          {/* 明暗模式 */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] block">
              {t("admin.appearance.mode_label")}
            </span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--bg-subtle)]/80 border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setMode("light")}
                aria-pressed={mode === "light"}
                className={`inline-flex items-center justify-center gap-1.5 h-8 rounded-lg font-medium transition-all active:scale-[0.97] cursor-pointer ${
                  mode === "light"
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>{t("admin.appearance.mode_light")}</span>
              </button>
              <button
                type="button"
                onClick={() => setMode("dark")}
                aria-pressed={mode === "dark"}
                className={`inline-flex items-center justify-center gap-1.5 h-8 rounded-lg font-medium transition-all active:scale-[0.97] cursor-pointer ${
                  mode === "dark"
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>{t("admin.appearance.mode_dark")}</span>
              </button>
            </div>
          </div>

          {/* 界面材质：液态玻璃 / 哑光纸感 */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] block">
              {t("admin.appearance.surface_label")}
            </span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--bg-subtle)]/80 border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setSurface("glass")}
                aria-pressed={surface === "glass"}
                className={`inline-flex items-center justify-center gap-1.5 h-8 rounded-lg font-medium transition-all active:scale-[0.97] cursor-pointer ${
                  surface === "glass"
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t("admin.appearance.surface_glass")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSurface("solid")}
                aria-pressed={surface === "solid"}
                className={`inline-flex items-center justify-center gap-1.5 h-8 rounded-lg font-medium transition-all active:scale-[0.97] cursor-pointer ${
                  surface === "solid"
                    ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Square className="w-3.5 h-3.5" />
                <span>{t("admin.appearance.surface_solid")}</span>
              </button>
            </div>
          </div>

          {/* 6 组主题配色 */}
          <div className="space-y-2">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] block">
              {t("admin.appearance.accent_label")}
            </span>
            <div className="grid grid-cols-3 gap-2">
              {ACCENT_ITEMS.map((item) => {
                const preset = THEME_ACCENT_PRESETS[item.id][mode];
                const selected = accent === item.id;
                const label = t(item.labelKey);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAccent(item.id)}
                    aria-pressed={selected}
                    aria-label={label}
                    className={`group flex flex-col items-center gap-1.5 p-2 rounded-xl border transition-all active:scale-[0.97] cursor-pointer ${
                      selected
                        ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                    }`}
                  >
                    <span
                      className="w-6 h-6 rounded-full flex items-center justify-center shadow-xs ring-2 ring-white/70 dark:ring-black/30"
                      style={{ backgroundColor: preset.swatch }}
                    >
                      {selected && (
                        <Check
                          className="w-3.5 h-3.5"
                          style={{ color: preset.actionOnPrimary }}
                          strokeWidth={2.5}
                        />
                      )}
                    </span>
                    <span className="text-[11px] font-medium truncate max-w-full">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
