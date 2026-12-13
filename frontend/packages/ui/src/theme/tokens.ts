/**
 * @inklore/ui - 设计系统语义 Token
 * Creator 与 Admin 共用的语义颜色及主题映射。
 */

import { Audience } from "@inklore/contracts";

export type ThemeMode = "light" | "dark";
export type ThemeAccent = "sage" | "glacier" | "cyan" | "amethyst" | "rose" | "amber" | "obsidian";
export type ThemeSurface = "glass" | "solid";

export interface AccentPaletteTokens {
  actionPrimary: string;
  actionHover: string;
  actionOnPrimary: string;
  focusRing: string;
  statusInfo: string;
  ambientA: string;
  ambientB: string;
  swatch: string;
}

export const THEME_ACCENT_PRESETS: Record<ThemeAccent, Record<ThemeMode, AccentPaletteTokens>> = {
  sage: {
    light: {
      actionPrimary: "#2F5748",
      actionHover: "#244539",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#42715F",
      statusInfo: "#2F5748",
      ambientA: "rgba(47, 87, 72, 0.13)",
      ambientB: "rgba(198, 146, 58, 0.09)",
      swatch: "#2F5748",
    },
    dark: {
      actionPrimary: "#34D399",
      actionHover: "#10B981",
      actionOnPrimary: "#042F2E",
      focusRing: "#34D399",
      statusInfo: "#34D399",
      ambientA: "rgba(6, 78, 59, 0.34)",
      ambientB: "rgba(15, 118, 110, 0.20)",
      swatch: "#10B981",
    },
  },
  glacier: {
    light: {
      actionPrimary: "#1D4ED8",
      actionHover: "#1E40AF",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#2563EB",
      statusInfo: "#1D4ED8",
      ambientA: "rgba(37, 99, 235, 0.12)",
      ambientB: "rgba(14, 165, 233, 0.10)",
      swatch: "#2563EB",
    },
    dark: {
      actionPrimary: "#3B82F6",
      actionHover: "#2563EB",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#60A5FA",
      statusInfo: "#60A5FA",
      ambientA: "rgba(30, 58, 138, 0.34)",
      ambientB: "rgba(14, 116, 144, 0.18)",
      swatch: "#3B82F6",
    },
  },
  cyan: {
    light: {
      actionPrimary: "#0891B2",
      actionHover: "#0E7490",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#06B6D4",
      statusInfo: "#0891B2",
      ambientA: "rgba(6, 182, 212, 0.12)",
      ambientB: "rgba(14, 165, 233, 0.09)",
      swatch: "#06B6D4",
    },
    dark: {
      actionPrimary: "#06B6D4",
      actionHover: "#0891B2",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#22D3EE",
      statusInfo: "#22D3EE",
      ambientA: "rgba(14, 116, 144, 0.34)",
      ambientB: "rgba(15, 118, 110, 0.20)",
      swatch: "#06B6D4",
    },
  },
  amethyst: {
    light: {
      actionPrimary: "#6D28D9",
      actionHover: "#5B21B6",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#7C3AED",
      statusInfo: "#6D28D9",
      ambientA: "rgba(124, 58, 237, 0.12)",
      ambientB: "rgba(217, 70, 239, 0.08)",
      swatch: "#7C3AED",
    },
    dark: {
      actionPrimary: "#C4B5FD",
      actionHover: "#DDD6FE",
      actionOnPrimary: "#1B1330",
      focusRing: "#C4B5FD",
      statusInfo: "#C4B5FD",
      ambientA: "rgba(167, 139, 250, 0.18)",
      ambientB: "rgba(192, 132, 252, 0.11)",
      swatch: "#A78BFA",
    },
  },
  rose: {
    light: {
      actionPrimary: "#BE185D",
      actionHover: "#9D174D",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#DB2777",
      statusInfo: "#BE185D",
      ambientA: "rgba(219, 39, 119, 0.11)",
      ambientB: "rgba(251, 146, 60, 0.08)",
      swatch: "#DB2777",
    },
    dark: {
      actionPrimary: "#F43F5E",
      actionHover: "#E11D48",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#FB7185",
      statusInfo: "#FB7185",
      ambientA: "rgba(159, 18, 57, 0.30)",
      ambientB: "rgba(194, 65, 12, 0.18)",
      swatch: "#F43F5E",
    },
  },
  amber: {
    light: {
      actionPrimary: "#9A4D0E",
      actionHover: "#7C3D0B",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#B45309",
      statusInfo: "#9A4D0E",
      ambientA: "rgba(217, 119, 6, 0.13)",
      ambientB: "rgba(234, 88, 12, 0.08)",
      swatch: "#D97706",
    },
    dark: {
      actionPrimary: "#F59E0B",
      actionHover: "#D97706",
      actionOnPrimary: "#1C1004",
      focusRing: "#FBBF24",
      statusInfo: "#FBBF24",
      ambientA: "rgba(146, 64, 14, 0.32)",
      ambientB: "rgba(180, 83, 9, 0.18)",
      swatch: "#F59E0B",
    },
  },
  obsidian: {
    light: {
      actionPrimary: "#1F2937",
      actionHover: "#111827",
      actionOnPrimary: "#FFFFFF",
      focusRing: "#374151",
      statusInfo: "#1F2937",
      ambientA: "rgba(55, 65, 81, 0.10)",
      ambientB: "rgba(100, 116, 139, 0.09)",
      swatch: "#374151",
    },
    dark: {
      actionPrimary: "#E2E8F0",
      actionHover: "#F8FAFC",
      actionOnPrimary: "#0F172A",
      focusRing: "#CBD5E1",
      statusInfo: "#E2E8F0",
      ambientA: "rgba(148, 163, 184, 0.14)",
      ambientB: "rgba(100, 116, 139, 0.12)",
      swatch: "#94A3B8",
    },
  },
};

