import {
  type EdgeSemanticKind,
  type GraphEdgeItem,
  type GraphNodeItem,
  type PathTraceResult,
  type Point,
} from "./worldviewGraphTypes";

export const GRAPH_PREDICATE_PRESETS = [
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

export function classifyEdgeSemantic(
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

export function findShortestPath(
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

export function computeConstellationPositions(
  nodes: GraphNodeItem[],
  edges: GraphEdgeItem[],
  coreHubId: string
): { positions: Record<string, Point>; rings: number[] } {
  const positions: Record<string, Point> = {};
  if (nodes.length === 0) return { positions, rings: [] };

  const hasEdges = edges.length > 0;
  if (!hasEdges) {
    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(nodes.length))));
    const gapX = 185;
    const gapY = 160;
    const rows = Math.ceil(nodes.length / cols);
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

export function computeForcePositions(nodes: GraphNodeItem[], edges: GraphEdgeItem[]): Record<string, Point> {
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

export function computeCirclePositions(nodes: GraphNodeItem[]): Record<string, Point> {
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
