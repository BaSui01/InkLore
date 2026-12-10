import React from "react";
import type { CatalogDefinition } from "@inklore/contracts";
import { AgentAvatarIcon } from "@inklore/ui";

export type AgentRoleIdentity = Pick<
  CatalogDefinition,
  "definition_key" | "title" | "task_kinds"
> & {
  role?: string | null;
  node_key?: string | null;
};

export interface AgentRoleTone {
  iconColor: string;
  tileBg: string;
  tileBorder: string;
}

function matchAgentRole(def: Partial<AgentRoleIdentity>):
  | "compliance"
  | "polish"
  | "worldview"
  | "outline"
  | "inspiration"
  | "writer"
  | "coordinator"
  | "default" {
  const key = `${def.definition_key ?? ""} ${def.title ?? ""}`.toLowerCase();
  const kinds = def.task_kinds ?? [];

  if (
    kinds.includes("compliance_audit") ||
    kinds.includes("compliance_rewrite") ||
    key.includes("compliance") ||
    key.includes("audit") ||
    key.includes("质检") ||
    key.includes("审校") ||
    key.includes("合规")
  ) {
    return "compliance";
  }
  if (
    kinds.includes("chapter_rewrite") ||
    key.includes("polish") ||
    key.includes("style") ||
    key.includes("润色") ||
    key.includes("文风")
  ) {
    return "polish";
  }
  if (
    kinds.includes("worldview_suggest") ||
    key.includes("world") ||
    key.includes("世界观") ||
    key.includes("设定")
  ) {
    return "worldview";
  }
  if (
    kinds.includes("outline_suggest") ||
    key.includes("outline") ||
    key.includes("architect") ||
    key.includes("大纲") ||
    key.includes("规划") ||
    key.includes("策划")
  ) {
    return "outline";
  }
  if (
    kinds.includes("inspiration_analyze") ||
    key.includes("inspir") ||
    key.includes("灵感")
  ) {
    return "inspiration";
  }
  if (
    kinds.includes("chapter_draft") ||
    key.includes("writer") ||
    key.includes("主笔") ||
    key.includes("正文") ||
    key.includes("起草")
  ) {
    return "writer";
  }
  if (
    key.includes("plan") ||
    key.includes("lead") ||
    key.includes("coord") ||
    key.includes("导演") ||
    key.includes("统筹")
  ) {
    return "coordinator";
  }
  return "default";
}

export function renderAgentRoleIcon(
  def: Partial<AgentRoleIdentity>,
  size = 18
): React.ReactNode {
  return (
    <AgentAvatarIcon
      definitionKey={def.definition_key}
      taskKinds={def.task_kinds}
      role={def.role}
      nodeKey={def.node_key}
      size={size}
    />
  );
}

export function getAgentRoleTone(def: Partial<AgentRoleIdentity>): AgentRoleTone {
  switch (matchAgentRole(def)) {
    case "compliance":
      return {
        iconColor: "var(--status-success)",
        tileBg: "color-mix(in srgb, var(--status-success) 10%, var(--bg-canvas))",
        tileBorder: "color-mix(in srgb, var(--status-success) 24%, transparent)",
      };
    case "polish":
    case "inspiration":
      return {
        iconColor: "var(--accent-gold-text)",
        tileBg: "color-mix(in srgb, var(--accent-gold) 14%, var(--bg-canvas))",
        tileBorder: "color-mix(in srgb, var(--accent-gold) 28%, transparent)",
      };
    case "worldview":
    case "outline":
      return {
        iconColor: "var(--status-info)",
        tileBg: "color-mix(in srgb, var(--status-info) 11%, var(--bg-canvas))",
        tileBorder: "color-mix(in srgb, var(--status-info) 24%, transparent)",
      };
    case "writer":
    case "coordinator":
    default:
      return {
        iconColor: "var(--action-primary)",
        tileBg: "color-mix(in srgb, var(--action-primary) 11%, var(--bg-canvas))",
        tileBorder: "color-mix(in srgb, var(--action-primary) 24%, transparent)",
      };
  }
}

export function getAgentTaskKindLabel(
  t: (key: string, ...args: string[]) => string,
  kind: string
): string {
  const i18nKey = `home.hub.taskKind.${kind}`;
  const translated = t(i18nKey);
  return translated === i18nKey ? kind : translated;
}
