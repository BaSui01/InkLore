import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Box,
  Camera,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Compass,
  GitFork,
  Link2,
  Maximize,
  Orbit,
  Plus,
  RefreshCw,
  Route,
  Share2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge, Button, Input, Modal, Textarea, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type {
  Character,
  LoreEntry,
  MediaAsset,
  Scene,
  WorldRelation,
  WorldviewGraph,
} from "@inklore/contracts";
import type { CenterWorkspaceSelection } from "./workspaceSelection";
import { VisualAssetFrame } from "./VisualAssetFrame";
import type { WorldviewGraph3DHandle } from "./WorldviewGraph3DStage";
import {
  edgeSemanticAccent,
  edgeSemanticLabel,
  loreCategoryLabel,
  nodeRadius,
  normalizeLoreCategory,
  normalizeRoleForBackend,
  renderLoreIcon,
  roleAccentVar,
  roleLabel,
  type EdgeSemanticKind,
  type GraphEdgeItem,
  type GraphFilter,
  type GraphLayout,
  type GraphNodeItem,
  type PathTraceResult,
  type Point,
} from "./worldviewGraphTypes";

const LazyWorldviewGraph3DStage = React.lazy(() => import("./WorldviewGraph3DStage"));

export interface WorldviewGraphPanelProps {
  novelId: string;
  novelTitle?: string;
  characters: Character[];
  lore: LoreEntry[];
  relations: WorldRelation[];
  scenes?: Scene[];
  mediaAssets?: MediaAsset[];
  activeChapterTitle?: string;
  focusNodeId?: string;
  focusRelationId?: string;
  onBackToEditor?: () => void;
  onCharacterUpdated?: (updated: Character) => void;
  onLoreUpdated?: (updated: LoreEntry) => void;
  onRelationCreated?: (created: WorldRelation) => void;
  onMediaGenerated?: () => void;
  onSelectCenter: (selection: CenterWorkspaceSelection) => void;
}

const GRAPH_PREDICATE_PRESETS = [
  "师徒",
  "同门",
  "父女",
  "隶属",
  "掌管坐镇",
  "重构解析",
  "研造使用",
  "协助校准",
  "身负秘闻",
  "暗中推演",
  "传承自",
  "宿敌",
];

function classifyEdgeSemantic(
  predicate: string,
  sourceNode?: GraphNodeItem,
  targetNode?: GraphNodeItem
): EdgeSemanticKind {
  if (/敌|宿敌|对立|冲突|背叛|仇|击杀|克制|猜忌/.test(predicate)) return "conflict";
  if (/隶属|掌管|坐镇|加入|门下|弟子|首座|创立|统领|归属/.test(predicate)) return "affiliation";
  if (
    sourceNode?.entityKind === "lore" ||
    targetNode?.entityKind === "lore" ||
    /传承|重构|研造|校准|持有|秘闻|推演|功法|法宝/.test(predicate)
  ) {
    return "lore";
  }
  return "interpersonal";
}

interface PositionedEdge extends GraphEdgeItem {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  mx: number;
  my: number;
}

function findShortestPath(
  startId: string,
  targetId: string,
  edges: GraphEdgeItem[],
  nodeById: Map<string, GraphNodeItem>
): PathTraceResult | null {
  if (!startId || !targetId || startId === targetId) return null;
  const adj = new Map<string, Array<{ nextId: string; edge: GraphEdgeItem; reverse: boolean }>>();
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source)!.push({ nextId: e.target, edge: e, reverse: false });
    adj.get(e.target)!.push({ nextId: e.source, edge: e, reverse: true });
  }

  const visited = new Set<string>([startId]);
  const prev = new Map<string, { fromId: string; edge: GraphEdgeItem; reverse: boolean }>();
  const queue: string[] = [startId];
  let found = false;

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === targetId) {
      found = true;
      break;
    }
    for (const hop of adj.get(cur) || []) {
      if (visited.has(hop.nextId)) continue;
      visited.add(hop.nextId);
      prev.set(hop.nextId, { fromId: cur, edge: hop.edge, reverse: hop.reverse });
      queue.push(hop.nextId);
    }
  }

  if (!found) return null;

  const nodeIds = new Set<string>([startId, targetId]);
  const edgeIds = new Set<string>();
  const steps: PathTraceResult["steps"] = [];

  let cursor = targetId;
  while (cursor !== startId) {
    const info = prev.get(cursor);
    if (!info) break;
    nodeIds.add(info.fromId);
    nodeIds.add(cursor);
    edgeIds.add(info.edge.id);
    steps.unshift({
      fromId: info.fromId,
      fromLabel: nodeById.get(info.fromId)?.label || info.fromId.slice(0, 6),
      toId: cursor,
      toLabel: nodeById.get(cursor)?.label || cursor.slice(0, 6),
      edgeId: info.edge.id,
      predicate: info.edge.predicate,
      reverse: info.reverse,
    });
    cursor = info.fromId;
  }

  return { nodeIds, edgeIds, steps };
}

function computeConstellationPositions(
  nodes: GraphNodeItem[],
  edges: GraphEdgeItem[],
  coreHubId: string
): { positions: Record<string, Point>; rings: number[] } {
  const positions: Record<string, Point> = {};
  if (nodes.length === 0) return { positions, rings: [] };

  const hasEdges = edges.length > 0;
  if (!hasEdges) {
    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(nodes.length))));
    const rows = Math.ceil(nodes.length / cols);
    const gapX = 185;
    const gapY = 160;
    nodes.forEach((n, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      positions[n.id] = {
        x: (col - (cols - 1) / 2) * gapX,
        y: (row - (rows - 1) / 2) * gapY,
      };
    });
    return { positions, rings: [] };
  }

  const hubId = coreHubId || nodes[0].id;
  const nodeSet = new Set(nodes.map((n) => n.id));
  const adj = new Map<string, Set<string>>();
  for (const id of nodeSet) adj.set(id, new Set());
  for (const e of edges) {
    if (!nodeSet.has(e.source) || !nodeSet.has(e.target)) continue;
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
  }

  const dist = new Map<string, number>([[hubId, 0]]);
  const parent = new Map<string, string>();
  const queue: string[] = [hubId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = dist.get(cur) ?? 0;
    for (const nb of adj.get(cur) || []) {
      if (!dist.has(nb)) {
        dist.set(nb, d + 1);
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }

  positions[hubId] = { x: 0, y: 0 };

  const ring1Raw = nodes.filter((n) => n.id !== hubId && dist.get(n.id) === 1);
  const ring2Raw = nodes.filter((n) => n.id !== hubId && (dist.get(n.id) ?? 99) >= 2);

  // Sort Ring 1 greedily to place mutually connected nodes adjacent
  const ring1Ordered: GraphNodeItem[] = [];
  const remaining = ring1Raw.toSorted((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));
  if (remaining.length > 0) {
    ring1Ordered.push(remaining.shift()!);
    while (remaining.length > 0) {
      const last = ring1Ordered[ring1Ordered.length - 1];
      let bestIdx = 0;
      let bestScore = -1;
      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        const linkedToLast = adj.get(last.id)?.has(cand.id) ? 10 : 0;
        const score = linkedToLast + cand.degree * 0.1;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      ring1Ordered.push(remaining.splice(bestIdx, 1)[0]);
    }
  }

  const r1 = ring1Ordered.length > 0 ? Math.max(225, ring1Ordered.length * 44) : 225;
  const r2 = r1 + 175;
  const angleById = new Map<string, number>();

  ring1Ordered.forEach((n, idx) => {
    // Golden-tilt start angle avoids crowding vertical center text with hub caption
    const angle = -Math.PI * 0.78 + (idx * 2 * Math.PI) / Math.max(1, ring1Ordered.length);
    angleById.set(n.id, angle);
    positions[n.id] = {
      x: Math.cos(angle) * r1,
      y: Math.sin(angle) * r1,
    };
  });

  if (ring2Raw.length > 0) {
    const sortedRing2 = ring2Raw.toSorted((a, b) => {
      const pa = parent.get(a.id);
      const pb = parent.get(b.id);
      const aa = pa && angleById.has(pa) ? angleById.get(pa)! : 0;
      const ab = pb && angleById.has(pb) ? angleById.get(pb)! : 0;
      return aa - ab || b.degree - a.degree;
    });

    const minSep = (2 * Math.PI) / Math.max(6, sortedRing2.length * 1.4);
    const usedAngles: number[] = [];
    sortedRing2.forEach((n, idx) => {
      const pId = parent.get(n.id);
      let angle =
        pId && angleById.has(pId)
          ? angleById.get(pId)!
          : -Math.PI * 0.65 + (idx * 2 * Math.PI) / Math.max(1, sortedRing2.length);
      for (let attempt = 0; attempt < 24; attempt++) {
        const conflict = usedAngles.some((u) => {
          const diff = Math.abs(Math.atan2(Math.sin(angle - u), Math.cos(angle - u)));
          return diff < minSep;
        });
        if (!conflict) break;
        angle += minSep * (attempt % 2 === 0 ? 1 : -1) * Math.ceil((attempt + 1) / 2);
      }
      usedAngles.push(angle);
      angleById.set(n.id, angle);
      positions[n.id] = {
        x: Math.cos(angle) * r2,
        y: Math.sin(angle) * r2,
      };
    });
  }

  const rings = ring2Raw.length > 0 ? [r1, r2] : ring1Ordered.length > 0 ? [r1] : [];
  return { positions, rings };
}

function computeForcePositions(nodes: GraphNodeItem[], edges: GraphEdgeItem[]): Record<string, Point> {
  const positions: Record<string, Point> = {};
  const n = nodes.length;
  if (n === 0) return positions;
  if (n === 1) {
    positions[nodes[0].id] = { x: 0, y: 0 };
    return positions;
  }

  const sorted = nodes.toSorted(
    (a, b) => b.degree - a.degree || (a.roleType === "protagonist" ? -1 : 1) || a.label.localeCompare(b.label)
  );

  // Deterministic spiral seed
  sorted.forEach((node, i) => {
    if (i === 0 && node.degree > 0) {
      positions[node.id] = { x: 0, y: 0 };
    } else {
      const angle = i * 2.39996;
      const radius = 95 + Math.sqrt(i) * 95;
      positions[node.id] = {
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      };
    }
  });

  const k = 215;
  const disp: Record<string, Point> = {};
  for (let iter = 0; iter < 180; iter++) {
    const temp = 42 * (1 - iter / 180) + 1.5;
    for (const node of sorted) disp[node.id] = { x: 0, y: 0 };

    // Pairwise repulsion
    for (let i = 0; i < n; i++) {
      const u = sorted[i];
      for (let j = i + 1; j < n; j++) {
        const v = sorted[j];
        const dx = positions[u.id].x - positions[v.id].x;
        const dy = positions[u.id].y - positions[v.id].y;
        const dist = Math.max(12, Math.hypot(dx, dy));
        const force = (k * k) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[u.id].x += fx;
        disp[u.id].y += fy;
        disp[v.id].x -= fx;
        disp[v.id].y -= fy;
      }
    }

    // Spring attraction along edges
    for (const e of edges) {
      const pu = positions[e.source];
      const pv = positions[e.target];
      if (!pu || !pv) continue;
      const dx = pu.x - pv.x;
      const dy = pu.y - pv.y;
      const dist = Math.max(12, Math.hypot(dx, dy));
      const ideal = 215;
      const force = ((dist - ideal) * dist) / (k * 1.45);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      disp[e.source].x -= fx;
      disp[e.source].y -= fy;
      disp[e.target].x += fx;
      disp[e.target].y += fy;
    }

    // Gentle center gravity
    for (const node of sorted) {
      const p = positions[node.id];
      disp[node.id].x -= p.x * 0.065;
      disp[node.id].y -= p.y * 0.065;
    }

    for (const node of sorted) {
      const d = disp[node.id];
      const mag = Math.max(0.001, Math.hypot(d.x, d.y));
      const step = Math.min(mag, temp);
      positions[node.id].x += (d.x / mag) * step;
      positions[node.id].y += (d.y / mag) * step;
    }
  }

  return positions;
}

function computeCirclePositions(nodes: GraphNodeItem[]): Record<string, Point> {
  const positions: Record<string, Point> = {};
  if (nodes.length === 0) return positions;
  if (nodes.length === 1) {
    positions[nodes[0].id] = { x: 0, y: 0 };
    return positions;
  }
  const rank = (n: GraphNodeItem) => {
    if (n.entityKind === "character") {
      if (n.roleType === "protagonist") return 0;
      if (n.roleType === "supporting") return 1;
      if (n.roleType === "antagonist") return 2;
      return 3;
    }
    return 4;
  };
  const sorted = nodes.toSorted((a, b) => rank(a) - rank(b) || b.degree - a.degree || a.label.localeCompare(b.label));
  const r = Math.max(210, sorted.length * 40);
  sorted.forEach((n, idx) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / sorted.length;
    positions[n.id] = {
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
    };
  });
  return positions;
}

