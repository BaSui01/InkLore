import React, { useState, useEffect, useRef, useMemo, type CSSProperties } from "react";
import cytoscape from "cytoscape";
import { User, Globe, RefreshCw, Layers, Plus, Maximize2, Sparkles, Tag } from "lucide-react";
import {
  Button,
  Badge,
  Input,
  Textarea,
  Drawer,
  ErrorPresenter,
  SegmentedControl,
  SkeletonCard,
  useTheme,
  useToast,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { Character, LoreEntry, WorldviewGraph } from "@inklore/contracts";

export interface WorldviewRouteProps {
  novelId?: string;
}

type InspectedEntity =
  | { kind: "character"; item: Character }
  | { kind: "lore"; item: LoreEntry }
  | { kind: "graphNode"; id: string; label: string; nodeType: string };

function readLiveGraphPalette() {
  if (typeof window === "undefined") {
    return {
      actionPrimary: "#2F5748",
      actionOnPrimary: "#FFFFFF",
      statusWarning: "#8F571C",
      statusDanger: "#A63830",
      statusSuccess: "#246342",
      statusInfo: "#2F5748",
      textPrimary: "#1E2420",
      textSecondary: "#4B554E",
      textMuted: "#5F6A62",
      bgSurface: "#FFFFFF",
      bgPaper: "#FFFDF7",
      borderControl: "#7A8277",
      borderDecorative: "#DDDAD0",
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const getVar = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    actionPrimary: getVar("--action-primary", "#2F5748"),
    actionOnPrimary: getVar("--action-on-primary", "#FFFFFF"),
    statusWarning: getVar("--status-warning", "#8F571C"),
    statusDanger: getVar("--status-danger", "#A63830"),
    statusSuccess: getVar("--status-success", "#246342"),
    statusInfo: getVar("--status-info", "#2F5748"),
    textPrimary: getVar("--text-primary", "#1E2420"),
    textSecondary: getVar("--text-secondary", "#4B554E"),
    textMuted: getVar("--text-muted", "#5F6A62"),
    bgSurface: getVar("--bg-surface", "#FFFFFF"),
    bgPaper: getVar("--bg-paper", "#FFFDF7"),
    borderControl: getVar("--border-control", "#7A8277"),
    borderDecorative: getVar("--border-decorative", "#DDDAD0"),
  };
}

function roleLabel(role: Character["role_type"]): string {
  switch (role) {
    case "protagonist":
      return "主角";
    case "antagonist":
      return "反派";
    case "cameo":
      return "客串/龙套";
    case "supporting":
    default:
      return "配角";
  }
}

export function WorldviewRoute({ novelId: initialNovelId }: WorldviewRouteProps) {
  const { t } = useTranslation();
  const { mode } = useTheme();
  const toast = useToast();
  const api = getApiSDK();

  const [currentNovelId, setCurrentNovelId] = useState<string | null>(initialNovelId || null);
  const [subView, setSubView] = useState<"roles" | "settings" | "graph">("graph");
  const cyRef = useRef<HTMLDivElement>(null);
  const cyInstance = useRef<cytoscape.Core | null>(null);

  const [characters, setCharacters] = useState<Character[]>([]);
  const [lore, setLore] = useState<LoreEntry[]>([]);
  const [graphData, setGraphData] = useState<WorldviewGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // 创建角色抽屉
  const [createCharDrawerOpen, setCreateCharDrawerOpen] = useState(false);
  const [charName, setCharName] = useState("");
  const [charRoleType, setCharRoleType] = useState<"protagonist" | "antagonist" | "supporting" | "cameo">("supporting");
  const [charSummary, setCharSummary] = useState("");
  const [creatingChar, setCreatingChar] = useState(false);
  const [createCharError, setCreateCharError] = useState<unknown>(null);

  // 实体检视抽屉
  const [inspectedEntity, setInspectedEntity] = useState<InspectedEntity | null>(null);

  // 1. 初始化 novelId
  useEffect(() => {
    if (initialNovelId) {
      setCurrentNovelId(initialNovelId);
      return;
    }
    let active = true;
    api.content
      .listNovels({ limit: 1 })
      .then((res) => {
        if (!active) return;
        if (res && res.length > 0) {
          setCurrentNovelId(res[0].id);
        }
      })
      .catch((err) => {
        reportSafeDiagnostic("creator.worldview_fetch_novels_failed", err);
      });
    return () => {
      active = false;
    };
  }, [initialNovelId]);

  // 2. 加载真实世界观数据
  const loadWorldviewData = async () => {
    if (!currentNovelId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [charsRes, loreRes, graphRes] = await Promise.allSettled([
        api.worldview.listCharacters(currentNovelId),
        api.worldview.listLore(currentNovelId),
        api.worldview.getGraph(currentNovelId),
      ]);

      if (charsRes.status === "fulfilled") setCharacters(charsRes.value);
      if (loreRes.status === "fulfilled") setLore(loreRes.value);
      if (graphRes.status === "fulfilled") setGraphData(graphRes.value);

      const firstFail = [charsRes, loreRes, graphRes].find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );
      if (firstFail && charsRes.status === "rejected" && loreRes.status === "rejected") {
        setLoadError(firstFail.reason);
      }
    } catch (err) {
      reportSafeDiagnostic("creator.worldview_load_failed", err);
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (currentNovelId) {
      void loadWorldviewData();
    }
  }, [currentNovelId]);

  const buildCytoscapeStylesheet = (palette: ReturnType<typeof readLiveGraphPalette>): cytoscape.StylesheetStyle[] => [
    {
      selector: "node",
      style: {
        "background-color": "data(color)",
        "border-width": 2,
        "border-color": palette.bgSurface,
        label: "data(label)",
        color: palette.textPrimary,
        "font-size": "11px",
        "font-weight": 600,
        "text-valign": "bottom",
        "text-halign": "center",
        "text-margin-y": 6,
        "text-background-color": palette.bgSurface,
        "text-background-opacity": 0.88,
        "text-background-padding": "3px",
        "text-background-shape": "roundrectangle",
        width: 40,
        height: 40,
      },
    },
    {
      selector: "node:selected",
      style: {
        "border-width": 3,
        "border-color": palette.actionPrimary,
      },
    },
    {
      selector: "edge",
      style: {
        width: 1.5,
        "line-color": palette.borderControl,
        "target-arrow-color": palette.borderControl,
        "target-arrow-shape": "triangle",
        "curve-style": "bezier",
        label: "data(label)",
        "font-size": "10px",
        color: palette.textSecondary,
        "text-background-opacity": 0.9,
        "text-background-color": palette.bgSurface,
        "text-background-padding": "2px",
      },
    },
  ];

  // 3. 基于真实数据初始化 Cytoscape 图谱
  useEffect(() => {
    if (subView !== "graph" || !cyRef.current) return;

    const palette = readLiveGraphPalette();
    const elementsNodes: cytoscape.NodeDefinition[] = [];
    const elementsEdges: cytoscape.EdgeDefinition[] = [];

    if (graphData && graphData.nodes && graphData.nodes.length > 0) {
      graphData.nodes.forEach((n) => {
        const fallbackColor =
          n.type === "character"
            ? palette.actionPrimary
            : n.type === "lore"
              ? palette.statusSuccess
              : palette.statusWarning;
        elementsNodes.push({
          data: {
            id: n.id,
            label: n.label,
            type: n.type,
            color: n.color || fallbackColor,
          },
        });
      });
      if (graphData.edges) {
        graphData.edges.forEach((e) => {
          elementsEdges.push({
            data: {
              source: e.source,
              target: e.target,
              label: e.label,
            },
          });
        });
      }
    } else {
      characters.forEach((c) => {
        const color =
          c.role_type === "protagonist"
            ? palette.actionPrimary
            : c.role_type === "antagonist"
              ? palette.statusDanger
              : palette.statusWarning;
        elementsNodes.push({
          data: {
            id: c.id,
            label: `${c.name} (${roleLabel(c.role_type)})`,
            type: "character",
            color,
          },
        });
      });
      lore.forEach((l) => {
        elementsNodes.push({
          data: {
            id: l.id,
            label: l.title,
            type: l.category,
            color: palette.statusSuccess,
          },
        });
      });
    }

    if (elementsNodes.length === 0) {
      if (cyInstance.current) {
        cyInstance.current.destroy();
        cyInstance.current = null;
      }
      return;
    }

    const cy = cytoscape({
      container: cyRef.current,
      elements: { nodes: elementsNodes, edges: elementsEdges },
      style: buildCytoscapeStylesheet(palette),
      layout: {
        name: "cose",
        padding: 36,
        animate: false,
      },
    });

    cy.on("tap", "node", (evt) => {
      const nodeId = String(evt.target.id());
      const matchedChar = characters.find((c) => c.id === nodeId);
      if (matchedChar) {
        setInspectedEntity({ kind: "character", item: matchedChar });
        return;
      }
      const matchedLore = lore.find((l) => l.id === nodeId);
      if (matchedLore) {
        setInspectedEntity({ kind: "lore", item: matchedLore });
        return;
      }
      setInspectedEntity({
        kind: "graphNode",
        id: nodeId,
        label: String(evt.target.data("label") || nodeId),
        nodeType: String(evt.target.data("type") || "entity"),
      });
    });

    cyInstance.current = cy;

    return () => {
      cy.destroy();
      cyInstance.current = null;
    };
  }, [subView, graphData, characters, lore]);

  // 4. 主题切换时实时同步 Cytoscape 配色（通过 rAF 等待 ThemeProvider 写完 CSS 变量）
  useEffect(() => {
    if (subView !== "graph" || !cyInstance.current) return;
    const raf = window.requestAnimationFrame(() => {
      const cy = cyInstance.current;
      if (!cy) return;
      const palette = readLiveGraphPalette();
      cy.nodes().forEach((node) => {
        const nodeId = String(node.id());
        const matchedChar = characters.find((c) => c.id === nodeId);
        if (matchedChar) {
          node.data(
            "color",
            matchedChar.role_type === "protagonist"
              ? palette.actionPrimary
              : matchedChar.role_type === "antagonist"
                ? palette.statusDanger
                : palette.statusWarning
          );
          return;
        }
        const matchedLore = lore.find((l) => l.id === nodeId);
        if (matchedLore) {
          node.data("color", palette.statusSuccess);
          return;
        }
        const graphNode = graphData?.nodes?.find((gn) => gn.id === nodeId);
        if (graphNode && !graphNode.color) {
          node.data(
            "color",
            graphNode.type === "character"
              ? palette.actionPrimary
              : graphNode.type === "lore"
                ? palette.statusSuccess
                : palette.statusWarning
          );
        }
      });
      cy.style().fromJson(buildCytoscapeStylesheet(palette) as unknown as cytoscape.StylesheetJson).update();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [mode, subView, characters, lore, graphData]);

  const closeCreateCharDrawer = () => {
    setCreateCharDrawerOpen(false);
    setCharName("");
    setCharRoleType("supporting");
    setCharSummary("");
    setCreateCharError(null);
  };

  // 创建真实角色
  const handleCreateCharacter = async () => {
    if (!currentNovelId || !charName.trim()) return;
    setCreatingChar(true);
    setCreateCharError(null);
    try {
      const created = await api.worldview.createCharacter(currentNovelId, {
        name: charName.trim(),
        role_type: charRoleType,
        summary: charSummary.trim() || undefined,
      });
      setCharacters((prev) => [...prev, created]);
      toast.success("已创建角色档案", { description: created.name });
      closeCreateCharDrawer();
      void loadWorldviewData();
    } catch (err) {
      reportSafeDiagnostic("creator.create_character_failed", err);
      setCreateCharError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingChar(false);
    }
  };

  const hasGraphNodes = (graphData?.nodes?.length ?? 0) > 0 || characters.length > 0 || lore.length > 0;
  const edgeCount = graphData?.edges?.length ?? 0;

  const inspectedRelatedEdges = useMemo(() => {
    if (!inspectedEntity || !graphData?.edges) return [];
    const targetId =
      inspectedEntity.kind === "graphNode" ? inspectedEntity.id : inspectedEntity.item.id;
    return graphData.edges.filter((e) => e.source === targetId || e.target === targetId);
  }, [inspectedEntity, graphData]);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)] p-4 sm:p-6 gap-4">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-decorative)] shrink-0">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-[var(--text-primary)]">
            世界观设定与实体图谱
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            实体关系图谱 · 角色档案 · 世界观词条 · 事实溯源账本
          </p>
        </div>

        <SegmentedControl
          size="sm"
          ariaLabel="世界观视图切换"
          value={subView}
          onChange={setSubView}
          options={[
            { value: "graph", label: "实体图谱" },
            { value: "roles", label: `角色档案 (${characters.length})` },
            { value: "settings", label: `世界观条目 (${lore.length})` },
          ]}
        />
      </div>

      {loadError != null && (
        <div className="shrink-0">
          <ErrorPresenter error={loadError} onRetry={() => void loadWorldviewData()} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {subView === "graph" && (
          <div className="flex-1 min-h-[420px] bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-decorative)] overflow-hidden relative flex flex-col shadow-xs">
            {/* Floating Glass Graph Toolbar */}
            <div className="inklore-glass absolute top-3 inset-x-3 z-10 px-3.5 py-2 rounded-xl border border-[var(--border-decorative)]/80 bg-[var(--bg-surface)]/85 backdrop-blur-md flex flex-wrap items-center justify-between gap-2 shadow-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  力导向关系网络
                </span>
                <Badge variant="outline" size="sm" className="tabular-nums">
                  {characters.length} 角色 · {lore.length} 词条{edgeCount > 0 ? ` · ${edgeCount} 关系` : ""}
                </Badge>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Maximize2 className="w-3.5 h-3.5" />}
                  onClick={() => cyInstance.current?.fit(undefined, 36)}
                  disabled={!hasGraphNodes}
                >
                  <span className="hidden sm:inline">适应画布</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon={<RefreshCw className="w-3.5 h-3.5" />}
                  onClick={() => cyInstance.current?.layout({ name: "cose", padding: 36, animate: true }).run()}
                  disabled={!hasGraphNodes}
                >
                  重新排布
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => setCreateCharDrawerOpen(true)}
                >
                  添加角色
                </Button>
              </div>
            </div>

            {/* Cytoscape Canvas / Loading / Empty */}
            {loading && !hasGraphNodes ? (
              <div className="flex-1 p-6 pt-20 grid grid-cols-1 md:grid-cols-2 gap-4 content-start">
                <SkeletonCard lines={3} showAvatar />
                <SkeletonCard lines={3} showAvatar />
              </div>
            ) : !hasGraphNodes ? (
              <div className="flex-1 flex flex-col items-center justify-center p-12 pt-20 text-center text-[var(--text-muted)]">
                <Layers className="w-10 h-10 text-[var(--text-muted)]/50 mb-3" />
                <h4 className="text-sm font-semibold text-[var(--text-primary)] mb-1">
                  当前作品暂无角色与世界观图谱
                </h4>
                <p className="text-xs text-[var(--text-muted)] mb-4">
                  添加首批登场角色或世界观条目后，系统将自动演化力导向拓扑关系网
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => setCreateCharDrawerOpen(true)}
                >
                  立即创建角色
                </Button>
              </div>
            ) : (
              <div ref={cyRef} className="flex-1 w-full h-full pt-14 cursor-grab active:cursor-grabbing" />
            )}
          </div>
        )}

        {subView === "roles" && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => setCreateCharDrawerOpen(true)}
              >
                新建角色档案
              </Button>
            </div>

            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <SkeletonCard key={idx} lines={2} showAvatar />
                ))}
              </div>
            ) : characters.length === 0 ? (
              <div className="p-12 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] rounded-2xl bg-[var(--bg-surface)]">
                暂无角色档案记录
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {characters.map((c, idx) => (
                  <button
                    type="button"
                    key={c.id}
                    style={{ "--stagger-index": idx } as CSSProperties}
                    onClick={() => setInspectedEntity({ kind: "character", item: c })}
                    className="inklore-card inklore-stagger-item text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-2xl"
                  >
                    <div className="inklore-card-surface p-4 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] flex items-start gap-3.5 transition-all">
                      <div className="w-10 h-10 rounded-full bg-[var(--action-primary)]/12 text-[var(--action-primary)] flex items-center justify-center shrink-0 font-bold text-sm">
                        {c.name.slice(0, 1)}
                      </div>
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-[var(--text-primary)] truncate">
                            {c.name}
                          </span>
                          <Badge
                            variant={c.role_type === "protagonist" ? "success" : "secondary"}
                            size="sm"
                          >
                            {roleLabel(c.role_type)}
                          </Badge>
                          <span className="text-[10px] text-[var(--text-muted)] font-mono tabular-nums">
                            rev.{c.revision}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-3">
                          {c.summary || "暂无人物小传描述"}
                        </p>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {subView === "settings" && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <SkeletonCard key={idx} lines={3} />
                ))}
              </div>
            ) : lore.length === 0 ? (
              <div className="p-12 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] rounded-2xl bg-[var(--bg-surface)]">
                暂无世界观设定词条
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {lore.map((l, idx) => (
                  <button
                    type="button"
                    key={l.id}
                    style={{ "--stagger-index": idx } as CSSProperties}
                    onClick={() => setInspectedEntity({ kind: "lore", item: l })}
                    className="inklore-card inklore-stagger-item text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-2xl"
                  >
                    <div className="inklore-card-surface p-4 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] space-y-2 transition-all">
                      <div className="flex items-center gap-2 font-semibold text-sm text-[var(--text-primary)]">
                        <Globe className="w-4 h-4 text-[var(--status-success)] shrink-0" />
                        <span className="truncate">{l.title}</span>
                        <Badge variant="outline" size="sm" className="shrink-0">{l.category}</Badge>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-3">
                        {l.content}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 创建角色抽屉 */}
      <Drawer
        open={createCharDrawerOpen}
        onClose={closeCreateCharDrawer}
        dirty={charName.trim().length > 0 || charSummary.trim().length > 0}
        size="sm"
        title="创建新角色档案"
        subtitle="角色将自动同步至实体关系网络"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={closeCreateCharDrawer} disabled={creatingChar}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingChar}
              disabled={!charName.trim()}
              onClick={handleCreateCharacter}
            >
              确认创建
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {createCharError != null && (
            <ErrorPresenter error={createCharError} variant="inline" />
          )}
          <div>
            <label
              htmlFor="worldview-char-name"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              角色姓名
            </label>
            <Input
              id="worldview-char-name"
              value={charName}
              onChange={(e) => setCharName(e.target.value)}
              placeholder="例如：林惊羽"
            />
          </div>
          <div>
            <label
              htmlFor="worldview-char-role"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              角色定位
            </label>
            <select
              id="worldview-char-role"
              value={charRoleType}
              onChange={(e) => setCharRoleType(e.target.value as Character["role_type"])}
              className="w-full min-h-[40px] text-sm px-3 py-2 rounded-lg border border-[var(--border-control)] bg-[var(--bg-paper)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <option value="protagonist">主角</option>
              <option value="antagonist">反派</option>
              <option value="supporting">配角</option>
              <option value="cameo">客串/龙套</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="worldview-char-summary"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              人设小传与动机
            </label>
            <Textarea
              id="worldview-char-summary"
              value={charSummary}
              onChange={(e) => setCharSummary(e.target.value)}
              rows={4}
              placeholder="简述该角色的背景身份、核心执念或主要性格标签..."
            />
          </div>
        </div>
      </Drawer>

      {/* 实体检视抽屉 */}
      <Drawer
        open={inspectedEntity !== null}
        onClose={() => setInspectedEntity(null)}
        size="sm"
        title={
          inspectedEntity?.kind === "character"
            ? inspectedEntity.item.name
            : inspectedEntity?.kind === "lore"
              ? inspectedEntity.item.title
              : inspectedEntity?.label
        }
        subtitle={
          inspectedEntity?.kind === "character"
            ? "角色设定详情"
            : inspectedEntity?.kind === "lore"
              ? "世界观设定词条"
              : "图谱实体节点"
        }
        footer={
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setInspectedEntity(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {inspectedEntity?.kind === "character" && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-3 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-subtle)]">
              <div className="w-11 h-11 rounded-full bg-[var(--action-primary)]/12 text-[var(--action-primary)] flex items-center justify-center shrink-0 font-bold">
                <User className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge
                    variant={inspectedEntity.item.role_type === "protagonist" ? "success" : "secondary"}
                    size="sm"
                  >
                    {roleLabel(inspectedEntity.item.role_type)}
                  </Badge>
                  <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                    rev.{inspectedEntity.item.revision}
                  </span>
                </div>
                {inspectedEntity.item.gender && (
                  <p className="text-xs text-[var(--text-muted)]">{inspectedEntity.item.gender}</p>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider">
                人物小传与动机
              </h4>
              <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
                {inspectedEntity.item.summary || "暂无人物小传描述"}
              </p>
            </div>

            {inspectedEntity.item.goals && inspectedEntity.item.goals.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                  核心目标
                </h4>
                <ul className="space-y-1.5">
                  {inspectedEntity.item.goals.map((goal, idx) => (
                    <li
                      key={idx}
                      className="text-xs text-[var(--text-secondary)] px-3 py-2 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-subtle)]"
                    >
                      {goal}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {inspectedEntity?.kind === "lore" && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-[var(--status-success)]" />
              <Badge variant="outline" size="sm">
                {inspectedEntity.item.category}
              </Badge>
              <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                rev.{inspectedEntity.item.revision}
              </span>
            </div>
            <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
              {inspectedEntity.item.content}
            </p>
          </div>
        )}

        {inspectedEntity?.kind === "graphNode" && (
          <div className="space-y-3">
            <Badge variant="outline" size="sm">
              {inspectedEntity.nodeType}
            </Badge>
            <p className="text-xs text-[var(--text-muted)] font-mono">
              ID: {inspectedEntity.id}
            </p>
          </div>
        )}

        {inspectedRelatedEdges.length > 0 && (
          <div className="mt-5 pt-4 border-t border-[var(--border-subtle)] space-y-2">
            <h4 className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider">
              图谱关联关系 ({inspectedRelatedEdges.length})
            </h4>
            <div className="space-y-1.5">
              {inspectedRelatedEdges.map((edge, idx) => (
                <div
                  key={idx}
                  className="text-xs px-3 py-2 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-subtle)] flex items-center justify-between gap-2"
                >
                  <span className="text-[var(--text-primary)] font-medium truncate">
                    {edge.label || "关联"}
                  </span>
                  <span className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                    {edge.source} → {edge.target}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
