export type CenterWorkspaceSelection =
  | { kind: "chapter" }
  | { kind: "versions" }
  | { kind: "book" }
  | { kind: "worldview_graph"; focusNodeId?: string; focusRelationId?: string }
  | { kind: "character"; id: string }
  | { kind: "lore"; id: string }
  | { kind: "relation"; id: string }
  | { kind: "outline_node"; id: string }
  | { kind: "outline_beat"; id: string }
  | { kind: "scene"; id: string }
  | { kind: "clue"; id: string }
  | { kind: "knowledge_doc"; id: string }
  | { kind: "media_asset"; id: string }
  | { kind: "pacing_analysis" }
  | { kind: "inspiration" };

export const MAX_OPEN_CENTER_TABS = 8;

export function getCenterSelectionKey(selection: CenterWorkspaceSelection): string {
  if ("id" in selection) {
    return `${selection.kind}:${selection.id}`;
  }
  return selection.kind;
}

export function isCenterSelectionActive(
  selection: CenterWorkspaceSelection | undefined,
  kind: CenterWorkspaceSelection["kind"],
  id?: string
): boolean {
  if (!selection || selection.kind !== kind) return false;
  if ("id" in selection) {
    return id !== undefined && selection.id === id;
  }
  return true;
}

export function upsertCenterTab(
  tabs: CenterWorkspaceSelection[],
  next: CenterWorkspaceSelection
): CenterWorkspaceSelection[] {
  const nextKey = getCenterSelectionKey(next);
  const existingIdx = tabs.findIndex((item) => getCenterSelectionKey(item) === nextKey);
  if (existingIdx >= 0) {
    // Update metadata (e.g. worldview_graph focusNodeId) without reordering tabs.
    return tabs.map((item, idx) => (idx === existingIdx ? next : item));
  }
  const merged = [...tabs, next];
  if (merged.length <= MAX_OPEN_CENTER_TABS) {
    return merged;
  }
  // Keep pinned chapter tab (index 0) and drop oldest secondary tab.
  const dropIdx = merged.findIndex((item) => item.kind !== "chapter");
  if (dropIdx >= 0) {
    return merged.filter((_, idx) => idx !== dropIdx);
  }
  return merged.slice(merged.length - MAX_OPEN_CENTER_TABS);
}

export function removeCenterTab(
  tabs: CenterWorkspaceSelection[],
  targetKey: string,
  activeSelection: CenterWorkspaceSelection
): { tabs: CenterWorkspaceSelection[]; active: CenterWorkspaceSelection } {
  const targetIdx = tabs.findIndex((item) => getCenterSelectionKey(item) === targetKey);
  if (targetIdx < 0 || tabs[targetIdx].kind === "chapter") {
    return { tabs, active: activeSelection };
  }
  const nextTabs = tabs.filter((_, idx) => idx !== targetIdx);
  if (getCenterSelectionKey(activeSelection) !== targetKey) {
    return { tabs: nextTabs, active: activeSelection };
  }
  const fallback = nextTabs[Math.min(targetIdx, nextTabs.length - 1)] ?? { kind: "chapter" as const };
  return { tabs: nextTabs, active: fallback };
}
