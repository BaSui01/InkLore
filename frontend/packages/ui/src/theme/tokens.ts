/**
 * @inklore/ui - 设计系统语义 Token
 * Creator 与 Admin 共用的语义颜色及主题映射。
 */

import { Audience } from "@inklore/contracts";

export type ThemeMode = "light" | "dark";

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
  diffAddBg: string;
  diffRemoveBg: string;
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
      diffAddBg: "#E6F2EA",
      diffRemoveBg: "#F9E7E5",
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
      diffAddBg: "#1D3526",
      diffRemoveBg: "#432826",
    },
  },
  admin: {
    light: {
      bgCanvas: "#F4F5F0",
      bgSurface: "#FFFFFF",
      bgPaper: "#FCFCFA",
      bgSubtle: "#EBEDE7",
      textPrimary: "#1E2420",
      textSecondary: "#4B554E",
      textMuted: "#5F6A62",
      borderDecorative: "#D8DDD4",
      borderControl: "#78847B",
      borderSubtle: "#E7EAE3",
      actionPrimary: "#2F5748",
      actionOnPrimary: "#FFFFFF",
      actionHover: "#244539",
      focusRing: "#42715F",
      statusSuccess: "#246342",
      statusWarning: "#8F571C",
      statusDanger: "#A63830",
      statusInfo: "#2F5748",
      diffAddBg: "#E6F2EA",
      diffRemoveBg: "#F9E7E5",
    },
    dark: {
      bgCanvas: "#161A17",
      bgSurface: "#1E231F",
      bgPaper: "#232924",
      bgSubtle: "#2A312C",
      textPrimary: "#ECEEE9",
      textSecondary: "#C5CCC4",
      textMuted: "#9CA69D",
      borderDecorative: "#3D463F",
      borderControl: "#8B988E",
      borderSubtle: "#2E352F",
      actionPrimary: "#9BC2A2",
      actionOnPrimary: "#152119",
      actionHover: "#B2D4B8",
      focusRing: "#9BC2A2",
      statusSuccess: "#8CC999",
      statusWarning: "#E5BA7E",
      statusDanger: "#E8968E",
      statusInfo: "#9BC2A2",
      diffAddBg: "#1D3526",
      diffRemoveBg: "#432826",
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
