/**
 * @inklore/ui - 主题提供器 (ThemeProvider)
 * 注入语义 CSS 变量与 Tailwind 暗黑模式类名
 */

import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useMemo } from "react";
import { Audience } from "@inklore/contracts";
import {
  THEME_TOKENS,
  THEME_ACCENT_PRESETS,
  ThemeMode,
  ThemeAccent,
  ThemeSurface,
  ColorTokens,
} from "./tokens";
import { ToastProvider } from "../components/Toast";
import "./motion.css";

interface ThemeContextValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  accent: ThemeAccent;
  setAccent: (accent: ThemeAccent) => void;
  surface: ThemeSurface;
  setSurface: (surface: ThemeSurface) => void;
  audience: Audience;
  tokens: ColorTokens;
}

const VALID_ACCENTS: readonly ThemeAccent[] = [
  "sage",
  "glacier",
  "cyan",
  "amethyst",
  "rose",
  "amber",
  "obsidian",
];

function isValidAccent(val: string | null): val is ThemeAccent {
  return val != null && (VALID_ACCENTS as readonly string[]).includes(val);
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: React.ReactNode;
  audience: Audience;
  defaultMode?: ThemeMode;
  defaultAccent?: ThemeAccent;
  defaultSurface?: ThemeSurface;
}

