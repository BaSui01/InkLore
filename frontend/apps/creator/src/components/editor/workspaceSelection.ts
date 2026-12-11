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
  | { kind: "media_asset"; id: string };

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
