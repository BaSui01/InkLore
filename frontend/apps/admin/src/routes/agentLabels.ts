import type { AgentDefinitionView } from "../api/adminApi";

export const BUILTIN_TOOL_KEYS = new Set([
  // Consolidated builtin tools
  "ask_user",
  "delegate_subagent",
  "web_research",
  "novel_project",
  "novel_chapters",
  "novel_chapter_delete",
  "novel_outline",
  "novel_worldview",
  "novel_knowledge",
  "novel_generate_image",
  // Legacy keys kept so historical runs/bindings continue to localize cleanly
  "web_search",
  "web_fetch",
  "novel_read_outline",
  "novel_query_worldview",
  "novel_read_chapters",
  "platform_utc_now",
]);

export function getLocalizedToolName(
  toolKey: string,
  fallbackTitle: string | undefined,
  t: (key: string, ...args: any[]) => string,
): string {
  if (BUILTIN_TOOL_KEYS.has(toolKey)) {
    return t(`admin.agents.tool_name.${toolKey}`);
  }
  return fallbackTitle || toolKey;
}

export function inferNodeRoleForDefinition(def: AgentDefinitionView): string {
  if (def.node_role) return def.node_role;
  if (def.is_orchestrator || def.is_default_orchestrator) return "supervisor";
  const kinds = def.task_kinds || [];
  if (kinds.some((k) => k.startsWith("compliance_"))) return "reviewer";
  if (kinds.includes("chapter_draft")) return "writer";
  if (kinds.includes("chapter_rewrite")) return "polisher";
  if (kinds.includes("outline_suggest") || kinds.includes("worldview_suggest") || kinds.includes("inspiration_analyze")) return "structure";
  return "writer";
}

export function buildUniqueNodeKey(baseSeed: string, existingKeys: Set<string>): string {
  const cleaned = baseSeed
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 56);
  const root = cleaned || "agent_step";
  if (!existingKeys.has(root)) return root;
  let seq = 2;
  while (existingKeys.has(`${root}_${seq}`)) {
    seq += 1;
  }
  return `${root}_${seq}`;
}

export function groupNodesByStage<T extends { node_key: string; depends_on?: string[] }>(
  nodes: T[],
): Array<Array<{ node: T; index: number }>> {
  if (nodes.length === 0) return [];
  const keyToIdx = new Map<string, number>();
  nodes.forEach((n, idx) => {
    if (n.node_key && !keyToIdx.has(n.node_key)) {
      keyToIdx.set(n.node_key, idx);
    }
  });

  const memo = new Map<number, number>();
  const visiting = new Set<number>();

  const computeStage = (idx: number): number => {
    if (memo.has(idx)) return memo.get(idx)!;
    if (visiting.has(idx)) return 0;
    visiting.add(idx);
    let maxUpstream = -1;
    for (const depKey of nodes[idx]?.depends_on ?? []) {
      const depIdx = keyToIdx.get(depKey);
      if (depIdx !== undefined && depIdx !== idx) {
        maxUpstream = Math.max(maxUpstream, computeStage(depIdx));
      }
    }
    visiting.delete(idx);
    const stage = maxUpstream + 1;
    memo.set(idx, stage);
    return stage;
  };

  const stageBuckets = new Map<number, Array<{ node: T; index: number }>>();
  let maxStage = 0;
  nodes.forEach((node, index) => {
    const stage = computeStage(index);
    maxStage = Math.max(maxStage, stage);
    const bucket = stageBuckets.get(stage) ?? [];
    bucket.push({ node, index });
    stageBuckets.set(stage, bucket);
  });

  const out: Array<Array<{ node: T; index: number }>> = [];
  for (let s = 0; s <= maxStage; s += 1) {
    const bucket = stageBuckets.get(s);
    if (bucket && bucket.length > 0) out.push(bucket);
  }
  return out;
}