export function ThemeProvider({
  children,
  audience,
  defaultMode,
  defaultAccent = "sage",
  defaultSurface,
}: ThemeProviderProps) {
  const resolvedDefaultSurface: ThemeSurface =
    defaultSurface ?? (audience === "admin" ? "glass" : "solid");
  const keySuffix = audience === "admin" ? "_v2" : "";
  const themeStorageKey = `inklore_${audience}_theme${keySuffix}`;
  const accentStorageKey = `inklore_${audience}_accent${keySuffix}`;
  const surfaceStorageKey = `inklore_${audience}_surface${keySuffix}`;

  const [mode, setModeState] = useState<ThemeMode>(() => {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(themeStorageKey);
      if (saved === "light" || saved === "dark") {
        return saved;
      }
    }
    if (defaultMode) {
      return defaultMode;
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return "light";
  });

  useEffect(() => {
    if (defaultMode) return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(themeStorageKey);
      if (saved === "light" || saved === "dark") return;
    }

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (event: MediaQueryListEvent) => {
      if (typeof localStorage !== "undefined") {
        const saved = localStorage.getItem(themeStorageKey);
        if (saved === "light" || saved === "dark") return;
      }
      setModeState(event.matches ? "dark" : "light");
    };

    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handleChange);
      return () => mq.removeEventListener("change", handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, [defaultMode, themeStorageKey]);

  const [accent, setAccentState] = useState<ThemeAccent>(() => {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(`inklore_${audience}_accent${keySuffix}`);
      if (isValidAccent(saved)) {
        return saved;
      }
    }
    return defaultAccent;
  });

  const [surface, setSurfaceState] = useState<ThemeSurface>(() => {
    if (audience === "admin") return "glass";
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(`inklore_${audience}_surface${keySuffix}`);
      if (saved === "glass" || saved === "solid") {
        return saved;
      }
    }
    return resolvedDefaultSurface;
  });

  const setMode = (newMode: ThemeMode) => {
    setModeState(newMode);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(`inklore_${audience}_theme${keySuffix}`, newMode);
      } catch {}
    }
  };

  const setAccent = (newAccent: ThemeAccent) => {
    setAccentState(newAccent);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(`inklore_${audience}_accent${keySuffix}`, newAccent);
      } catch {}
    }
  };

  const setSurface = (newSurface: ThemeSurface) => {
    const nextSurface = audience === "admin" ? "glass" : newSurface;
    setSurfaceState(nextSurface);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(`inklore_${audience}_surface${keySuffix}`, nextSurface);
      } catch {}
    }
  };

  const accentPalette = THEME_ACCENT_PRESETS[accent][mode];
  const tokens = useMemo<ColorTokens>(() => {
    const base = THEME_TOKENS[audience][mode];
    return {
      ...base,
      actionPrimary: accentPalette.actionPrimary,
      actionHover: accentPalette.actionHover,
      actionOnPrimary: accentPalette.actionOnPrimary,
      focusRing: accentPalette.focusRing,
      statusInfo: accentPalette.statusInfo,
    };
  }, [audience, mode, accentPalette]);

  // 跨标签页同步主题、强调色与表面材质设置
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === themeStorageKey) {
        if (event.newValue === "light" || event.newValue === "dark") {
          setModeState(event.newValue);
        }
      } else if (event.key === accentStorageKey) {
        if (isValidAccent(event.newValue)) {
          setAccentState(event.newValue);
        }
      } else if (event.key === surfaceStorageKey && audience !== "admin") {
        if (event.newValue === "glass" || event.newValue === "solid") {
          setSurfaceState(event.newValue);
        }
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [audience, themeStorageKey, accentStorageKey, surfaceStorageKey]);

  // 同步提交 CSS 变量与 color-scheme，避免首屏闪烁
  useIsomorphicLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--bg-canvas", tokens.bgCanvas);
    root.style.setProperty("--bg-surface", tokens.bgSurface);
    root.style.setProperty("--bg-paper", tokens.bgPaper);
    root.style.setProperty("--bg-subtle", tokens.bgSubtle);
    root.style.setProperty("--text-primary", tokens.textPrimary);
    root.style.setProperty("--text-secondary", tokens.textSecondary);
    root.style.setProperty("--text-muted", tokens.textMuted);
    root.style.setProperty("--border-decorative", tokens.borderDecorative);
    root.style.setProperty("--border-control", tokens.borderControl);
    root.style.setProperty("--border-subtle", tokens.borderSubtle);
    root.style.setProperty("--action-primary", tokens.actionPrimary);
    root.style.setProperty("--action-on-primary", tokens.actionOnPrimary);
    root.style.setProperty("--action-hover", tokens.actionHover);
    root.style.setProperty("--focus-ring", tokens.focusRing);
    root.style.setProperty("--status-success", tokens.statusSuccess);
    root.style.setProperty("--status-warning", tokens.statusWarning);
    root.style.setProperty("--status-danger", tokens.statusDanger);
    root.style.setProperty("--status-info", tokens.statusInfo);
    root.style.setProperty("--accent-gold", tokens.accentGold);
    root.style.setProperty("--accent-gold-subtle", tokens.accentGoldSubtle);
    root.style.setProperty("--accent-gold-text", tokens.accentGoldText);
    root.style.setProperty("--diff-add-bg", tokens.diffAddBg);
    root.style.setProperty("--diff-remove-bg", tokens.diffRemoveBg);
    root.style.setProperty("--overlay-backdrop", tokens.overlayBackdrop);

    // Liquid Glass & Ambient Mesh 变量
    root.style.setProperty("--ambient-a", accentPalette.ambientA);
    root.style.setProperty("--ambient-b", accentPalette.ambientB);
    if (audience === "admin") {
      if (mode === "dark") {
        root.style.setProperty("--glass-bg", "rgba(17, 22, 37, 0.82)");
        root.style.setProperty("--glass-header-bg", "rgba(9, 12, 20, 0.68)");
        root.style.setProperty("--glass-surface", "rgba(255, 255, 255, 0.03)");
        root.style.setProperty("--glass-card-bg", "rgba(255, 255, 255, 0.03)");
        root.style.setProperty("--glass-card-hover", "rgba(255, 255, 255, 0.05)");
        root.style.setProperty("--glass-border", "rgba(255, 255, 255, 0.08)");
        root.style.setProperty("--glass-border-hover", "rgba(255, 255, 255, 0.16)");
        root.style.setProperty("--glass-highlight", "rgba(255, 255, 255, 0.06)");
        root.style.setProperty(
          "--glass-shadow",
          "0 12px 32px -12px rgba(0, 0, 0, 0.55), 0 1px 2px rgba(0, 0, 0, 0.35)"
        );
        root.style.setProperty("--input-bg", "rgba(0, 0, 0, 0.24)");
        root.style.setProperty(
          "--accent-glow",
          `0 0 20px -5px color-mix(in srgb, ${tokens.actionPrimary} 45%, transparent)`
        );
        root.style.setProperty("--table-row-hover", "rgba(255, 255, 255, 0.04)");
        root.style.setProperty("--table-head-bg", "rgba(255, 255, 255, 0.025)");
      } else {
        root.style.setProperty("--glass-bg", "rgba(255, 255, 255, 0.86)");
        root.style.setProperty("--glass-header-bg", "rgba(245, 247, 251, 0.76)");
        root.style.setProperty("--glass-surface", "rgba(255, 255, 255, 0.74)");
        root.style.setProperty("--glass-card-bg", "rgba(255, 255, 255, 0.80)");
        root.style.setProperty("--glass-card-hover", "rgba(255, 255, 255, 0.94)");
        root.style.setProperty("--glass-border", "rgba(15, 23, 42, 0.08)");
        root.style.setProperty("--glass-border-hover", "rgba(15, 23, 42, 0.16)");
        root.style.setProperty("--glass-highlight", "rgba(255, 255, 255, 0.90)");
        root.style.setProperty(
          "--glass-shadow",
          "0 10px 30px -12px rgba(15, 23, 42, 0.08), 0 1px 3px rgba(15, 23, 42, 0.04)"
        );
        root.style.setProperty("--input-bg", "rgba(248, 250, 252, 0.92)");
        root.style.setProperty(
          "--accent-glow",
          `0 0 18px -5px color-mix(in srgb, ${tokens.actionPrimary} 35%, transparent)`
        );
        root.style.setProperty("--table-row-hover", "rgba(15, 23, 42, 0.03)");
        root.style.setProperty("--table-head-bg", "rgba(15, 23, 42, 0.025)");
      }
    } else {
      if (mode === "dark") {
        root.style.setProperty("--glass-bg", "rgba(26, 31, 27, 0.72)");
        root.style.setProperty("--glass-surface", "rgba(30, 35, 31, 0.68)");
        root.style.setProperty("--glass-card-bg", "rgba(34, 40, 36, 0.64)");
        root.style.setProperty("--glass-border", "rgba(255, 255, 255, 0.11)");
        root.style.setProperty("--glass-highlight", "rgba(255, 255, 255, 0.14)");
        root.style.setProperty(
          "--glass-shadow",
          "0 12px 32px -12px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.28)"
        );
      } else {
        root.style.setProperty("--glass-bg", "rgba(255, 255, 255, 0.76)");
        root.style.setProperty("--glass-surface", "rgba(255, 255, 255, 0.72)");
        root.style.setProperty("--glass-card-bg", "rgba(255, 255, 255, 0.78)");
        root.style.setProperty("--glass-border", "rgba(30, 36, 32, 0.08)");
        root.style.setProperty("--glass-highlight", "rgba(255, 255, 255, 0.85)");
        root.style.setProperty(
          "--glass-shadow",
          "0 10px 30px -12px rgba(24, 32, 26, 0.10), 0 1px 3px rgba(24, 32, 26, 0.04)"
        );
      }
      root.style.setProperty("--input-bg", tokens.bgPaper);
      root.style.setProperty("--accent-glow", "none");
      root.style.setProperty("--table-row-hover", tokens.bgSubtle);
      root.style.setProperty("--table-head-bg", tokens.bgSubtle);
    }

    root.dataset.audience = audience;
    root.dataset.surface = surface;
    root.dataset.accent = accent;
    root.style.colorScheme = mode;

    if (mode === "dark") {
      root.classList.add("dark");
      root.classList.add("dark-mode");
    } else {
      root.classList.remove("dark");
      root.classList.remove("dark-mode");
    }

    // 同步浏览器移动端顶栏 theme-color
    if (typeof document !== "undefined" && document.head) {
      document.head
        .querySelectorAll('meta[name="theme-color"]:not(#inklore-theme-color)')
        .forEach((el) => el.remove());
      let metaTheme = document.getElementById("inklore-theme-color") as HTMLMetaElement | null;
      if (!metaTheme) {
        metaTheme = document.createElement("meta");
        metaTheme.id = "inklore-theme-color";
        metaTheme.name = "theme-color";
        document.head.appendChild(metaTheme);
      }
      metaTheme.content = tokens.bgCanvas;
    }
  }, [audience, mode, accent, surface, tokens, accentPalette]);

  const contextValue = useMemo(
    () => ({ mode, setMode, accent, setAccent, surface, setSurface, audience, tokens }),
    [mode, accent, surface, audience, tokens]
  );

  return (
    <ThemeContext.Provider value={contextValue}>
      <ToastProvider>
        {children}
      </ToastProvider>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return ctx;
}