export function WorldviewGraphPanel({
  novelId,
  novelTitle,
  characters,
  lore,
  relations,
  scenes = [],
  mediaAssets = [],
  focusNodeId,
  focusRelationId,
  onCharacterUpdated,
  onLoreUpdated,
  onRelationCreated,
  onMediaGenerated,
  onSelectCenter,
}: WorldviewGraphPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const stageRef = useRef<HTMLDivElement>(null);
  const graph3DRef = useRef<WorldviewGraph3DHandle>(null);
  const userMovedCameraRef = useRef(false);
  const panDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
    moved: boolean;
  } | null>(null);
  const nodeDragRef = useRef<{
    id: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const lastDragEndAtRef = useRef(0);

  const [filter, setFilter] = useState<GraphFilter>("all");
  const [layout, setLayout] = useState<GraphLayout>("core");
  const [viewDim, setViewDim] = useState<"3d" | "2d">("3d");
  const [autoRotate3D, setAutoRotate3D] = useState(true);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [focusedCoreId, setFocusedCoreId] = useState<string | null>(null);
  const [showSceneLinks, setShowSceneLinks] = useState(true);
  const [graphData, setGraphData] = useState<WorldviewGraph | null>(null);
  const [loadingGraph, setLoadingGraph] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [traceTargetId, setTraceTargetId] = useState<string>("");
  const [dockExpanded, setDockExpanded] = useState(true);
  const [failedPortraits, setFailedPortraits] = useState<Record<string, boolean>>({});
  const [customPositions, setCustomPositions] = useState<Record<string, Point>>({});
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [reducedMotion, setReducedMotion] = useState(false);

  // In-graph relation creation modal state
  const [createRelOpen, setCreateRelOpen] = useState(false);
  const [createSubjectId, setCreateSubjectId] = useState("");
  const [createObjectId, setCreateObjectId] = useState("");
  const [createPredicate, setCreatePredicate] = useState("");
  const [createWeight, setCreateWeight] = useState("85");
  const [createDesc, setCreateDesc] = useState("");
  const [creatingRel, setCreatingRel] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const loadGraph = useCallback(async () => {
    if (!novelId) return;
    setLoadingGraph(true);
    try {
      const data = await api.worldview.getGraph(novelId);
      setGraphData(data);
    } catch {
      setGraphData(null);
    } finally {
      setLoadingGraph(false);
    }
  }, [api.worldview, novelId]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph, characters.length, lore.length, relations.length]);

  // Build normalized graph nodes & edges
  const { allNodes, allEdges, nodeById, coreHubId, topHubs, sceneLinksCount } = useMemo(() => {
    const nodesMap = new Map<string, GraphNodeItem>();
    const edgesList: GraphEdgeItem[] = [];
    const edgeKeys = new Set<string>();

    for (const c of characters) {
      nodesMap.set(c.id, {
        id: c.id,
        label: c.name,
        entityKind: "character",
        roleType: c.role_type,
        portraitFileId: c.portrait_file_id,
        degree: 0,
        weightScore: 0,
        character: c,
      });
    }

    for (const l of lore) {
      nodesMap.set(l.id, {
        id: l.id,
        label: l.title,
        entityKind: "lore",
        loreCategory: l.category,
        portraitFileId: l.portrait_file_id,
        degree: 0,
        weightScore: 0,
        loreItem: l,
      });
    }

    if (graphData?.nodes) {
      for (const raw of graphData.nodes) {
        const n = raw as unknown as {
          id?: string;
          label?: string;
          name?: string;
          type?: string;
          kind?: string;
        };
        if (!n.id || nodesMap.has(n.id)) continue;
        nodesMap.set(n.id, {
          id: n.id,
          label: n.label || n.name || n.id.slice(0, 8),
          entityKind: n.type === "lore" ? "lore" : "entity",
          degree: 0,
          weightScore: 0,
        });
      }
    }

    for (const r of relations) {
      if (!nodesMap.has(r.subject_id) || !nodesMap.has(r.object_id)) continue;
      const key = `${r.subject_id}|${r.predicate}|${r.object_id}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edgesList.push({
        id: r.id,
        source: r.subject_id,
        target: r.object_id,
        predicate: r.predicate,
        weight: r.weight ?? 60,
        semantic: classifyEdgeSemantic(r.predicate, nodesMap.get(r.subject_id), nodesMap.get(r.object_id)),
        description: r.description,
        relation: r,
      });
    }

    if (graphData?.edges) {
      for (const raw of graphData.edges) {
        const e = raw as unknown as {
          id?: string;
          source?: string;
          target?: string;
          label?: string;
          subject_id?: string;
          object_id?: string;
          predicate?: string;
          weight?: number;
        };
        const source = e.source || e.subject_id || "";
        const target = e.target || e.object_id || "";
        const predicate = e.label || e.predicate || "关联";
        const key = `${source}|${predicate}|${target}`;
        if (!source || !target || !nodesMap.has(source) || !nodesMap.has(target) || edgeKeys.has(key)) {
          continue;
        }
        edgeKeys.add(key);
        edgesList.push({
          id: e.id || key,
          source,
          target,
          predicate,
          weight: typeof e.weight === "number" ? e.weight : 60,
          semantic: classifyEdgeSemantic(predicate, nodesMap.get(source), nodesMap.get(target)),
        });
      }
    }

    // Derived scene POV <-> Location links (toggled via showSceneLinks)
    const derivedSceneEdges: GraphEdgeItem[] = [];
    for (const s of scenes) {
      if (!s.pov_entity_id || !s.location_entity_id) continue;
      if (s.pov_entity_id === s.location_entity_id) continue;
      if (!nodesMap.has(s.pov_entity_id) || !nodesMap.has(s.location_entity_id)) continue;
      const key = `scene|${s.pov_entity_id}|${s.location_entity_id}|${s.id}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      derivedSceneEdges.push({
        id: `scene-${s.id}`,
        source: s.pov_entity_id,
        target: s.location_entity_id,
        predicate: `场次 · ${s.title}`,
        weight: 55,
        semantic: "scene",
        isDerivedScene: true,
        description: s.summary || "由章节场景 POV 视角与发生地点自动映射的剧情链路",
      });
    }

    const activeEdges = showSceneLinks ? [...edgesList, ...derivedSceneEdges] : edgesList;

    for (const edge of activeEdges) {
      const sNode = nodesMap.get(edge.source);
      const tNode = nodesMap.get(edge.target);
      if (sNode) {
        sNode.degree += 1;
        sNode.weightScore += edge.weight;
      }
      if (tNode) {
        tNode.degree += 1;
        tNode.weightScore += edge.weight;
      }
    }

    const list = Array.from(nodesMap.values());
    const connected = list.filter((n) => n.degree > 0);
    const sortedHubs = connected.toSorted((a, b) => {
      const ap = a.roleType === "protagonist" ? 1 : 0;
      const bp = b.roleType === "protagonist" ? 1 : 0;
      if (ap !== bp) return bp - ap;
      if (a.degree !== b.degree) return b.degree - a.degree;
      return b.weightScore - a.weightScore;
    });

    const hubId =
      sortedHubs[0]?.id ||
      list.find((n) => n.roleType === "protagonist")?.id ||
      list[0]?.id ||
      "";

    return {
      allNodes: list,
      allEdges: activeEdges,
      nodeById: nodesMap,
      coreHubId: hubId,
      topHubs: sortedHubs.slice(0, 4),
      sceneLinksCount: derivedSceneEdges.length,
    };
  }, [characters, lore, relations, scenes, showSceneLinks, graphData]);

  // Apply filter
  const { visibleNodes, visibleEdges, stageNodes, unlinkedNodes } = useMemo(() => {
    const filteredNodes = allNodes.filter((n) => {
      if (filter === "characters") return n.entityKind === "character";
      if (filter === "connected") return n.degree > 0;
      return true;
    });
    const visibleSet = new Set(filteredNodes.map((n) => n.id));
    const filteredEdges = allEdges.filter((e) => visibleSet.has(e.source) && visibleSet.has(e.target));

    if (layout === "core" && filteredEdges.length > 0) {
      const connectedOnStage = filteredNodes.filter((n) =>
        filteredEdges.some((e) => e.source === n.id || e.target === n.id)
      );
      const connectedSet = new Set(connectedOnStage.map((n) => n.id));
      const unlinked = filteredNodes.filter((n) => !connectedSet.has(n.id));
      return {
        visibleNodes: filteredNodes,
        visibleEdges: filteredEdges,
        stageNodes: connectedOnStage.length > 0 ? connectedOnStage : filteredNodes,
        unlinkedNodes: unlinked,
      };
    }

    return {
      visibleNodes: filteredNodes,
      visibleEdges: filteredEdges,
      stageNodes: filteredNodes,
      unlinkedNodes: [] as GraphNodeItem[],
    };
  }, [allNodes, allEdges, filter, layout]);

  // Reset manual overrides when layout/filter/data shape changes
  useEffect(() => {
    setCustomPositions({});
    userMovedCameraRef.current = false;
  }, [layout, filter, stageNodes.length, visibleEdges.length]);

  const { basePositions, orbitalRings, activeHubId } = useMemo(() => {
    if (stageNodes.length === 0) {
      return { basePositions: {} as Record<string, Point>, orbitalRings: [] as number[], activeHubId: "" };
    }
    const stageSet = new Set(stageNodes.map((n) => n.id));
    const hub =
      (focusedCoreId && stageSet.has(focusedCoreId) ? focusedCoreId : "") ||
      (stageSet.has(coreHubId) ? coreHubId : "") ||
      stageNodes.toSorted((a, b) => b.degree - a.degree)[0]?.id ||
      stageNodes[0].id;

    if (layout === "core") {
      const res = computeConstellationPositions(stageNodes, visibleEdges, hub);
      return { basePositions: res.positions, orbitalRings: res.rings, activeHubId: hub };
    }
    if (layout === "force") {
      return {
        basePositions: computeForcePositions(stageNodes, visibleEdges),
        orbitalRings: [],
        activeHubId: hub,
      };
    }
    return {
      basePositions: computeCirclePositions(stageNodes),
      orbitalRings: [],
      activeHubId: hub,
    };
  }, [stageNodes, visibleEdges, focusedCoreId, coreHubId, layout]);

  const positions = useMemo(() => {
    const merged: Record<string, Point> = { ...basePositions };
    for (const [id, pt] of Object.entries(customPositions)) {
      if (merged[id]) merged[id] = pt;
    }
    return merged;
  }, [basePositions, customPositions]);

  // Compute curved Bezier paths for all visible edges
  const positionedEdges = useMemo<PositionedEdge[]>(() => {
    const pairBuckets = new Map<string, GraphEdgeItem[]>();
    for (const edge of visibleEdges) {
      const a = edge.source < edge.target ? edge.source : edge.target;
      const b = edge.source < edge.target ? edge.target : edge.source;
      const key = `${a}|${b}`;
      if (!pairBuckets.has(key)) pairBuckets.set(key, []);
      pairBuckets.get(key)!.push(edge);
    }

    const result: PositionedEdge[] = [];
    for (const edge of visibleEdges) {
      const p1 = positions[edge.source];
      const p2 = positions[edge.target];
      if (!p1 || !p2) continue;

      const sNode = nodeById.get(edge.source);
      const tNode = nodeById.get(edge.target);
      const r1 = (sNode ? nodeRadius(sNode, sNode.id === activeHubId) : 30) + 6;
      const r2 = (tNode ? nodeRadius(tNode, tNode.id === activeHubId) : 30) + 10;

      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / dist;
      const uy = dy / dist;

      // Determine parallel curve offset
      const a = edge.source < edge.target ? edge.source : edge.target;
      const b = edge.source < edge.target ? edge.target : edge.source;
      const bucket = pairBuckets.get(`${a}|${b}`) || [edge];
      const idx = bucket.indexOf(edge);
      let curveOffset = 22;
      if (bucket.length > 1) {
        const sign = idx % 2 === 0 ? 1 : -1;
        const step = Math.floor(idx / 2) + 1;
        curveOffset = sign * step * 40;
      } else if (edge.source > edge.target) {
        curveOffset = -22;
      }

      const nx = -uy;
      const ny = ux;
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const cx = midX + nx * curveOffset;
      const cy = midY + ny * curveOffset;

      // Start & end vectors aimed toward control point so arrowheads align smoothly
      const sDx = cx - p1.x;
      const sDy = cy - p1.y;
      const sLen = Math.max(1, Math.hypot(sDx, sDy));
      const x1 = p1.x + (sDx / sLen) * r1;
      const y1 = p1.y + (sDy / sLen) * r1;

      const tDx = cx - p2.x;
      const tDy = cy - p2.y;
      const tLen = Math.max(1, Math.hypot(tDx, tDy));
      const x2 = p2.x + (tDx / tLen) * r2;
      const y2 = p2.y + (tDy / tLen) * r2;

      // Exact quadratic Bezier midpoint t = 0.5
      const mx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
      const my = 0.25 * y1 + 0.5 * cy + 0.25 * y2;

      result.push({ ...edge, x1, y1, x2, y2, cx, cy, mx, my });
    }
    return result;
  }, [visibleEdges, positions, nodeById, activeHubId]);

  const inspectorOpen = Boolean(selectedNodeId || selectedEdgeId);
  const unlinkedDockVisible = layout === "core" && unlinkedNodes.length > 0;

  // Auto-fit view helper
  const fitView = useCallback(
    (forceResetOverrides = false) => {
      const stage = stageRef.current;
      if (!stage || stageNodes.length === 0) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) return;

      const posMap = forceResetOverrides ? basePositions : positions;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      for (const n of stageNodes) {
        const pt = posMap[n.id];
        if (!pt) continue;
        minX = Math.min(minX, pt.x - 95);
        maxX = Math.max(maxX, pt.x + 95);
        minY = Math.min(minY, pt.y - 72);
        maxY = Math.max(maxY, pt.y + 102);
      }

      if (!Number.isFinite(minX)) return;

      const padLeft = 28;
      const padRight = inspectorOpen && rect.width >= 768 ? 356 : 28;
      const padTop = 76;
      const padBottom = unlinkedDockVisible ? 76 : 28;

      const availW = Math.max(220, rect.width - padLeft - padRight);
      const availH = Math.max(220, rect.height - padTop - padBottom);
      const boxW = Math.max(180, maxX - minX);
      const boxH = Math.max(180, maxY - minY);

      const nextZoom = Math.max(0.42, Math.min(1.22, Math.min(availW / boxW, availH / boxH)));
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;

      setZoom(nextZoom);
      setPan({
        x: padLeft + availW / 2 - centerX * nextZoom,
        y: padTop + availH / 2 - centerY * nextZoom,
      });
    },
    [stageNodes, basePositions, positions, inspectorOpen, unlinkedDockVisible]
  );

  // Fit on initial mount / layout change / resize when user hasn't dragged camera
  useEffect(() => {
    if (!userMovedCameraRef.current) {
      fitView();
    }
  }, [fitView]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (!userMovedCameraRef.current) {
        fitView();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitView]);

  // Focus smoothly onto a hub or node without colliding with right inspector
  const focusNodeOnCanvas = useCallback(
    (nodeId: string) => {
      const pt = positions[nodeId];
      const stage = stageRef.current;
      if (!pt || !stage) return;
      const rect = stage.getBoundingClientRect();
      const padRight = rect.width >= 768 ? 344 : 24;
      const targetCenterX = (rect.width - padRight) / 2;
      const targetCenterY = rect.height / 2;
      userMovedCameraRef.current = true;
      setPan({
        x: targetCenterX - pt.x * zoom,
        y: targetCenterY - pt.y * zoom,
      });
    },
    [positions, zoom]
  );

  const selectNode = useCallback(
    (nodeId: string, shiftKey = false) => {
      if (shiftKey && selectedNodeId && selectedNodeId !== nodeId) {
        setTraceTargetId(nodeId);
        setSelectedEdgeId(null);
        return;
      }
      setSelectedNodeId(nodeId);
      setSelectedEdgeId(null);
      setTraceTargetId("");

      // Dynamically re-center the constellation around the clicked core node
      if (focusedCoreId !== nodeId) {
        setFocusedCoreId(nodeId);
        setCustomPositions({});
        userMovedCameraRef.current = false;
      }
    },
    [selectedNodeId, focusedCoreId]
  );

  // Sync deep-link focus from sidebar or command shortcuts
  useEffect(() => {
    if (focusRelationId) {
      const matched = visibleEdges.find((e) => e.id === focusRelationId);
      if (matched) {
        setSelectedEdgeId(matched.id);
        setSelectedNodeId(null);
        setTraceTargetId("");
        return;
      }
    }
    if (focusNodeId && nodeById.has(focusNodeId)) {
      selectNode(focusNodeId);
      focusNodeOnCanvas(focusNodeId);
    }
  }, [focusRelationId, focusNodeId, visibleEdges, nodeById]);

  const openCreateRelationModal = useCallback(
    (subjectOverrideId?: string) => {
      if (allNodes.length < 2) {
        toast.info("请至少先创建两个角色或设定词条，再建立关系链路");
        return;
      }
      const subId = subjectOverrideId && nodeById.has(subjectOverrideId) ? subjectOverrideId : allNodes[0].id;
      const objId = allNodes.find((n) => n.id !== subId)?.id || allNodes[1].id;
      setCreateSubjectId(subId);
      setCreateObjectId(objId);
      setCreatePredicate("同门");
      setCreateWeight("85");
      setCreateDesc("");
      setCreateRelOpen(true);
    },
    [allNodes, nodeById, toast]
  );

  const handleCreateRelationSubmit = async () => {
    if (!novelId || !createSubjectId || !createObjectId || !createPredicate.trim()) return;
    if (createSubjectId === createObjectId) {
      toast.warning("主体与客体不能是同一个实体");
      return;
    }
    const weight = Math.max(0, Math.min(100, Math.round(Number(createWeight) || 0)));
    setCreatingRel(true);
    try {
      const created = await api.worldview.createRelation(novelId, {
        subject_id: createSubjectId,
        predicate: createPredicate.trim().slice(0, 60),
        object_id: createObjectId,
        description: createDesc.trim().slice(0, 2000),
        weight,
      });
      onRelationCreated?.(created);
      setCreateRelOpen(false);
      setSelectedNodeId(null);
      setSelectedEdgeId(created.id);
      setTraceTargetId("");
      toast.success(`已建立关系链路：${created.predicate}`);
    } catch (err) {
      reportSafeDiagnostic("creator.graph_create_relation_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingRel(false);
    }
  };

  // Shortest-path trace & ego-network highlighting
  const traceResult = useMemo(() => {
    if (!selectedNodeId || !traceTargetId || selectedNodeId === traceTargetId) return null;
    return findShortestPath(selectedNodeId, traceTargetId, visibleEdges, nodeById);
  }, [selectedNodeId, traceTargetId, visibleEdges, nodeById]);

  const { highlightedNodes, highlightedEdges } = useMemo(() => {
    if (traceResult) {
      return {
        highlightedNodes: traceResult.nodeIds,
        highlightedEdges: traceResult.edgeIds,
      };
    }
    if (selectedNodeId) {
      const nSet = new Set<string>([selectedNodeId]);
      const eSet = new Set<string>();
      for (const e of visibleEdges) {
        if (e.source === selectedNodeId || e.target === selectedNodeId) {
          eSet.add(e.id);
          nSet.add(e.source);
          nSet.add(e.target);
        }
      }
      return { highlightedNodes: nSet, highlightedEdges: eSet };
    }
    if (selectedEdgeId) {
      const edge = visibleEdges.find((e) => e.id === selectedEdgeId);
      if (edge) {
        return {
          highlightedNodes: new Set([edge.source, edge.target]),
          highlightedEdges: new Set([edge.id]),
        };
      }
    }
    return { highlightedNodes: null as Set<string> | null, highlightedEdges: null as Set<string> | null };
  }, [traceResult, selectedNodeId, selectedEdgeId, visibleEdges]);

  // Global window pointer listeners for smooth dragging
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (nodeDragRef.current) {
        const d = nodeDragRef.current;
        const dx = e.clientX - d.startClientX;
        const dy = e.clientY - d.startClientY;
        if (!d.moved && Math.hypot(dx, dy) > 4) d.moved = true;
        if (d.moved) {
          setCustomPositions((prev) => ({
            ...prev,
            [d.id]: {
              x: d.origX + dx / zoom,
              y: d.origY + dy / zoom,
            },
          }));
        }
        return;
      }
      if (panDragRef.current) {
        const p = panDragRef.current;
        const dx = e.clientX - p.startClientX;
        const dy = e.clientY - p.startClientY;
        if (!p.moved && Math.hypot(dx, dy) > 4) {
          p.moved = true;
          userMovedCameraRef.current = true;
        }
        if (p.moved) {
          setPan({ x: p.origPanX + dx, y: p.origPanY + dy });
        }
      }
    };

    const handlePointerUp = () => {
      if (nodeDragRef.current?.moved || panDragRef.current?.moved) {
        lastDragEndAtRef.current = Date.now();
      }
      nodeDragRef.current = null;
      panDragRef.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [zoom]);

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return;
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const scaleFactor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.35, Math.min(2.2, zoom * scaleFactor));
    const worldX = (mouseX - pan.x) / zoom;
    const worldY = (mouseY - pan.y) / zoom;

    userMovedCameraRef.current = true;
    setZoom(nextZoom);
    setPan({
      x: mouseX - worldX * nextZoom,
      y: mouseY - worldY * nextZoom,
    });
  };

  const is3DActive = viewDim === "3d" && !webglUnavailable;

  const handleZoomButton = (factor: number) => {
    if (is3DActive) {
      if (factor > 1) graph3DRef.current?.zoomIn();
      else graph3DRef.current?.zoomOut();
      return;
    }
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.max(0.35, Math.min(2.2, zoom * factor));
    const worldX = (cx - pan.x) / zoom;
    const worldY = (cy - pan.y) / zoom;
    userMovedCameraRef.current = true;
    setZoom(nextZoom);
    setPan({ x: cx - worldX * nextZoom, y: cy - worldY * nextZoom });
  };

  const handleResetView = () => {
    setFocusedCoreId(null);
    userMovedCameraRef.current = false;
    setCustomPositions({});
    if (is3DActive) {
      graph3DRef.current?.resetView();
      return;
    }
    fitView(true);
  };

  const inspectedNode = selectedNodeId ? nodeById.get(selectedNodeId) || null : null;
  const inspectedEdge = selectedEdgeId ? visibleEdges.find((e) => e.id === selectedEdgeId) || null : null;

  const inspectedNodeRelations = useMemo(() => {
    if (!inspectedNode) return [];
    return allEdges.filter((e) => e.source === inspectedNode.id || e.target === inspectedNode.id);
  }, [inspectedNode, allEdges]);

  // Compute 2-hop indirect chains (nodes at exact distance 2 via a bridge entity)
  const twoHopChains = useMemo(() => {
    if (!inspectedNode) return [];
    const directNeighbors = new Map<string, GraphEdgeItem>();
    for (const e of visibleEdges) {
      if (e.source === inspectedNode.id) directNeighbors.set(e.target, e);
      else if (e.target === inspectedNode.id) directNeighbors.set(e.source, e);
    }
    const result: Array<{
      targetNode: GraphNodeItem;
      bridgeNode: GraphNodeItem;
      firstPredicate: string;
      secondPredicate: string;
    }> = [];
    const seenTargets = new Set<string>([inspectedNode.id]);
    for (const k of directNeighbors.keys()) seenTargets.add(k);

    for (const [bridgeId, edge1] of directNeighbors.entries()) {
      const bridgeNode = nodeById.get(bridgeId);
      if (!bridgeNode) continue;
      for (const e2 of visibleEdges) {
        const nextId = e2.source === bridgeId ? e2.target : e2.target === bridgeId ? e2.source : "";
        if (!nextId || seenTargets.has(nextId)) continue;
        const targetNode = nodeById.get(nextId);
        if (!targetNode) continue;
        seenTargets.add(nextId);
        result.push({
          targetNode,
          bridgeNode,
          firstPredicate: edge1.predicate,
          secondPredicate: e2.predicate,
        });
      }
    }
    return result.slice(0, 8);
  }, [inspectedNode, visibleEdges, nodeById]);

  const traceCandidateNodes = useMemo(() => {
    if (!inspectedNode) return [];
    return allNodes.filter((n) => n.id !== inspectedNode.id && n.degree > 0);
  }, [inspectedNode, allNodes]);

  const renderNodeAvatarMini = (node: GraphNodeItem, sizeClass = "w-7 h-7") => {
    const portraitOk = Boolean(node.portraitFileId && !failedPortraits[node.id]);
    const accent = roleAccentVar(node);
    return (
      <span
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center overflow-hidden border",
          sizeClass,
          node.entityKind === "character" ? "rounded-full" : "rounded-lg"
        )}
        style={{
          borderColor: `color-mix(in srgb, ${accent} 45%, var(--border-subtle))`,
          backgroundColor: `color-mix(in srgb, ${accent} 12%, var(--bg-paper))`,
          color: accent,
        }}
      >
        {portraitOk ? (
          <img
            src={`/v1/platform/files/${encodeURIComponent(node.portraitFileId!)}/download`}
            alt={node.label}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
            onError={() => setFailedPortraits((prev) => ({ ...prev, [node.id]: true }))}
          />
        ) : node.entityKind === "character" ? (
          <span className="text-[11px] font-bold">{node.label.trim().slice(0, 1) || "角"}</span>
        ) : (
          renderLoreIcon(node.loreCategory, "w-3.5 h-3.5")
        )}
      </span>
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden">
      {/* Top Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/55 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <Share2 className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <h2 className="truncate text-base font-bold text-[var(--text-primary)]">
            {novelTitle ? `${novelTitle} · 关系图谱` : "全书关系图谱"}
          </h2>
          <span className="hidden sm:inline font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
            {visibleNodes.length} 节点 · {visibleEdges.length} 关系
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {allNodes.length >= 2 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Plus className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              onClick={() => openCreateRelationModal(selectedNodeId ?? undefined)}
              className="h-7 px-2.5 text-[11px]"
            >
              新增关系
            </Button>
          )}
          {sceneLinksCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant={showSceneLinks ? "secondary" : "ghost"}
              icon={<Clapperboard className="w-3.5 h-3.5" />}
              onClick={() => setShowSceneLinks((prev) => !prev)}
              className="h-7 px-2 text-[11px]"
            >
              剧情链路 ({sceneLinksCount})
            </Button>
          )}
          {/* Filter Pills */}
          <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-[11px]">
            {(
              [
                { key: "all", label: "全部" },
                { key: "characters", label: "仅角色" },
                { key: "connected", label: "核心链路" },
              ] as Array<{ key: GraphFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setFilter(opt.key)}
                className={cn(
                  "rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                  filter === opt.key
                    ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* 3D / 2D Dimension Switcher */}
          <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setWebglUnavailable(false);
                setViewDim("3d");
              }}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                is3DActive
                  ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              )}
            >
              <Box className="w-3 h-3" />
              <span>3D 立体</span>
            </button>
            <button
              type="button"
              onClick={() => setViewDim("2d")}
              className={cn(
                "rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                !is3DActive
                  ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              )}
            >
              2D 平面
            </button>
          </div>

          {is3DActive ? (
            <Button
              type="button"
              size="sm"
              variant={autoRotate3D ? "secondary" : "ghost"}
              icon={<Orbit className={cn("w-3.5 h-3.5", autoRotate3D && "text-[var(--action-primary)]")} />}
              onClick={() => setAutoRotate3D((prev) => !prev)}
              className="h-7 px-2 text-[11px]"
              title={autoRotate3D ? "暂停 3D 自转" : "开启 3D 自转"}
            >
              自转
            </Button>
          ) : (
            <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-[11px]">
              {(
                [
                  { key: "core", label: "核心星图" },
                  { key: "force", label: "力导向" },
                  { key: "circle", label: "环形" },
                ] as Array<{ key: GraphLayout; label: string }>
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setLayout(opt.key)}
                  className={cn(
                    "rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                    layout === opt.key
                      ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="放大图谱"
              aria-label="放大图谱"
              onClick={() => handleZoomButton(1.16)}
              className="h-7 w-7"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="缩小图谱"
              aria-label="缩小图谱"
              onClick={() => handleZoomButton(0.86)}
              className="h-7 w-7"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="重置并适应画布"
              aria-label="适应画布"
              onClick={handleResetView}
              className="h-7 w-7"
            >
              <Maximize className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="刷新图谱数据"
              aria-label="刷新图谱"
              onClick={() => void loadGraph()}
              className="h-7 w-7"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", loadingGraph && "animate-spin")} />
            </Button>
          </div>
        </div>
      </div>

      {/* Full-Bleed Constellation Stage (3D Stereo / 2D Planar) */}
      <div
        ref={stageRef}
        onWheel={is3DActive ? undefined : handleStageWheel}
        onPointerDown={
          is3DActive
            ? undefined
            : (e) => {
                if (e.button !== 0) return;
                const target = e.target as HTMLElement | null;
                if (target?.closest("[data-graph-interactive='true']")) return;
                panDragRef.current = {
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  origPanX: pan.x,
                  origPanY: pan.y,
                  moved: false,
                };
              }
        }
        onClick={
          is3DActive
            ? undefined
            : (e) => {
                if (Date.now() - lastDragEndAtRef.current < 160) return;
                const target = e.target as HTMLElement | null;
                if (target?.closest("[data-graph-interactive='true']")) return;
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
                setTraceTargetId("");
              }
        }
        className={cn(
          "relative flex-1 min-h-0 w-full overflow-hidden select-none",
          !is3DActive && "cursor-grab active:cursor-grabbing"
        )}
        style={{
          backgroundColor: "var(--bg-paper)",
          backgroundImage: `radial-gradient(circle at 46% 48%, color-mix(in srgb, var(--action-primary) 7%, transparent) 0%, transparent 56%), radial-gradient(color-mix(in srgb, var(--border-control) 55%, transparent) 1px, transparent 1px)`,
          backgroundSize: "100% 100%, 24px 24px",
        }}
      >
        {visibleNodes.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center text-[var(--text-muted)] space-y-2">
            <GitFork className="w-8 h-8 opacity-50" />
            <p className="text-sm font-medium text-[var(--text-primary)]">暂无可展示的人物或设定节点</p>
            <p className="text-xs">可在左侧「设定」中添加角色、词条与关系边，或切换为「全部」视图。</p>
          </div>
        ) : is3DActive ? (
          <Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center text-xs text-[var(--text-muted)]">
                正在初始化 3D 立体关系星图...
              </div>
            }
          >
            <LazyWorldviewGraph3DStage
              ref={graph3DRef}
              nodes={stageNodes}
              edges={visibleEdges}
              activeHubId={activeHubId}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              traceTargetId={traceTargetId}
              highlightedNodes={highlightedNodes}
              highlightedEdges={highlightedEdges}
              reducedMotion={reducedMotion}
              autoRotate={autoRotate3D}
              inspectorOpen={inspectorOpen}
              failedPortraits={failedPortraits}
              onSelectNode={(nodeId, shift) => selectNode(nodeId, shift)}
              onDoubleClickNode={(node) => {
                if (node.character) {
                  onSelectCenter({ kind: "character", id: node.id });
                } else if (node.loreItem) {
                  onSelectCenter({ kind: "lore", id: node.id });
                }
              }}
              onSelectEdge={(edgeId) => {
                setSelectedEdgeId(edgeId);
                setSelectedNodeId(null);
                setTraceTargetId("");
              }}
              onClearSelection={() => {
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
                setTraceTargetId("");
              }}
              onPortraitError={(nodeId) =>
                setFailedPortraits((prev) => ({ ...prev, [nodeId]: true }))
              }
              onWebGLUnavailable={() => setWebglUnavailable(true)}
            />
          </Suspense>
        ) : (
          <div
            className="absolute left-0 top-0 will-change-transform"
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transformOrigin: "0 0",
            }}
          >
            {/* Vector SVG Layer: Orbital Guides + Bezier Links + Flow Animation */}
            <svg
              width={4800}
              height={4800}
              viewBox="-2400 -2400 4800 4800"
              style={{ position: "absolute", left: -2400, top: -2400, overflow: "visible", pointerEvents: "none" }}
            >
              <defs>
                {(
                  [
                    { id: "graph-arrow-interpersonal", fill: "var(--status-warning)" },
                    { id: "graph-arrow-affiliation", fill: "var(--status-success)" },
                    { id: "graph-arrow-lore", fill: "var(--status-info)" },
                    { id: "graph-arrow-conflict", fill: "var(--status-danger)" },
                    { id: "graph-arrow-scene", fill: "var(--text-secondary)" },
                    { id: "graph-arrow-active", fill: "var(--action-primary)" },
                  ] as const
                ).map((m) => (
                  <marker
                    key={m.id}
                    id={m.id}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill={m.fill} />
                  </marker>
                ))}
              </defs>

              {/* Concentric Orbital Rings in Core Constellation Mode */}
              {layout === "core" &&
                orbitalRings.map((radius, idx) => (
                  <circle
                    key={`ring-${radius}`}
                    cx={0}
                    cy={0}
                    r={radius}
                    fill="none"
                    stroke="var(--border-control)"
                    strokeOpacity={idx === 0 ? 0.48 : 0.32}
                    strokeWidth={1.2}
                    strokeDasharray={idx === 0 ? "5 7" : "3 8"}
                  />
                ))}

              {/* Soft Aura Ring Behind Active Core Hub */}
              {layout === "core" && activeHubId && positions[activeHubId] && (
                <circle
                  cx={positions[activeHubId].x}
                  cy={positions[activeHubId].y}
                  r={66}
                  fill="color-mix(in srgb, var(--action-primary) 7%, transparent)"
                  stroke="color-mix(in srgb, var(--action-primary) 22%, transparent)"
                  strokeWidth={1}
                />
              )}

              {/* Curved Bezier Relation Links */}
              {positionedEdges.map((edge) => {
                const isSelected = selectedEdgeId === edge.id;
                const isHighlighted = highlightedEdges ? highlightedEdges.has(edge.id) : false;
                const isDimmed = Boolean(highlightedEdges && !isHighlighted);
                const isStrong = edge.weight >= 85 && !edge.isDerivedScene;
                const pathD = `M ${edge.x1} ${edge.y1} Q ${edge.cx} ${edge.cy} ${edge.x2} ${edge.y2}`;
                const semanticColor = edgeSemanticAccent(edge.semantic);
                const strokeColor =
                  isSelected || isHighlighted
                    ? "var(--action-primary)"
                    : `color-mix(in srgb, ${semanticColor} ${isStrong ? "82%" : "64%"}, var(--border-control))`;
                const strokeWidth =
                  isSelected || isHighlighted
                    ? 2.8
                    : edge.isDerivedScene
                      ? 1.5
                      : Math.max(1.6, Math.min(3.1, 1.35 + edge.weight / 58));
                const dashPattern = edge.isDerivedScene
                  ? "3 5"
                  : edge.semantic === "lore" && !isSelected && !isHighlighted
                    ? "6 3"
                    : undefined;

                return (
                  <g
                    key={edge.id}
                    style={{
                      opacity: isDimmed ? 0.16 : isHighlighted || isSelected ? 1 : isStrong ? 0.92 : 0.78,
                      transition: "opacity 180ms ease",
                    }}
                  >
                    {/* Wide invisible hit target for easy edge selection */}
                    <path
                      d={pathD}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={16}
                      style={{ pointerEvents: "stroke", cursor: "pointer" }}
                      data-graph-interactive="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedEdgeId(edge.id);
                        setSelectedNodeId(null);
                        setTraceTargetId("");
                      }}
                    />

                    {/* Main Bezier Path */}
                    <path
                      d={pathD}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={strokeWidth}
                      strokeDasharray={dashPattern}
                      strokeLinecap="round"
                      markerEnd={
                        isSelected || isHighlighted
                          ? "url(#graph-arrow-active)"
                          : `url(#graph-arrow-${edge.semantic})`
                      }
                    />

                    {/* Animated Flowing Light Pulse on Core / Traced Links */}
                    {!reducedMotion &&
                      (isHighlighted || isSelected || (!highlightedEdges && isStrong)) && (
                        <path
                          d={pathD}
                          fill="none"
                          stroke="var(--bg-paper)"
                          strokeOpacity={0.72}
                          strokeWidth={Math.max(1.4, strokeWidth - 0.8)}
                          strokeLinecap="round"
                          strokeDasharray="6 14"
                        >
                          <animate
                            attributeName="stroke-dashoffset"
                            from="40"
                            to="0"
                            dur="1.5s"
                            repeatCount="indefinite"
                          />
                        </path>
                      )}
                  </g>
                );
              })}
            </svg>

            {/* Glassmorphic Edge Predicate Pills */}
            {positionedEdges.map((edge) => {
              const isSelected = selectedEdgeId === edge.id;
              const isHighlighted = highlightedEdges ? highlightedEdges.has(edge.id) : false;
              const isDimmed = Boolean(highlightedEdges && !isHighlighted);
              const semanticColor = edgeSemanticAccent(edge.semantic);
              return (
                <button
                  key={`pill-${edge.id}`}
                  type="button"
                  data-graph-interactive="true"
                  title={`${edge.predicate}（${edgeSemanticLabel(edge.semantic)} · 强度 ${edge.weight}/100）`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedEdgeId(edge.id);
                    setSelectedNodeId(null);
                    setTraceTargetId("");
                  }}
                  style={{
                    left: edge.mx,
                    top: edge.my,
                    transform: "translate(-50%, -50%)",
                    opacity: isDimmed ? 0.18 : 1,
                    borderColor:
                      isSelected || isHighlighted
                        ? "var(--action-primary)"
                        : `color-mix(in srgb, ${semanticColor} 32%, var(--border-subtle))`,
                  }}
                  className={cn(
                    "absolute z-10 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium backdrop-blur-md transition-all cursor-pointer shadow-xs",
                    isSelected || isHighlighted
                      ? "bg-[var(--bg-paper)] text-[var(--action-primary)] font-semibold shadow-sm"
                      : "bg-[var(--bg-paper)]/92 text-[var(--text-primary)] hover:shadow-sm"
                  )}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor:
                        isSelected || isHighlighted ? "var(--action-primary)" : semanticColor,
                    }}
                  />
                  <span className="max-w-[116px] truncate">{edge.predicate}</span>
                  {(isSelected || isHighlighted) && (
                    <span className="font-mono text-[9.5px] opacity-75 tabular-nums">{edge.weight}</span>
                  )}
                </button>
              );
            })}

            {/* Portrait-First Node Medallions */}
            {stageNodes.map((node) => {
              const pt = positions[node.id];
              if (!pt) return null;
              const isCoreHub = node.id === activeHubId && layout === "core" && visibleEdges.length > 0;
              const r = nodeRadius(node, isCoreHub);
              const sizePx = r * 2;
              const isSelected = selectedNodeId === node.id;
              const isTraceEnd = traceTargetId === node.id;
              const isHighlighted = highlightedNodes ? highlightedNodes.has(node.id) : false;
              const isDimmed = Boolean(highlightedNodes && !isHighlighted);
              const accent = roleAccentVar(node);
              const portraitOk = Boolean(node.portraitFileId && !failedPortraits[node.id]);

              return (
                <div
                  key={node.id}
                  data-graph-interactive="true"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    nodeDragRef.current = {
                      id: node.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: pt.x,
                      origY: pt.y,
                      moved: false,
                    };
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (Date.now() - lastDragEndAtRef.current < 160) return;
                    selectNode(node.id, e.shiftKey);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (node.character) {
                      onSelectCenter({ kind: "character", id: node.id });
                    } else if (node.loreItem) {
                      onSelectCenter({ kind: "lore", id: node.id });
                    }
                  }}
                  style={{
                    left: pt.x,
                    top: pt.y,
                    transform: "translate(-50%, -50%)",
                    opacity: isDimmed ? 0.24 : 1,
                    transition:
                      reducedMotion || nodeDragRef.current?.id === node.id
                        ? "opacity 180ms ease"
                        : "left 420ms cubic-bezier(0.22, 1, 0.36, 1), top 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease",
                  }}
                  className={cn(
                    "group absolute flex flex-col items-center cursor-pointer",
                    isSelected || isCoreHub ? "z-20" : "z-10"
                  )}
                >
                  {/* Medallion Avatar / Seal */}
                  <div
                    style={{
                      width: sizePx,
                      height: sizePx,
                      borderColor: isSelected || isTraceEnd ? "var(--action-primary)" : accent,
                      boxShadow:
                        isSelected || isTraceEnd
                          ? `0 0 0 4px color-mix(in srgb, var(--action-primary) 22%, transparent), 0 10px 24px -6px color-mix(in srgb, var(--text-primary) 22%, transparent)`
                          : isCoreHub
                            ? `0 0 0 4px color-mix(in srgb, ${accent} 14%, transparent), 0 8px 20px -6px color-mix(in srgb, var(--text-primary) 16%, transparent)`
                            : `0 6px 14px -6px color-mix(in srgb, var(--text-primary) 14%, transparent)`,
                      background: portraitOk
                        ? "var(--bg-paper)"
                        : `radial-gradient(circle at 32% 28%, color-mix(in srgb, ${accent} 22%, var(--bg-paper)) 0%, color-mix(in srgb, ${accent} 9%, var(--bg-surface)) 100%)`,
                    }}
                    className={cn(
                      "relative flex items-center justify-center overflow-hidden border-2 transition-transform duration-150 group-hover:scale-105",
                      node.entityKind === "character" ? "rounded-full" : "rounded-2xl"
                    )}
                  >
                    {portraitOk ? (
                      <img
                        src={`/v1/platform/files/${encodeURIComponent(node.portraitFileId!)}/download`}
                        alt={node.label}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        className="w-full h-full object-cover"
                        onError={() => setFailedPortraits((prev) => ({ ...prev, [node.id]: true }))}
                      />
                    ) : node.entityKind === "character" ? (
                      <>
                        <span
                          aria-hidden="true"
                          style={{ borderColor: `color-mix(in srgb, ${accent} 28%, transparent)` }}
                          className="pointer-events-none absolute inset-1 rounded-full border border-dashed"
                        />
                        <span
                          style={{ color: accent }}
                          className="font-serif text-lg font-bold tracking-tight select-none"
                        >
                          {node.label.trim().slice(0, 1) || "角"}
                        </span>
                      </>
                    ) : (
                      <span style={{ color: accent }}>{renderLoreIcon(node.loreCategory, "w-6 h-6")}</span>
                    )}

                    {/* Subtle Bind-Portrait Hint Pill on Hover When Missing Image */}
                    {!portraitOk && (node.character || node.loreItem) && (
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-0.5 bg-[var(--bg-paper)]/85 py-0.5 text-[9px] font-medium text-[var(--text-secondary)] opacity-0 group-hover:opacity-100 transition-opacity">
                        <Camera className="w-2.5 h-2.5" />
                        <span>挂图</span>
                      </span>
                    )}
                  </div>

                  {/* Degree Hub Counter Pill */}
                  {node.degree >= 2 && (
                    <span
                      style={{
                        borderColor: "var(--bg-paper)",
                        backgroundColor: isCoreHub || isSelected ? "var(--action-primary)" : "var(--bg-surface)",
                        color: isCoreHub || isSelected ? "var(--bg-paper)" : "var(--text-primary)",
                      }}
                      className="absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full border px-1 font-mono text-[10px] font-bold shadow-xs tabular-nums"
                    >
                      {node.degree}
                    </span>
                  )}

                  {/* Caption Glass Plate */}
                  <div
                    className={cn(
                      "mt-1.5 flex w-max max-w-[176px] items-center gap-1 rounded-lg border px-2.5 py-0.5 backdrop-blur-md shadow-xs",
                      isSelected || isTraceEnd
                        ? "border-[var(--action-primary)] bg-[var(--bg-paper)] text-[var(--action-primary)]"
                        : "border-[var(--border-subtle)]/90 bg-[var(--bg-paper)]/92 text-[var(--text-primary)]"
                    )}
                  >
                    <span className="truncate whitespace-nowrap text-[12px] font-semibold leading-tight">
                      {node.label}
                    </span>
                    <span className="shrink-0 whitespace-nowrap text-[9.5px] font-medium text-[var(--text-muted)]">
                      {node.entityKind === "character"
                        ? roleLabel(node.roleType)
                        : loreCategoryLabel(node.loreCategory)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Top-Left Core Focus Hubs & Compact Legend */}
        {visibleNodes.length > 0 && (
          <div
            data-graph-interactive="true"
            className="absolute left-4 top-3 z-30 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/88 px-3 py-1.5 text-[11px] text-[var(--text-secondary)] shadow-xs backdrop-blur-md max-w-[calc(100%-2rem)] md:max-w-[calc(100%-23rem)]"
          >
            {topHubs.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-muted)] mr-0.5">
                  <Compass className="w-3 h-3 text-[var(--action-primary)]" />
                  <span>核心枢纽:</span>
                </span>
                {topHubs.map((hub) => {
                  const isCurrentCore = activeHubId === hub.id;
                  return (
                    <button
                      key={hub.id}
                      type="button"
                      onClick={() => {
                        selectNode(hub.id);
                        if (!is3DActive) focusNodeOnCanvas(hub.id);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer",
                        isCurrentCore
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/14 text-[var(--action-primary)] font-semibold shadow-xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-paper)]/75 text-[var(--text-primary)] hover:border-[var(--action-primary)]/50"
                      )}
                    >
                      <span>{hub.label}</span>
                      <span className="font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
                        {hub.degree}
                      </span>
                    </button>
                  );
                })}
                {focusedCoreId && nodeById.get(focusedCoreId) && !topHubs.some((h) => h.id === focusedCoreId) && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[var(--action-primary)] bg-[var(--action-primary)]/14 px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--action-primary)]">
                    <span>{nodeById.get(focusedCoreId)!.label}</span>
                  </span>
                )}
                {focusedCoreId && focusedCoreId !== coreHubId && (
                  <button
                    type="button"
                    onClick={() => {
                      setFocusedCoreId(null);
                      setCustomPositions({});
                      userMovedCameraRef.current = false;
                    }}
                    className="rounded px-1 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                    title="恢复默认核心枢纽"
                  >
                    重置核心
                  </button>
                )}
                <span className="mx-1 h-3 w-px bg-[var(--border-subtle)] hidden sm:inline-block" />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[var(--action-primary)]" />
                主角
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[var(--status-warning)]" />
                羁绊/配角
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-xs bg-[var(--status-success)]" />
                归属/词条
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[var(--status-info)]" />
                器法秘闻
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[var(--status-danger)]" />
                冲突
              </span>
              <span className="hidden lg:inline text-[var(--text-muted)]">
                {is3DActive
                  ? "· 拖拽旋转 · 滚轮缩放 · 单击居中聚焦 · Shift+点击查链路 · 双击开卡"
                  : "· 单击居中聚焦 · Shift+点击查链路 · 双击开卡"}
              </span>
            </div>
          </div>
        )}

        {/* Right Floating Glass Inspector Panel (Portrait Binding + Core Chain Tracer) */}
        {(inspectedNode || inspectedEdge) && (
          <aside
            data-graph-interactive="true"
            className="absolute right-4 top-3 bottom-3 z-30 w-[calc(100%-2rem)] sm:w-80 flex flex-col rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/92 shadow-xl backdrop-blur-xl overflow-hidden"
          >
            {inspectedNode && (
              <>
                <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-4 py-3">
                  <div className="flex items-center gap-2 min-w-0">
                    {renderNodeAvatarMini(inspectedNode, "w-7 h-7")}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="truncate text-sm font-bold text-[var(--text-primary)]">
                          {inspectedNode.label}
                        </h3>
                        <Badge
                          size="sm"
                          variant={
                            inspectedNode.roleType === "protagonist"
                              ? "success"
                              : inspectedNode.entityKind === "lore"
                                ? "info"
                                : "secondary"
                          }
                        >
                          {inspectedNode.entityKind === "character"
                            ? roleLabel(inspectedNode.roleType)
                            : loreCategoryLabel(inspectedNode.loreCategory)}
                        </Badge>
                      </div>
                      <p className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                        {inspectedNode.degree} 条直接关联
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(inspectedNode.character || inspectedNode.loreItem) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() =>
                          onSelectCenter(
                            inspectedNode.character
                              ? { kind: "character", id: inspectedNode.id }
                              : { kind: "lore", id: inspectedNode.id }
                          )
                        }
                        className="h-7 px-2.5 text-[11px]"
                      >
                        打开详情卡
                      </Button>
                    )}
                    <button
                      type="button"
                      aria-label="关闭检视面板"
                      onClick={() => {
                        setSelectedNodeId(null);
                        setTraceTargetId("");
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-4 select-text">
                  {/* Direct Portrait / Concept Art Binder */}
                  {inspectedNode.character && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                        <span>人物立绘形象</span>
                        <span>{inspectedNode.portraitFileId ? "已挂载" : "未挂载"}</span>
                      </div>
                      <VisualAssetFrame
                        compact
                        roundedFull
                        novelId={novelId}
                        fileId={inspectedNode.character.portrait_file_id}
                        title={inspectedNode.character.name}
                        generateLabel="AI 生成形象图"
                        emptyLabel="未挂图"
                        mediaAssets={mediaAssets}
                        onMediaGenerated={onMediaGenerated}
                        buildDefaultPrompt={() =>
                          [
                            `小说角色立绘：${inspectedNode.character!.name}`,
                            roleLabel(inspectedNode.character!.role_type),
                            inspectedNode.character!.description || inspectedNode.character!.summary || "",
                          ]
                            .filter(Boolean)
                            .join("，")
                        }
                        onBoundFileId={async (nextFileId) => {
                          const c = inspectedNode.character!;
                          const updated = await api.worldview.updateCharacter(c.id, {
                            expected_revision: c.revision,
                            name: c.name,
                            description: c.description || c.summary || "",
                            aliases: c.aliases || [],
                            role_type: normalizeRoleForBackend(c.role_type),
                            status: c.status === "archived" ? "archived" : "active",
                            portrait_file_id: nextFileId,
                            profile: c.profile || {},
                          });
                          onCharacterUpdated?.(updated);
                        }}
                      />
                    </div>
                  )}

                  {inspectedNode.loreItem && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                        <span>设定概念配图</span>
                        <span>{inspectedNode.portraitFileId ? "已挂载" : "未挂载"}</span>
                      </div>
                      <VisualAssetFrame
                        compact
                        novelId={novelId}
                        fileId={inspectedNode.loreItem.portrait_file_id}
                        title={inspectedNode.loreItem.title}
                        generateLabel="AI 生成设定图"
                        emptyLabel="未配图"
                        mediaAssets={mediaAssets}
                        onMediaGenerated={onMediaGenerated}
                        buildDefaultPrompt={() =>
                          [
                            `世界观概念图：${inspectedNode.loreItem!.title}`,
                            loreCategoryLabel(inspectedNode.loreItem!.category),
                            inspectedNode.loreItem!.description || inspectedNode.loreItem!.content || "",
                          ]
                            .filter(Boolean)
                            .join("，")
                        }
                        onBoundFileId={async (nextFileId) => {
                          const l = inspectedNode.loreItem!;
                          const updated = await api.worldview.updateLore(l.id, {
                            expected_revision: l.revision,
                            title: l.title,
                            description: l.description || l.content || "",
                            category: normalizeLoreCategory(l.category),
                            status: l.status === "archived" ? "archived" : "active",
                            portrait_file_id: nextFileId,
                            profile: l.profile || {},
                          });
                          onLoreUpdated?.(updated);
                        }}
                      />
                    </div>
                  )}

                  {/* Summary Preview */}
                  {(inspectedNode.character || inspectedNode.loreItem) && (
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-4">
                      {inspectedNode.character
                        ? inspectedNode.character.description || inspectedNode.character.summary || "暂无人物简介"
                        : inspectedNode.loreItem!.description || inspectedNode.loreItem!.content || "暂无词条描述"}
                    </p>
                  )}

                  {/* Core Chain / Shortest-Path Tracer */}
                  {inspectedNode.degree > 0 && traceCandidateNodes.length > 0 && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                          <Route className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                          <span>关系链路追踪</span>
                        </span>
                        {traceTargetId && (
                          <button
                            type="button"
                            onClick={() => setTraceTargetId("")}
                            className="text-[10.5px] text-[var(--action-primary)] hover:underline cursor-pointer"
                          >
                            清除追踪
                          </button>
                        )}
                      </div>
                      <select
                        aria-label="追踪目标节点"
                        value={traceTargetId}
                        onChange={(e) => setTraceTargetId(e.target.value)}
                        className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
                      >
                        <option value="">选择另一节点追踪最短关系链...</option>
                        {traceCandidateNodes.map((cand) => (
                          <option key={cand.id} value={cand.id}>
                            {cand.label} ({cand.entityKind === "character" ? roleLabel(cand.roleType) : loreCategoryLabel(cand.loreCategory)})
                          </option>
                        ))}
                      </select>

                      {traceTargetId &&
                        (traceResult ? (
                          <div className="space-y-1.5 pt-1">
                            {traceResult.steps.map((step, i) => (
                              <div
                                key={`${step.edgeId}-${i}`}
                                className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--action-primary)]/25 bg-[var(--action-primary)]/6 px-2 py-1 text-[11px]"
                              >
                                <span className="font-semibold text-[var(--text-primary)]">{step.fromLabel}</span>
                                <ArrowRight className="w-3 h-3 text-[var(--action-primary)] shrink-0" />
                                <Badge size="sm" variant="info">
                                  {step.predicate}
                                </Badge>
                                <ArrowRight className="w-3 h-3 text-[var(--action-primary)] shrink-0" />
                                <span className="font-semibold text-[var(--text-primary)]">{step.toLabel}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[11px] text-[var(--text-muted)]">
                            当前「{inspectedNode.label}」与所选目标之间暂无连通关系路径。
                          </p>
                        ))}
                    </div>
                  )}

                  {/* Direct Relations */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                        <Link2 className="w-3.5 h-3.5" />
                        <span>直接关联链路 ({inspectedNodeRelations.length})</span>
                      </div>
                      {allNodes.length >= 2 && (
                        <button
                          type="button"
                          onClick={() => openCreateRelationModal(inspectedNode.id)}
                          className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>建立关联</span>
                        </button>
                      )}
                    </div>
                    {inspectedNodeRelations.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-[11px] text-[var(--text-muted)] space-y-2">
                        <p>尚未建立任何关系连线，点击上方「建立关联」直接接入星图网络。</p>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {inspectedNodeRelations.map((rel) => {
                          const isOut = rel.source === inspectedNode.id;
                          const otherId = isOut ? rel.target : rel.source;
                          const otherNode = nodeById.get(otherId);
                          return (
                            <div
                              key={rel.id}
                              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-2.5 space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <button
                                  type="button"
                                  onClick={() => {
                                    selectNode(otherId);
                                    focusNodeOnCanvas(otherId);
                                  }}
                                  className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)] hover:text-[var(--action-primary)] truncate cursor-pointer"
                                >
                                  {otherNode && renderNodeAvatarMini(otherNode, "w-5 h-5")}
                                  <span className="truncate">{otherNode?.label || otherId.slice(0, 6)}</span>
                                </button>
                                <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
                                  强度 {rel.weight}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                                <span>{isOut ? "主动 ·" : "被动 ·"}</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedEdgeId(rel.id);
                                    setSelectedNodeId(null);
                                  }}
                                  className="hover:underline cursor-pointer truncate font-medium"
                                  style={{ color: edgeSemanticAccent(rel.semantic) }}
                                >
                                  {rel.predicate}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Two-Hop Indirect Chains */}
                  {twoHopChains.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                        <Share2 className="w-3.5 h-3.5" />
                        <span>二度间接链路 ({twoHopChains.length})</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {twoHopChains.map((hop) => (
                          <button
                            key={`hop2-${hop.targetNode.id}`}
                            type="button"
                            title={`${inspectedNode.label}（${hop.firstPredicate}）→ ${hop.bridgeNode.label}（${hop.secondPredicate}）→ ${hop.targetNode.label}`}
                            onClick={() => setTraceTargetId(hop.targetNode.id)}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] transition-colors cursor-pointer",
                              traceTargetId === hop.targetNode.id
                                ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                                : "border-[var(--border-subtle)] bg-[var(--bg-paper)]/70 text-[var(--text-primary)] hover:border-[var(--action-primary)]/60"
                            )}
                          >
                            {renderNodeAvatarMini(hop.targetNode, "w-4 h-4")}
                            <span className="truncate max-w-[90px]">{hop.targetNode.label}</span>
                            <span className="text-[9.5px] text-[var(--text-muted)]">
                              经 {hop.bridgeNode.label}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {inspectedEdge && !inspectedNode && (
              <>
                <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-4 py-3">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <GitFork className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
                    <h3 className="truncate text-sm font-bold text-[var(--text-primary)]">
                      关系链路详情
                    </h3>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {inspectedEdge.relation && (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => onSelectCenter({ kind: "relation", id: inspectedEdge.id })}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        编辑关系
                      </Button>
                    )}
                    <button
                      type="button"
                      aria-label="关闭检视面板"
                      onClick={() => setSelectedEdgeId(null)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4 select-text">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/70 p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      {(() => {
                        const s = nodeById.get(inspectedEdge.source);
                        const t = nodeById.get(inspectedEdge.target);
                        return (
                          <>
                            <button
                              type="button"
                              onClick={() => s && selectNode(s.id)}
                              className="flex items-center gap-1.5 min-w-0 font-semibold text-xs text-[var(--text-primary)] hover:text-[var(--action-primary)] cursor-pointer"
                            >
                              {s && renderNodeAvatarMini(s, "w-7 h-7")}
                              <span className="truncate">{s?.label || inspectedEdge.source.slice(0, 6)}</span>
                            </button>
                            <ArrowRight className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                            <button
                              type="button"
                              onClick={() => t && selectNode(t.id)}
                              className="flex items-center gap-1.5 min-w-0 font-semibold text-xs text-[var(--text-primary)] hover:text-[var(--action-primary)] cursor-pointer"
                            >
                              {t && renderNodeAvatarMini(t, "w-7 h-7")}
                              <span className="truncate">{t?.label || inspectedEdge.target.slice(0, 6)}</span>
                            </button>
                          </>
                        );
                      })()}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <Badge size="sm" variant="info">
                        {inspectedEdge.predicate}
                      </Badge>
                      <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                        羁绊强度 {inspectedEdge.weight} / 100
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--action-primary)]"
                        style={{ width: `${Math.max(4, Math.min(100, inspectedEdge.weight))}%` }}
                      />
                    </div>
                  </div>

                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">
                    {inspectedEdge.description || "暂无关系脉络补充说明，点击右上角「编辑关系」补充背景故事。"}
                  </p>
                </div>
              </>
            )}
          </aside>
        )}

        {/* Bottom Collapsible Dock for Unlinked Entities in Core Constellation Mode */}
        {unlinkedDockVisible && (
          <div
            data-graph-interactive="true"
            className={cn(
              "absolute left-4 bottom-3 z-20 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/88 px-3 py-2 backdrop-blur-md shadow-xs transition-all max-w-[calc(100%-2rem)]",
              inspectorOpen && "md:max-w-[calc(100%-22.5rem)]"
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setDockExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {dockExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                )}
                <span>待建立关联实体 ({unlinkedNodes.length})</span>
                <span className="font-normal text-[var(--text-muted)] hidden sm:inline">
                  点击可在右侧直接挂载立绘或查看设定
                </span>
              </button>
            </div>

            {dockExpanded && (
              <div className="mt-2 flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
                {unlinkedNodes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => selectNode(n.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors cursor-pointer",
                      selectedNodeId === n.id
                        ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)] font-semibold"
                        : "border-[var(--border-subtle)] bg-[var(--bg-paper)]/80 text-[var(--text-primary)] hover:border-[var(--action-primary)]/50"
                    )}
                  >
                    {renderNodeAvatarMini(n, "w-4 h-4")}
                    <span className="max-w-[130px] truncate">{n.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* In-Graph Create Relation Modal */}
      <Modal
        open={createRelOpen}
        onClose={() => {
          if (!creatingRel) setCreateRelOpen(false);
        }}
        title="在星图网络中新增关系链路"
        maxWidth="md"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={creatingRel} onClick={() => setCreateRelOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingRel}
              disabled={
                !createSubjectId ||
                !createObjectId ||
                createSubjectId === createObjectId ||
                !createPredicate.trim()
              }
              onClick={() => void handleCreateRelationSubmit()}
            >
              创建关系链路
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">主体实体</label>
              <select
                value={createSubjectId}
                onChange={(e) => setCreateSubjectId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
              >
                {allNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    [{n.entityKind === "character" ? "角色" : "设定"}] {n.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">客体实体</label>
              <select
                value={createObjectId}
                onChange={(e) => setCreateObjectId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
              >
                {allNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    [{n.entityKind === "character" ? "角色" : "设定"}] {n.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">关系谓词 *</label>
              <Input
                value={createPredicate}
                onChange={(e) => setCreatePredicate(e.target.value)}
                placeholder="如：重构解析、研造使用、掌管坐镇、宿敌"
              />
              <div className="flex flex-wrap gap-1">
                {GRAPH_PREDICATE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCreatePredicate(preset)}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer",
                      createPredicate === preset
                        ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--action-primary)]/50"
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">羁绊强度 (0-100)</label>
              <Input
                type="number"
                min={0}
                max={100}
                value={createWeight}
                onChange={(e) => setCreateWeight(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">关系背景与脉络说明</label>
            <Textarea
              rows={3}
              value={createDesc}
              onChange={(e) => setCreateDesc(e.target.value)}
              placeholder="简述双方因果联系、冲突张力或设定关联..."
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