export interface ColorTokens {
  bgCanvas: string;
  bgSurface: string;
  bgPaper: string;
  bgSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderDecorative: string;
  borderControl: string;
  borderSubtle: string;
  actionPrimary: string;
  actionOnPrimary: string;
  actionHover: string;
  focusRing: string;
  statusSuccess: string;
  statusWarning: string;
  statusDanger: string;
  statusInfo: string;
  accentGold: string;
  accentGoldSubtle: string;
  accentGoldText: string;
  diffAddBg: string;
  diffRemoveBg: string;
  overlayBackdrop: string;
}

export const THEME_TOKENS: Record<Audience, Record<ThemeMode, ColorTokens>> = {
  creator: {
    light: {
      bgCanvas: "#FAF9F6",
      bgSurface: "#FFFFFF",
      bgPaper: "#FFFDF7",
      bgSubtle: "#F2EFE6",
      textPrimary: "#1E2420",
      textSecondary: "#4B554E",
      textMuted: "#5F6A62",
      borderDecorative: "#DDDAD0",
      borderControl: "#7A8277",
      borderSubtle: "#ECE8DC",
      actionPrimary: "#2F5748",
      actionOnPrimary: "#FFFFFF",
      actionHover: "#244539",
      focusRing: "#42715F",
      statusSuccess: "#246342",
      statusWarning: "#8F571C",
      statusDanger: "#A63830",
      statusInfo: "#2F5748",
      accentGold: "#C6923A",
      accentGoldSubtle: "#FBF4E4",
      accentGoldText: "#7A5212",
      diffAddBg: "#E6F2EA",
      diffRemoveBg: "#F9E7E5",
      overlayBackdrop: "rgba(20, 25, 21, 0.54)",
    },
    dark: {
      bgCanvas: "#171A18",
      bgSurface: "#202521",
      bgPaper: "#252B26",
      bgSubtle: "#2D342E",
      textPrimary: "#ECEEE9",
      textSecondary: "#C5CCC4",
      textMuted: "#9CA69D",
      borderDecorative: "#3E473F",
      borderControl: "#8B988E",
      borderSubtle: "#303831",
      actionPrimary: "#9BC2A2",
      actionOnPrimary: "#152119",
      actionHover: "#B2D4B8",
      focusRing: "#9BC2A2",
      statusSuccess: "#8CC999",
      statusWarning: "#E5BA7E",
      statusDanger: "#E8968E",
      statusInfo: "#9BC2A2",
      accentGold: "#EFCE8F",
      accentGoldSubtle: "#332B1D",
      accentGoldText: "#F3D9A4",
      diffAddBg: "#1D3526",
      diffRemoveBg: "#432826",
      overlayBackdrop: "rgba(10, 13, 11, 0.68)",
    },
  },
  admin: {
    light: {
      bgCanvas: "#F5F7FB",
      bgSurface: "#FFFFFF",
      bgPaper: "#F8FAFC",
      bgSubtle: "#EEF2F7",
      textPrimary: "#0F172A",
      textSecondary: "#334155",
      textMuted: "#64748B",
      borderDecorative: "#E2E8F0",
      borderControl: "#CBD5E1",
      borderSubtle: "#EFF3F8",
      actionPrimary: "#2563EB",
      actionOnPrimary: "#FFFFFF",
      actionHover: "#1D4ED8",
      focusRing: "#3B82F6",
      statusSuccess: "#059669",
      statusWarning: "#D97706",
      statusDanger: "#DC2626",
      statusInfo: "#2563EB",
      accentGold: "#D97706",
      accentGoldSubtle: "#FEF3C7",
      accentGoldText: "#92400E",
      diffAddBg: "#ECFDF5",
      diffRemoveBg: "#FEF2F2",
      overlayBackdrop: "rgba(15, 23, 42, 0.48)",
    },
    dark: {
      bgCanvas: "#090C14",
      bgSurface: "#0E1320",
      bgPaper: "#111625",
      bgSubtle: "rgba(255, 255, 255, 0.04)",
      textPrimary: "#F8FAFC",
      textSecondary: "#CBD5E1",
      textMuted: "#64748B",
      borderDecorative: "rgba(255, 255, 255, 0.08)",
      borderControl: "rgba(255, 255, 255, 0.16)",
      borderSubtle: "rgba(255, 255, 255, 0.06)",
      actionPrimary: "#3B82F6",
      actionOnPrimary: "#FFFFFF",
      actionHover: "#2563EB",
      focusRing: "#60A5FA",
      statusSuccess: "#34D399",
      statusWarning: "#FBBF24",
      statusDanger: "#F87171",
      statusInfo: "#60A5FA",
      accentGold: "#F59E0B",
      accentGoldSubtle: "rgba(245, 158, 11, 0.12)",
      accentGoldText: "#FCD34D",
      diffAddBg: "rgba(16, 185, 129, 0.14)",
      diffRemoveBg: "rgba(239, 68, 68, 0.14)",
      overlayBackdrop: "rgba(3, 6, 14, 0.72)",
    },
  },
};

export const DIMENSION_TOKENS = {
  space: [4, 8, 12, 16, 24, 32, 48],
  radius: { sm: 4, md: 8, lg: 12 },
  controlHeight: 40,
  rowHeight: 48,
  headerMinHeight: 56,
  navWidth: 224,
  navCollapsedWidth: 64,
  drawerWidth: 480,
  modalWidth: { confirm: 440, default: 640, compare: 960 },
};
