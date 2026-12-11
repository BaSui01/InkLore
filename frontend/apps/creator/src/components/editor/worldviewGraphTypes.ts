import React from "react";
import {
  BookMarked,
  MapPin,
  ScrollText,
  Shield,
  Sparkles,
  Wand2,
} from "lucide-react";
import type {
  Character,
  LoreCategory,
  LoreEntry,
  WorldRelation,
} from "@inklore/contracts";

export type GraphFilter = "all" | "characters" | "connected";
export type GraphLayout = "core" | "force" | "circle";
export type EdgeSemanticKind = "interpersonal" | "affiliation" | "lore" | "conflict" | "scene";
export type Point = { x: number; y: number };

export interface GraphNodeItem {
  id: string;
  label: string;
  entityKind: "character" | "lore" | "entity";
  roleType?: string;
  loreCategory?: string;
  portraitFileId?: string | null;
  degree: number;
  weightScore: number;
  character?: Character;
  loreItem?: LoreEntry;
}

export interface GraphEdgeItem {
  id: string;
  source: string;
  target: string;
  predicate: string;
  weight: number;
  semantic: EdgeSemanticKind;
  isDerivedScene?: boolean;
  description?: string;
  relation?: WorldRelation;
}

export interface PathTraceResult {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  steps: Array<{
    fromId: string;
    fromLabel: string;
    toId: string;
    toLabel: string;
    edgeId: string;
    predicate: string;
    reverse: boolean;
  }>;
}

export function edgeSemanticAccent(semantic: EdgeSemanticKind): string {
  switch (semantic) {
    case "conflict":
      return "var(--status-danger)";
    case "affiliation":
      return "var(--status-success)";
    case "lore":
      return "var(--status-info)";
    case "scene":
      return "var(--text-secondary)";
    default:
      return "var(--status-warning)";
  }
}

export function edgeSemanticLabel(semantic: EdgeSemanticKind): string {
  switch (semantic) {
    case "conflict":
      return "冲突对立";
    case "affiliation":
      return "势力归属";
    case "lore":
      return "器法秘闻";
    case "scene":
      return "场次联动";
    default:
      return "人物羁绊";
  }
}

export function roleLabel(role: string | undefined): string {
  switch (role) {
    case "protagonist":
      return "主角";
    case "antagonist":
      return "反派";
    case "supporting":
      return "配角";
    default:
      return "其他";
  }
}

export function normalizeRoleForBackend(
  role: string | undefined
): "protagonist" | "supporting" | "antagonist" | "other" {
  if (role === "protagonist" || role === "supporting" || role === "antagonist") return role;
  return "other";
}

export function normalizeLoreCategory(cat: string | undefined): LoreCategory {
  if (
    cat === "faction" ||
    cat === "place" ||
    cat === "system" ||
    cat === "item" ||
    cat === "history" ||
    cat === "other"
  ) {
    return cat;
  }
  if (cat === "power_system") return "system";
  if (cat === "geography") return "place";
  return "other";
}

export function loreCategoryLabel(cat: string | undefined): string {
  switch (normalizeLoreCategory(cat)) {
    case "faction":
      return "势力";
    case "place":
      return "地域";
    case "system":
      return "体系";
    case "item":
      return "法宝";
    case "history":
      return "纪年";
    default:
      return "词条";
  }
}

export function renderLoreIcon(cat: string | undefined, className = "w-5 h-5") {
  switch (normalizeLoreCategory(cat)) {
    case "faction":
      return React.createElement(Shield, { className });
    case "place":
      return React.createElement(MapPin, { className });
    case "system":
      return React.createElement(Sparkles, { className });
    case "item":
      return React.createElement(Wand2, { className });
    case "history":
      return React.createElement(ScrollText, { className });
    default:
      return React.createElement(BookMarked, { className });
  }
}

export function roleAccentVar(node: GraphNodeItem): string {
  if (node.entityKind === "lore") return "var(--status-success)";
  if (node.roleType === "protagonist") return "var(--action-primary)";
  if (node.roleType === "antagonist") return "var(--status-danger)";
  return "var(--status-warning)";
}

export function nodeRadius(node: GraphNodeItem, isCoreHub: boolean): number {
  if (isCoreHub) return 38;
  if (node.entityKind === "character") {
    if (node.roleType === "protagonist") return 36;
    if (node.degree > 0) return 31;
    return 27;
  }
  return node.degree > 0 ? 30 : 27;
}
