import React, { useEffect, useMemo, useRef, useState } from "react";
import cytoscape from "cytoscape";
import {
  ArrowLeft,
  ArrowRight,
  GitFork,
  Maximize,
  RefreshCw,
  Share2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge, Button, cn, useTheme } from "@inklore/ui";
import { getApiSDK } from "@inklore/transport";
import type { Character, LoreEntry, WorldRelation, WorldviewGraph } from "@inklore/contracts";
import type { CenterWorkspaceSelection } from "./workspaceSelection";

export interface WorldviewGraphPanelProps {
  novelId: string;
  novelTitle?: string;
  characters: Character[];
  lore: LoreEntry[];
  relations: WorldRelation[];
  activeChapterTitle?: string;
  onBackToEditor: () => void;
  onSelectCenter: (selection: CenterWorkspaceSelection) => void;
}

type GraphFilter = "all" | "characters" | "connected";
type GraphLayout = "cose" | "circle" | "concentric";

function readLiveGraphPalette() {
  if (typeof window === "undefined") {
    return {
      actionPrimary: "#2e5a44",
      statusWarning: "#c47f17",
      statusDanger: "#c93838",
      statusSuccess: "#257a4c",
      textPrimary: "#1d221f",
      textSecondary: "#4e5650",
      bgSurface: "#faf8f4",
      bgPaper: "#fffdf9",
      borderControl: "#d8d3c8",
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    actionPrimary: v("--action-primary", "#2e5a44"),
    statusWarning: v("--status-warning", "#c47f17"),
    statusDanger: v("--status-danger", "#c93838"),
    statusSuccess: v("--status-success", "#257a4c"),
    textPrimary: v("--text-primary", "#1d221f"),
    textSecondary: v("--text-secondary", "#4e5650"),
    bgSurface: v("--bg-surface", "#faf8f4"),
    bgPaper: v("--bg-paper", "#fffdf9"),
    borderControl: v("--border-control", "#d8d3c8"),
  };
}

function roleLabel(role: string | undefined): string {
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

type InspectState =
  | { kind: "character"; item: Character; degree: number }
  | { kind: "lore"; item: LoreEntry; degree: number }
  | { kind: "relation"; item: WorldRelation; subjectName: string; objectName: string }
  | { kind: "node"; id: string; label: string; nodeType: string; degree: number }
  | null;

export function WorldviewGraphPanel({
  novelId,
  novelTitle,
  characters,
  lore,
  relations,
  activeChapterTitle,
  onBackToEditor,
  onSelectCenter,
}: WorldviewGraphPanelProps) {
  const api = getApiSDK();
  const { mode: themeMode } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);

  const [filter, setFilter] = useState<GraphFilter>("all");
  const [layout, setLayout] = useState<GraphLayout>("cose");
  const [graphData, setGraphData] = useState<WorldviewGraph | null>(null);
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [inspected, setInspected] = useState<InspectState>(null);

  const loadGraph = async () => {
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
  };

  useEffect(() => {
    void loadGraph();
  }, [novelId, characters.length, lore.length, relations.length]);

  const charById = useMemo(() => {
    const map = new Map<string, Character>();
    for (const c of characters) map.set(c.id, c);
    return map;
  }, [characters]);

  const loreById = useMemo(() => {
    const map = new Map<string, LoreEntry>();
    for (const l of lore) map.set(l.id, l);
    return map;
  }, [lore]);

  const relById = useMemo(() => {
    const map = new Map<string, WorldRelation>();
    for (const r of relations) map.set(r.id, r);
    return map;
  }, [relations]);

  // Build Cytoscape elements cleanly from live entities + relations (merging backend graph nodes if present)
  const elements = useMemo(() => {
    const palette = readLiveGraphPalette();
    const nodesMap = new Map<string, cytoscape.NodeDefinition>();
    const edgesList: cytoscape.EdgeDefinition[] = [];
    const connectedIds = new Set<string>();

    for (const r of relations) {
      connectedIds.add(r.subject_id);
      connectedIds.add(r.object_id);
    }
    if (graphData?.edges) {
      for (const raw of graphData.edges) {
        const e = raw as unknown as { source?: string; target?: string; subject_id?: string; object_id?: string };
        const s = e.source || e.subject_id;
        const t = e.target || e.object_id;
        if (s) connectedIds.add(s);
        if (t) connectedIds.add(t);
      }
    }

    for (const c of characters) {
      if (filter === "connected" && !connectedIds.has(c.id)) continue;
      const color =
        c.role_type === "protagonist"
          ? palette.actionPrimary
          : c.role_type === "antagonist"
            ? palette.statusDanger
            : palette.statusWarning;
      nodesMap.set(c.id, {
        data: {
          id: c.id,
          label: c.name,
          entityKind: "character",
          color,
          shape: "ellipse",
          ...(c.portrait_file_id
            ? { portrait: `/v1/platform/files/${encodeURIComponent(c.portrait_file_id)}/download` }
            : {}),
        },
      });
    }

    if (filter !== "characters") {
      for (const l of lore) {
        if (filter === "connected" && !connectedIds.has(l.id)) continue;
        nodesMap.set(l.id, {
          data: {
            id: l.id,
            label: l.title,
            entityKind: "lore",
            color: palette.statusSuccess,
            shape: "round-rectangle",
            ...(l.portrait_file_id
              ? { portrait: `/v1/platform/files/${encodeURIComponent(l.portrait_file_id)}/download` }
              : {}),
          },
        });
      }

      if (graphData?.nodes) {
        for (const raw of graphData.nodes) {
          const n = raw as unknown as { id: string; label?: string; name?: string; type?: string; kind?: string };
          if (!n.id || nodesMap.has(n.id)) continue;
          if (filter === "connected" && !connectedIds.has(n.id)) continue;
          nodesMap.set(n.id, {
            data: {
              id: n.id,
              label: n.label || n.name || n.id.slice(0, 8),
              entityKind: n.type || n.kind || "entity",
              color: palette.statusWarning,
              shape: "round-rectangle",
            },
          });
        }
      }
    }

    const edgeKeys = new Set<string>();
    for (const r of relations) {
      if (!nodesMap.has(r.subject_id) || !nodesMap.has(r.object_id)) continue;
      const key = `${r.subject_id}|${r.predicate}|${r.object_id}`;
      edgeKeys.add(key);
      edgesList.push({
        data: {
          id: r.id,
          source: r.subject_id,
          target: r.object_id,
          label: r.predicate,
          width: Math.max(1.5, Math.min(4.5, 1.5 + (r.weight ?? 50) / 35)),
        },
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
        };
        const source = e.source || e.subject_id || "";
        const target = e.target || e.object_id || "";
        const label = e.label || e.predicate || "";
        const key = `${source}|${label}|${target}`;
        if (!source || !target || !nodesMap.has(source) || !nodesMap.has(target) || edgeKeys.has(key)) {
          continue;
        }
        edgeKeys.add(key);
        edgesList.push({
          data: {
            id: e.id || key,
            source,
            target,
            label,
            width: 2,
          },
        });
      }
    }

    return {
      nodes: Array.from(nodesMap.values()),
      edges: edgesList,
    };
  }, [characters, lore, relations, graphData, filter, themeMode]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || elements.nodes.length === 0) {
      if (cyRef.current) {
        cyRef.current.destroy();
        cyRef.current = null;
      }
      return;
    }

    const palette = readLiveGraphPalette();
    const layoutConfig: cytoscape.LayoutOptions =
      layout === "circle"
        ? { name: "circle", padding: 56, spacingFactor: 1.35, animate: false }
        : layout === "concentric"
          ? { name: "concentric", padding: 56, spacingFactor: 1.4, minNodeSpacing: 60, animate: false }
          : {
              name: "cose",
              padding: 56,
              animate: false,
              nodeRepulsion: () => 26000,
              idealEdgeLength: () => 185,
              nodeOverlap: 48,
              componentSpacing: 110,
              edgeElasticity: () => 120,
            };

    const cy = cytoscape({
      container: el,
      elements,
      minZoom: 0.25,
      maxZoom: 2.8,
      style: [
        {
          selector: "node",
          style: {
            "background-color": "data(color)",
            shape: "data(shape)" as unknown as cytoscape.Css.NodeShape,
            "border-width": 2,
            "border-color": palette.bgPaper,
            label: "data(label)",
            color: palette.textPrimary,
            "font-size": "12px",
            "font-weight": 600,
            "text-valign": "bottom",
            "text-halign": "center",
            "text-margin-y": 8,
            "text-max-width": "120px",
            "text-wrap": "ellipsis",
            "text-background-color": palette.bgPaper,
            "text-background-opacity": 0.94,
            "text-background-padding": "4px",
            "text-background-shape": "roundrectangle",
            width: 32,
            height: 32,
          },
        },
        {
          selector: "node[portrait]",
          style: {
            "background-image": "data(portrait)",
            "background-fit": "cover",
            width: 44,
            height: 44,
          },
        },
        {
          selector: "node:selected",
          style: {
            "border-width": 3,
            "border-color": palette.actionPrimary,
            width: 42,
            height: 42,
          },
        },
        {
          selector: "edge",
          style: {
            width: "data(width)",
            "line-color": palette.borderControl,
            "target-arrow-color": palette.borderControl,
            "target-arrow-shape": "triangle",
            "curve-style": "bezier",
            label: "data(label)",
            "font-size": "10.5px",
            "text-max-width": "92px",
            "text-wrap": "ellipsis",
            color: palette.textSecondary,
            "text-background-opacity": 0.94,
            "text-background-color": palette.bgPaper,
            "text-background-padding": "3px",
            "text-background-shape": "roundrectangle",
          },
        },
        {
          selector: "edge:selected",
          style: {
            "line-color": palette.actionPrimary,
            "target-arrow-color": palette.actionPrimary,
            color: palette.actionPrimary,
          },
        },
        {
          selector: ".dimmed",
          style: {
            opacity: 0.22,
          },
        },
      ],
      layout: layoutConfig,
    });

    cy.on("tap", "node", (evt) => {
      const node = evt.target;
      const nodeId = String(node.id());
      const neighborhood = node.closedNeighborhood();
      cy.elements().removeClass("dimmed");
      cy.elements().not(neighborhood).addClass("dimmed");
      const degree = node.connectedEdges().length;

      const matchedChar = charById.get(nodeId);
      if (matchedChar) {
        setInspected({ kind: "character", item: matchedChar, degree });
        return;
      }
      const matchedLore = loreById.get(nodeId);
      if (matchedLore) {
        setInspected({ kind: "lore", item: matchedLore, degree });
        return;
      }
      setInspected({
        kind: "node",
        id: nodeId,
        label: String(node.data("label") || nodeId),
        nodeType: String(node.data("entityKind") || "entity"),
        degree,
      });
    });

    cy.on("dbltap", "node", (evt) => {
      const nodeId = String(evt.target.id());
      if (charById.has(nodeId)) {
        onSelectCenter({ kind: "character", id: nodeId });
      } else if (loreById.has(nodeId)) {
        onSelectCenter({ kind: "lore", id: nodeId });
      }
    });

    cy.on("tap", "edge", (evt) => {
      const edge = evt.target;
      const relId = String(edge.id());
      cy.elements().removeClass("dimmed");
      cy.elements().not(edge.connectedNodes().union(edge)).addClass("dimmed");

      const matchedRel = relById.get(relId);
      if (matchedRel) {
        const sub = charById.get(matchedRel.subject_id)?.name || loreById.get(matchedRel.subject_id)?.title || matchedRel.subject_id.slice(0, 8);
        const obj = charById.get(matchedRel.object_id)?.name || loreById.get(matchedRel.object_id)?.title || matchedRel.object_id.slice(0, 8);
        setInspected({ kind: "relation", item: matchedRel, subjectName: sub, objectName: obj });
      }
    });

    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        cy.elements().removeClass("dimmed");
        setInspected(null);
      }
    });

    cyRef.current = cy;

    const ro = new ResizeObserver(() => {
      cy.resize();
      cy.fit(undefined, 36);
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      cy.destroy();
      cyRef.current = null;
    };
  }, [elements, layout, themeMode, charById, loreById, relById, onSelectCenter]);

  const handleZoom = (factor: number) => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.zoom({
      level: cy.zoom() * factor,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
  };

  const handleFit = () => {
    cyRef.current?.fit(undefined, 36);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden">
      {/* Top Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/45 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={<ArrowLeft className="w-3.5 h-3.5" />}
            onClick={onBackToEditor}
            className="shrink-0"
          >
            {activeChapterTitle ? `返回正文 · ${activeChapterTitle}` : "返回正文"}
          </Button>
          <span className="h-4 w-px bg-[var(--border-subtle)] shrink-0" aria-hidden="true" />
          <div className="flex items-center gap-2 min-w-0">
            <Share2 className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            <h2 className="truncate text-base font-bold text-[var(--text-primary)]">
              {novelTitle ? `${novelTitle} · 关系图谱` : "全书关系图谱"}
            </h2>
            <span className="hidden sm:inline font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              {elements.nodes.length} 节点 · {elements.edges.length} 关系
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Filter Pills */}
          <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-[11px]">
            {(
              [
                { key: "all", label: "全部" },
                { key: "characters", label: "仅角色" },
                { key: "connected", label: "已关联" },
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

          {/* Layout Pills */}
          <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-[11px]">
            {(
              [
                { key: "cose", label: "力导向" },
                { key: "circle", label: "环形" },
                { key: "concentric", label: "同心圆" },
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

          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="放大"
              aria-label="放大图谱"
              onClick={() => handleZoom(1.2)}
              className="h-7 w-7"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="缩小"
              aria-label="缩小图谱"
              onClick={() => handleZoom(0.8)}
              className="h-7 w-7"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="适应画布"
              aria-label="适应画布"
              onClick={handleFit}
              className="h-7 w-7"
            >
              <Maximize className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title="刷新图谱"
              aria-label="刷新图谱"
              onClick={() => void loadGraph()}
              className="h-7 w-7"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", loadingGraph && "animate-spin")} />
            </Button>
          </div>
        </div>
      </div>

      {/* Full-Bleed Graph Canvas */}
      <div className="relative flex-1 min-h-0 w-full bg-[var(--bg-paper)] overflow-hidden">
        {elements.nodes.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center text-[var(--text-muted)] space-y-2">
            <GitFork className="w-8 h-8 opacity-50" />
            <p className="text-sm font-medium text-[var(--text-primary)]">暂无可展示的人物或设定节点</p>
            <p className="text-xs">可在左侧「设定」中添加角色、词条与关系边。</p>
          </div>
        ) : (
          <div ref={containerRef} className="absolute inset-0 w-full h-full" />
        )}

        {/* Top-Left Legend */}
        {elements.nodes.length > 0 && (
          <div className="pointer-events-none absolute left-4 top-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-2.5 py-1 text-[11px] text-[var(--text-secondary)] backdrop-blur-md">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--action-primary)]" />
              主角
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--status-warning)]" />
              配角
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--status-danger)]" />
              反派
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-[var(--status-success)]" />
              词条
            </span>
            <span className="text-[var(--text-muted)] hidden md:inline">· 单击高亮邻域，双击打开详情</span>
          </div>
        )}

        {/* Bottom Floating Inspection Card */}
        {inspected && (
          <div className="absolute bottom-4 left-4 right-4 sm:right-auto sm:max-w-md rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 p-3.5 shadow-lg backdrop-blur-md space-y-2">
            {inspected.kind === "character" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-bold text-sm text-[var(--text-primary)] truncate">
                      {inspected.item.name}
                    </span>
                    <Badge size="sm" variant={inspected.item.role_type === "protagonist" ? "success" : "secondary"}>
                      {roleLabel(inspected.item.role_type)}
                    </Badge>
                    <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                      {inspected.degree} 条关联
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => onSelectCenter({ kind: "character", id: inspected.item.id })}
                    className="h-7 px-2.5 text-xs shrink-0"
                  >
                    打开角色卡
                  </Button>
                </div>
                <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                  {inspected.item.description || inspected.item.summary || "暂无人物简介"}
                </p>
              </>
            )}

            {inspected.kind === "lore" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-bold text-sm text-[var(--text-primary)] truncate">
                      {inspected.item.title}
                    </span>
                    <Badge size="sm" variant="secondary">词条</Badge>
                    <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                      {inspected.degree} 条关联
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => onSelectCenter({ kind: "lore", id: inspected.item.id })}
                    className="h-7 px-2.5 text-xs shrink-0"
                  >
                    打开词条
                  </Button>
                </div>
                <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                  {inspected.item.description || inspected.item.content || "暂无词条详情"}
                </p>
              </>
            )}

            {inspected.kind === "relation" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <span>{inspected.subjectName}</span>
                    <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                    <Badge size="sm" variant="info">{inspected.item.predicate}</Badge>
                    <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                    <span>{inspected.objectName}</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => onSelectCenter({ kind: "relation", id: inspected.item.id })}
                    className="h-7 px-2.5 text-xs shrink-0"
                  >
                    编辑关系
                  </Button>
                </div>
                <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                  {inspected.item.description || `羁绊权重 ${inspected.item.weight}/100`}
                </p>
              </>
            )}

            {inspected.kind === "node" && (
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm text-[var(--text-primary)] truncate">
                  {inspected.label}
                </span>
                <span className="text-xs text-[var(--text-muted)] tabular-nums">
                  {inspected.degree} 条关联
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
