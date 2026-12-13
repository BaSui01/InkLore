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
  | "visual"
  | "coordinator"
  | "default" {
  const key = `${def.definition_key ?? ""} ${def.title ?? ""}`.toLowerCase();
  const kinds = def.task_kinds ?? [];

  if (
    key.includes("visual") ||
    key.includes("art") ||
    key.includes("image") ||
    key.includes("美术") ||
    key.includes("视觉") ||
    key.includes("画师")
  ) {
    return "visual";
  }
  if (
    key.includes("compliance") ||
    key.includes("audit") ||
    key.includes("质检") ||
    key.includes("审校") ||
    key.includes("合规")
  ) {
    return "compliance";
  }
  if (
    key.includes("writer") ||
    key.includes("主笔") ||
    key.includes("正文") ||
    key.includes("起草")
  ) {
    return "writer";
  }
  if (
    key.includes("polish") ||
    key.includes("style") ||
    key.includes("润色") ||
    key.includes("文风")
  ) {
    return "polish";
  }
  if (
    key.includes("world") ||
    key.includes("世界观") ||
    key.includes("设定") ||
    key.includes("考据")
  ) {
    return "worldview";
  }
  if (
    key.includes("outline") ||
    key.includes("architect") ||
    key.includes("大纲") ||
    key.includes("规划") ||
    key.includes("策划")
  ) {
    return "outline";
  }
  if (
    key.includes("inspir") ||
    key.includes("灵感")
  ) {
    return "inspiration";
  }

  if (kinds.includes("compliance_audit") || kinds.includes("compliance_rewrite")) {
    return "compliance";
  }
  if (kinds.includes("chapter_draft")) {
    return "writer";
  }
  if (kinds.includes("chapter_rewrite")) {
    return "polish";
  }
  if (kinds.includes("worldview_suggest")) {
    return "worldview";
  }
  if (kinds.includes("outline_suggest")) {
    return "outline";
  }
  if (kinds.includes("inspiration_analyze")) {
    return "inspiration";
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
    case "visual":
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

/** Return a concise 1-line Chinese specialty description for roster grids and @ mention menus. */
export function resolveAgentSpecialty(def: Partial<AgentRoleIdentity>): string {
  const key = `${def.definition_key ?? ""} ${def.title ?? ""}`.toLowerCase();
  if (key.includes("orchestrat") || key.includes("chief") || key.includes("总控") || key.includes("编排")) {
    return "统筹拆解任务并调度专职子代理";
  }
  switch (matchAgentRole(def)) {
    case "worldview":
      return "考据角色卡、关系图谱与事实账本";
    case "outline":
      return "规划分卷结构、章纲节奏与伏笔回收";
    case "writer":
      return "承接上下文起草与续写高质量章节正文";
    case "polish":
      return "精修文风韵律、对白张力与局部改写";
    case "visual":
      return "生成书籍封面、角色立绘与场景视觉图";
    case "compliance":
      return "核查设定矛盾、逻辑漏洞与内容合规";
    case "inspiration":
      return "脑洞立项建书与多维设定架构";
    case "coordinator":
      return "协调多环节创作流程与进度推进";
    default:
      return "专职辅助小说创作与工作区维护";
  }
}
