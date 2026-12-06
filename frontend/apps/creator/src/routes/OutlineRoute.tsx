import React, { useState, useEffect, useMemo, type CSSProperties } from "react";
import {
  Plus,
  BookOpen,
  Sparkles,
  Layers,
  Pencil,
  Trash2,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  GitBranch,
  LayoutGrid,
} from "lucide-react";
import {
  Button,
  Badge,
  Modal,
  ConfirmDialog,
  Input,
  Textarea,
  ErrorPresenter,
  FilterToolbar,
  SkeletonCard,
  cn,
  useToast,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { Chapter, Novel, Scene, Volume, OutlineNode } from "@inklore/contracts";

type OutlineNodeRecord = Omit<OutlineNode, "level"> & {
  level: "novel" | "master" | "volume" | "chapter";
  target_id?: string;
  summary?: string;
  position?: number;
  status?: "draft" | "ready" | "archived";
};

type SceneRecord = Scene & {
  node_id?: string;
  revision?: number;
  position?: number;
  status?: "planned" | "written";
  pov_entity_id?: string | null;
  location_entity_id?: string | null;
  source_revision?: number | null;
  source_hash?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
};

function nodeSortKey(node: OutlineNodeRecord): number {
  return typeof node.position === "number" ? node.position : node.order_index ?? 0;
}

function sceneSortKey(scene: SceneRecord): number {
  return typeof scene.position === "number" ? scene.position : scene.order_index ?? 0;
}

function nodeSummaryText(node: OutlineNodeRecord): string {
  return node.summary ?? node.synopsis ?? "";
}

function findChapterNode(
  chapter: Chapter,
  allNodes: OutlineNodeRecord[]
): OutlineNodeRecord | undefined {
  return allNodes.find(
    (node) => node.level === "chapter" && (node.target_id === chapter.id || node.id === chapter.id)
  );
}

function getChapterScenes(
  chapter: Chapter,
  chapNode: OutlineNodeRecord | undefined,
  allScenes: SceneRecord[]
): SceneRecord[] {
  return allScenes
    .filter(
      (scene) =>
        scene.chapter_id === chapter.id || (chapNode ? scene.node_id === chapNode.id : false)
    )
    .sort((a, b) => sceneSortKey(a) - sceneSortKey(b));
}

function nodeLevelLabel(level: OutlineNodeRecord["level"]): string {
  switch (level) {
    case "volume":
      return "卷纲";
    case "chapter":
      return "章纲";
    default:
      return "总纲";
  }
}

function nodeStatusLabel(status?: OutlineNodeRecord["status"]): string {
  switch (status) {
    case "ready":
      return "已定稿";
    case "archived":
      return "已归档";
    case "draft":
    default:
      return "规划中";
  }
}

export interface OutlineRouteProps {
  novelId?: string;
  onOpenChapter?: (chapterId: string) => void;
}

export function OutlineRoute({ novelId: initialNovelId, onOpenChapter }: OutlineRouteProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();

  const [currentNovelId, setCurrentNovelId] = useState<string | null>(initialNovelId || null);
  const [novel, setNovel] = useState<Novel | null>(null);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [scenes, setScenes] = useState<SceneRecord[]>([]);
  const [nodes, setNodes] = useState<OutlineNodeRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // 搜索与筛选状态
  const [searchQuery, setSearchQuery] = useState("");
  const [volumeFilter, setVolumeFilter] = useState("all");
  const [viewMode, setViewMode] = useState<"board" | "nodes">("board");
  const [reorderingKey, setReorderingKey] = useState<string | null>(null);
  const [draggingScene, setDraggingScene] = useState<{
    sceneId: string;
    parentNodeId: string;
  } | null>(null);
  const [dragOverSceneId, setDragOverSceneId] = useState<string | null>(null);
  const [draggingNode, setDraggingNode] = useState<{
    nodeId: string;
    parentId: string;
  } | null>(null);
  const [dragOverNodeId, setDragOverNodeId] = useState<string | null>(null);

  // 模态框状态
  const [createChapterModalOpen, setCreateChapterModalOpen] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState("");
  const [creatingChapter, setCreatingChapter] = useState(false);
  const [chapterModalError, setChapterModalError] = useState<unknown>(null);

  const [createSceneModalOpen, setCreateSceneModalOpen] = useState(false);
  const [activeChapterForScene, setActiveChapterForScene] = useState<string | null>(null);
  const [newSceneTitle, setNewSceneTitle] = useState("");
  const [newSceneSummary, setNewSceneSummary] = useState("");
  const [creatingScene, setCreatingScene] = useState(false);
  const [sceneModalError, setSceneModalError] = useState<unknown>(null);

  // 编辑场景弹窗状态
  const [editingScene, setEditingScene] = useState<SceneRecord | null>(null);
  const [editSceneTitle, setEditSceneTitle] = useState("");
  const [editSceneSummary, setEditSceneSummary] = useState("");
  const [editSceneStatus, setEditSceneStatus] = useState<"planned" | "written">("planned");
  const [savingSceneEdit, setSavingSceneEdit] = useState(false);
  const [editSceneError, setEditSceneError] = useState<unknown>(null);

  // 删除场景确认弹窗状态
  const [deletingScene, setDeletingScene] = useState<SceneRecord | null>(null);
  const [deletingScenePending, setDeletingScenePending] = useState(false);

  // 编辑大纲节点弹窗状态
  const [editingNode, setEditingNode] = useState<OutlineNodeRecord | null>(null);
  const [editNodeTitle, setEditNodeTitle] = useState("");
  const [editNodeSummary, setEditNodeSummary] = useState("");
  const [editNodeStatus, setEditNodeStatus] = useState<"draft" | "ready" | "archived">("draft");
  const [savingNodeEdit, setSavingNodeEdit] = useState(false);
  const [editNodeError, setEditNodeError] = useState<unknown>(null);

  // 1. 如果没有传入 novelId，先从书架读取最近一部作品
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
        reportSafeDiagnostic("creator.outline_fetch_novels_failed", err);
      });
    return () => {
      active = false;
    };
  }, [initialNovelId]);

  // 2. 加载大纲核心数据
  const loadOutlineData = async () => {
    if (!currentNovelId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [novelRes, volumesRes, chaptersRes, scenesRes, nodesRes] = await Promise.allSettled([
        api.content.getNovel(currentNovelId),
        api.content.listVolumes(currentNovelId),
        api.content.listChapters(currentNovelId),
        api.outline.listScenes(currentNovelId),
        api.outline.listNodes(currentNovelId),
      ]);

      if (novelRes.status === "fulfilled") setNovel(novelRes.value);
      if (volumesRes.status === "fulfilled") setVolumes(volumesRes.value);
      if (chaptersRes.status === "fulfilled") setChapters(chaptersRes.value);
      if (scenesRes.status === "fulfilled") setScenes(scenesRes.value);
      if (nodesRes.status === "fulfilled") setNodes(nodesRes.value);

      const firstFail = [novelRes, volumesRes, chaptersRes, scenesRes, nodesRes].find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );
      if (firstFail && chaptersRes.status === "rejected") {
        setLoadError(firstFail.reason);
      }
    } catch (err) {
      reportSafeDiagnostic("creator.outline_load_failed", err);
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (currentNovelId) {
      void loadOutlineData();
    }
  }, [currentNovelId]);

  const closeChapterModal = () => {
    setCreateChapterModalOpen(false);
    setNewChapterTitle("");
    setChapterModalError(null);
  };

  const closeSceneModal = () => {
    setCreateSceneModalOpen(false);
    setActiveChapterForScene(null);
    setNewSceneTitle("");
    setNewSceneSummary("");
    setSceneModalError(null);
  };

  const openEditSceneModal = (scene: SceneRecord) => {
    setEditingScene(scene);
    setEditSceneTitle(scene.title);
    setEditSceneSummary(scene.summary || "");
    setEditSceneStatus(scene.status ?? "planned");
    setEditSceneError(null);
  };

  const closeEditSceneModal = () => {
    if (savingSceneEdit) return;
    setEditingScene(null);
    setEditSceneTitle("");
    setEditSceneSummary("");
    setEditSceneStatus("planned");
    setEditSceneError(null);
  };

  const openEditNodeModal = (node: OutlineNodeRecord) => {
    setEditingNode(node);
    setEditNodeTitle(node.title);
    setEditNodeSummary(nodeSummaryText(node));
    setEditNodeStatus(node.status ?? "draft");
    setEditNodeError(null);
  };

  const closeEditNodeModal = () => {
    if (savingNodeEdit) return;
    setEditingNode(null);
    setEditNodeTitle("");
    setEditNodeSummary("");
    setEditNodeStatus("draft");
    setEditNodeError(null);
  };

  // 更新场景卡片
  const handleUpdateScene = async () => {
    if (!editingScene || !editSceneTitle.trim()) return;
    setSavingSceneEdit(true);
    setEditSceneError(null);
    const parentChapter = chapters.find((c) => c.id === editingScene.chapter_id);
    const chapNode = parentChapter ? findChapterNode(parentChapter, nodes) : undefined;
    try {
      const updated = await api.outline.updateScene(editingScene.id, {
        expected_revision: editingScene.revision ?? 1,
        node_id: editingScene.node_id ?? chapNode?.id ?? editingScene.chapter_id,
        title: editSceneTitle.trim(),
        summary: editSceneSummary.trim(),
        pov_entity_id: editingScene.pov_entity_id ?? null,
        location_entity_id: editingScene.location_entity_id ?? null,
        source_revision: editingScene.source_revision ?? null,
        source_hash: editingScene.source_hash ?? null,
        start_offset: editingScene.start_offset ?? null,
        end_offset: editingScene.end_offset ?? null,
        status: editSceneStatus,
      });
      setScenes((prev) =>
        prev.map((item) =>
          item.id === editingScene.id
            ? {
                ...item,
                ...updated,
                chapter_id: item.chapter_id,
              }
            : item
        )
      );
      toast.success("已更新场景卡片", { description: updated.title || editSceneTitle.trim() });
      setEditingScene(null);
    } catch (err) {
      reportSafeDiagnostic("creator.update_scene_failed", err);
      setEditSceneError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingSceneEdit(false);
    }
  };

  // 删除场景卡片
  const handleDeleteScene = async () => {
    if (!deletingScene) return;
    setDeletingScenePending(true);
    try {
      await api.outline.deleteScene(deletingScene.id, deletingScene.revision ?? 1);
      setScenes((prev) => prev.filter((item) => item.id !== deletingScene.id));
      toast.success("已删除场景卡片", { description: deletingScene.title });
      setDeletingScene(null);
    } catch (err) {
      reportSafeDiagnostic("creator.delete_scene_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setDeletingScenePending(false);
    }
  };

  // 更新大纲节点
  const handleUpdateNode = async () => {
    if (!editingNode || !editNodeTitle.trim()) return;
    setSavingNodeEdit(true);
    setEditNodeError(null);
    try {
      const updated = await api.outline.updateNode(editingNode.id, {
        expected_revision: editingNode.revision,
        title: editNodeTitle.trim(),
        summary: editNodeSummary.trim(),
        status: editNodeStatus,
      });
      setNodes((prev) =>
        prev.map((item) => (item.id === editingNode.id ? { ...item, ...updated } : item))
      );
      toast.success("已更新大纲节点", { description: updated.title || editNodeTitle.trim() });
      setEditingNode(null);
    } catch (err) {
      reportSafeDiagnostic("creator.update_outline_node_failed", err);
      setEditNodeError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingNodeEdit(false);
    }
  };

  // 同父节点下重排子节点（卷纲或章纲节点）
  const handleReorderNodes = async (parentNodeId: string, orderedNodeIds: string[]) => {
    const parentNode = nodes.find((n) => n.id === parentNodeId);
    if (!parentNode || reorderingKey) return;

    const prevNodes = nodes;
    const prevChapters = chapters;
    const rank = new Map(orderedNodeIds.map((id, index) => [id, index]));

    // 乐观更新节点位置与章节展示顺序
    const nextNodes = nodes.map((node) => {
      const nextPos = rank.get(node.id);
      if (nextPos === undefined) return node;
      return { ...node, position: nextPos, order_index: nextPos + 1 };
    });
    const nodePosByChapterId = new Map<string, number>();
    for (const node of nextNodes) {
      if (node.level === "chapter" && node.target_id) {
        nodePosByChapterId.set(node.target_id, nodeSortKey(node));
      }
    }
    const nextChapters = [...chapters].sort((a, b) => {
      const posA = nodePosByChapterId.get(a.id);
      const posB = nodePosByChapterId.get(b.id);
      if (posA !== undefined && posB !== undefined && a.volume_id === b.volume_id) {
        return posA - posB;
      }
      return (a.order_index ?? 0) - (b.order_index ?? 0);
    });

    setNodes(nextNodes);
    setChapters(nextChapters);
    setReorderingKey(`nodes:${parentNodeId}`);

    try {
      const result = await api.outline.reorder(parentNodeId, {
        expected_revision: parentNode.revision,
        resource: "nodes",
        ordered_ids: orderedNodeIds,
      });
      if (result?.parent) {
        const updatedParent = result.parent;
        setNodes((current) =>
          current.map((node) =>
            node.id === updatedParent.id ? { ...node, ...updatedParent } : node
          )
        );
      }
      toast.success("已更新大纲节点排序");
    } catch (err) {
      setNodes(prevNodes);
      setChapters(prevChapters);
      reportSafeDiagnostic("creator.reorder_outline_nodes_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setReorderingKey(null);
    }
  };

  // 同章节大纲节点下重排场景
  const handleReorderScenes = async (parentNodeId: string, orderedSceneIds: string[]) => {
    const parentNode = nodes.find((n) => n.id === parentNodeId);
    if (!parentNode || reorderingKey) return;

    const prevScenes = scenes;
    const prevNodes = nodes;
    const rank = new Map(orderedSceneIds.map((id, index) => [id, index]));

    setScenes((current) =>
      current.map((scene) => {
        const nextPos = rank.get(scene.id);
        if (nextPos === undefined) return scene;
        return { ...scene, position: nextPos, order_index: nextPos + 1 };
      })
    );
    setReorderingKey(`scenes:${parentNodeId}`);

    try {
      const result = await api.outline.reorder(parentNodeId, {
        expected_revision: parentNode.revision,
        resource: "scenes",
        ordered_ids: orderedSceneIds,
      });
      if (result?.parent) {
        const updatedParent = result.parent;
        setNodes((current) =>
          current.map((node) =>
            node.id === updatedParent.id ? { ...node, ...updatedParent } : node
          )
        );
      }
      toast.success("已更新场景排序");
    } catch (err) {
      setScenes(prevScenes);
      setNodes(prevNodes);
      reportSafeDiagnostic("creator.reorder_outline_scenes_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setReorderingKey(null);
    }
  };

  // 创建章节
  const handleCreateChapter = async () => {
    if (!currentNovelId || !newChapterTitle.trim()) return;
    setCreatingChapter(true);
    setChapterModalError(null);
    try {
      let volId = volumeFilter !== "all" ? volumeFilter : volumes[0]?.id;
      if (!volId) {
        const createdVol = await api.content.createVolume(currentNovelId, {
          title: "第一卷 正文卷",
          summary: "长篇主线第一卷",
        });
        setVolumes([createdVol]);
        volId = createdVol.id;
      }
      const created = await api.content.createChapter(currentNovelId, {
        volume_id: volId,
        title: newChapterTitle.trim(),
      });
      setChapters((prev) => [...prev, created]);
      toast.success("已创建章节卡片", { description: created.title });
      closeChapterModal();
    } catch (err) {
      reportSafeDiagnostic("creator.create_chapter_failed", err);
      setChapterModalError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingChapter(false);
    }
  };

  // 创建场景
  const handleCreateScene = async () => {
    if (!currentNovelId || !activeChapterForScene || !newSceneTitle.trim()) return;
    setCreatingScene(true);
    setSceneModalError(null);
    try {
      const created = await api.outline.createScene(currentNovelId, {
        chapter_id: activeChapterForScene,
        title: newSceneTitle.trim(),
        summary: newSceneSummary.trim() || undefined,
        order_index: scenes.filter((s) => s.chapter_id === activeChapterForScene).length + 1,
      });
      setScenes((prev) => [...prev, created]);
      toast.success("已添加场景卡片", { description: created.title });
      closeSceneModal();
    } catch (err) {
      reportSafeDiagnostic("creator.create_scene_failed", err);
      setSceneModalError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingScene(false);
    }
  };

  const orderedChapters = useMemo(() => {
    const nodePosByTarget = new Map<string, number>();
    for (const node of nodes) {
      if (node.level === "chapter" && node.target_id) {
        nodePosByTarget.set(node.target_id, nodeSortKey(node));
      }
    }
    if (nodePosByTarget.size === 0) return chapters;
    return [...chapters].sort((a, b) => {
      if (a.volume_id && b.volume_id && a.volume_id !== b.volume_id) {
        const volIdxA = volumes.findIndex((v) => v.id === a.volume_id);
        const volIdxB = volumes.findIndex((v) => v.id === b.volume_id);
        if (volIdxA !== volIdxB) return volIdxA - volIdxB;
      }
      const posA = nodePosByTarget.get(a.id);
      const posB = nodePosByTarget.get(b.id);
      if (posA !== undefined && posB !== undefined) return posA - posB;
      return (a.order_index ?? 0) - (b.order_index ?? 0);
    });
  }, [chapters, nodes, volumes]);

  const filteredChapters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orderedChapters.filter((chap) => {
      if (volumeFilter !== "all" && chap.volume_id !== volumeFilter) {
        return false;
      }
      if (!q) return true;
      if (chap.title.toLowerCase().includes(q)) return true;
      const chapNode = findChapterNode(chap, nodes);
      if (chapNode && nodeSummaryText(chapNode).toLowerCase().includes(q)) return true;
      const chapScenes = getChapterScenes(chap, chapNode, scenes);
      return chapScenes.some(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          (s.summary && s.summary.toLowerCase().includes(q)) ||
          (s.beats && s.beats.toLowerCase().includes(q))
      );
    });
  }, [orderedChapters, nodes, scenes, searchQuery, volumeFilter]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...nodes]
      .sort((a, b) => nodeSortKey(a) - nodeSortKey(b))
      .filter((node) => {
        if (!q) return true;
        return (
          node.title.toLowerCase().includes(q) ||
          nodeSummaryText(node).toLowerCase().includes(q)
        );
      });
  }, [nodes, searchQuery]);

  const volumeFilterOptions = useMemo(
    () => [
      { label: "全部卷纲", value: "all", count: chapters.length },
      ...volumes.map((v) => ({
        label: v.title,
        value: v.id,
        count: chapters.filter((c) => c.volume_id === v.id).length,
      })),
    ],
    [volumes, chapters]
  );

  const hasActiveFilter = Boolean(searchQuery.trim() || volumeFilter !== "all");

  if (!currentNovelId && !loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-[var(--bg-canvas)] text-[var(--text-muted)]">
        <BookOpen className="w-12 h-12 text-[var(--text-muted)]/50 mb-4" />
        <h3 className="text-base font-semibold text-[var(--text-primary)] mb-1">
          暂无选中的创作作品
        </h3>
        <p className="text-xs text-[var(--text-muted)] mb-4">请先在书架创建或打开一部作品进行大纲规划</p>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)] p-4 sm:p-6 gap-4">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-decorative)] shrink-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-[var(--text-primary)] truncate">
              {novel ? `《${novel.title}》大纲蓝图` : "大纲与剧情节拍"}
            </h2>
            <Badge variant="outline" size="sm" className="tabular-nums">
              共 {chapters.length} 章 · {scenes.length} 场景{nodes.length > 0 ? ` · ${nodes.length} 节点` : ""}
            </Badge>
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            三级大纲架构：总纲 (全书策略) → 卷纲 (阶段冲突) → 章节蓝图与微观场景规划
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            icon={<Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
            onClick={() =>
              toast.info("Agent 大纲推演", {
                description: "请在作品编辑器内打开 AI 创作副驾以启动上下文协同推演。",
              })
            }
          >
            AI 蓝图推演
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Plus className="w-3.5 h-3.5" />}
            onClick={() => setCreateChapterModalOpen(true)}
          >
            新建章节卡片
          </Button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <FilterToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="搜索章节标题、场景或节拍关键词..."
        filters={
          volumes.length > 0 && viewMode === "board"
            ? [
                {
                  id: "volume",
                  label: "卷次",
                  value: volumeFilter,
                  options: volumeFilterOptions,
                  onChange: setVolumeFilter,
                },
              ]
            : undefined
        }
        viewOptions={
          nodes.length > 0
            ? [
                {
                  value: "board",
                  label: "章节场景板",
                  icon: <LayoutGrid className="w-3.5 h-3.5" />,
                },
                {
                  value: "nodes",
                  label: "大纲节点树",
                  icon: <GitBranch className="w-3.5 h-3.5" />,
                },
              ]
            : undefined
        }
        viewMode={viewMode}
        onViewModeChange={(mode) => setViewMode(mode as "board" | "nodes")}
        showReset={hasActiveFilter}
        onReset={() => {
          setSearchQuery("");
          setVolumeFilter("all");
        }}
        className="shrink-0"
      />

      {/* 错误提示 */}
      {loadError != null && (
        <div className="shrink-0">
          <ErrorPresenter error={loadError} onRetry={() => void loadOutlineData()} />
        </div>
      )}

      {/* Horizontal Scrolling Card Board / Outline Node Tree */}
      {viewMode === "nodes" && nodes.length > 0 ? (
        <div className="flex-1 min-h-0 overflow-y-auto py-1 space-y-3">
          {filteredNodes.length === 0 ? (
            <div className="w-full flex flex-col items-center justify-center p-12 text-center text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] bg-[var(--bg-surface)] rounded-2xl">
              <Layers className="w-8 h-8 text-[var(--text-muted)]/60 mb-2" />
              <p className="text-sm font-medium text-[var(--text-secondary)] mb-1">
                没有匹配的大纲节点
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSearchQuery("")}
              >
                {t("ui.clearAll")}
              </Button>
            </div>
          ) : (
            filteredNodes.map((node, idx) => {
              const parentNode = node.parent_id
                ? nodes.find((item) => item.id === node.parent_id)
                : undefined;
              const siblings = parentNode
                ? nodes
                    .filter((item) => item.parent_id === parentNode.id)
                    .sort((a, b) => nodeSortKey(a) - nodeSortKey(b))
                : [];
              const siblingIndex = siblings.findIndex((item) => item.id === node.id);
              const canReorderNode =
                Boolean(parentNode) &&
                !searchQuery.trim() &&
                siblings.length > 1 &&
                reorderingKey === null;

              const moveNodeBy = (delta: -1 | 1) => {
                if (!parentNode || siblingIndex < 0) return;
                const targetIndex = siblingIndex + delta;
                if (targetIndex < 0 || targetIndex >= siblings.length) return;
                const reordered = [...siblings];
                const [moved] = reordered.splice(siblingIndex, 1);
                reordered.splice(targetIndex, 0, moved);
                void handleReorderNodes(
                  parentNode.id,
                  reordered.map((item) => item.id)
                );
              };

              return (
                <div
                  key={node.id}
                  draggable={canReorderNode}
                  onDragStart={() => {
                    if (!canReorderNode || !parentNode) return;
                    setDraggingNode({ nodeId: node.id, parentId: parentNode.id });
                  }}
                  onDragOver={(e) => {
                    if (!draggingNode || !parentNode || draggingNode.parentId !== parentNode.id) {
                      return;
                    }
                    e.preventDefault();
                    setDragOverNodeId(node.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverNodeId === node.id) setDragOverNodeId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverNodeId(null);
                    if (
                      !draggingNode ||
                      !parentNode ||
                      draggingNode.parentId !== parentNode.id ||
                      draggingNode.nodeId === node.id
                    ) {
                      setDraggingNode(null);
                      return;
                    }
                    const fromIdx = siblings.findIndex((s) => s.id === draggingNode.nodeId);
                    const toIdx = siblings.findIndex((s) => s.id === node.id);
                    setDraggingNode(null);
                    if (fromIdx < 0 || toIdx < 0) return;
                    const reordered = [...siblings];
                    const [moved] = reordered.splice(fromIdx, 1);
                    reordered.splice(toIdx, 0, moved);
                    void handleReorderNodes(
                      parentNode.id,
                      reordered.map((item) => item.id)
                    );
                  }}
                  onDragEnd={() => {
                    setDraggingNode(null);
                    setDragOverNodeId(null);
                  }}
                  style={{ "--stagger-index": idx } as CSSProperties}
                  className={cn(
                    "inklore-stagger-item rounded-2xl border bg-[var(--bg-surface)] p-4 flex items-start justify-between gap-3 transition-colors",
                    dragOverNodeId === node.id
                      ? "border-[var(--action-primary)] ring-1 ring-[var(--action-primary)]/30"
                      : "border-[var(--border-decorative)]",
                    node.level === "volume" && "ml-4 sm:ml-6",
                    node.level === "chapter" && "ml-8 sm:ml-12"
                  )}
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    {canReorderNode && (
                      <span
                        title="拖拽调整同级节点顺序"
                        className="mt-0.5 text-[var(--text-muted)] cursor-grab active:cursor-grabbing shrink-0"
                        aria-hidden="true"
                      >
                        <GripVertical className="w-4 h-4" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" size="sm">
                          {nodeLevelLabel(node.level)}
                        </Badge>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                          {node.title}
                        </h3>
                        <Badge
                          variant={node.status === "ready" ? "success" : "secondary"}
                          size="sm"
                        >
                          {nodeStatusLabel(node.status)}
                        </Badge>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          rev.{node.revision}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        {nodeSummaryText(node) || "暂无节点剧情梗概"}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {parentNode && (
                      <>
                        <button
                          type="button"
                          onClick={() => moveNodeBy(-1)}
                          disabled={!canReorderNode || siblingIndex <= 0}
                          aria-label={`上移节点 ${node.title}`}
                          title="上移节点"
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <ChevronUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveNodeBy(1)}
                          disabled={!canReorderNode || siblingIndex >= siblings.length - 1}
                          aria-label={`下移节点 ${node.title}`}
                          title="下移节点"
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        >
                          <ChevronDown className="w-4 h-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditNodeModal(node)}
                      aria-label={`编辑节点 ${node.title}`}
                      title="编辑大纲节点"
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--action-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
      <div className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden py-2 flex items-start gap-4">
        {loading ? (
          Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className="w-80 shrink-0 space-y-3">
              <SkeletonCard lines={3} showFooter />
              <SkeletonCard lines={2} />
            </div>
          ))
        ) : chapters.length === 0 ? (
          <div className="w-full flex flex-col items-center justify-center p-12 text-center text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] bg-[var(--bg-surface)] rounded-2xl">
            <Layers className="w-8 h-8 text-[var(--text-muted)]/60 mb-2" />
            <p className="text-sm font-medium text-[var(--text-secondary)] mb-1">
              当前作品尚未创建章节与大纲场景
            </p>
            <p className="text-xs text-[var(--text-muted)] mb-4">
              点击下方按钮建立第一章剧情卡片
            </p>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={() => setCreateChapterModalOpen(true)}
            >
              新建第一章
            </Button>
          </div>
        ) : filteredChapters.length === 0 ? (
          <div className="w-full flex flex-col items-center justify-center p-12 text-center text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] bg-[var(--bg-surface)] rounded-2xl">
            <Layers className="w-8 h-8 text-[var(--text-muted)]/60 mb-2" />
            <p className="text-sm font-medium text-[var(--text-secondary)] mb-1">
              没有匹配的章节或场景
            </p>
            <p className="text-xs text-[var(--text-muted)] mb-4">
              试试调整搜索关键词或切换卷次筛选
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSearchQuery("");
                setVolumeFilter("all");
              }}
            >
              {t("ui.clearAll")}
            </Button>
          </div>
        ) : (
          filteredChapters.map((chap, idx) => {
            const chapNode = findChapterNode(chap, nodes);
            const chapParentNode = chapNode?.parent_id
              ? nodes.find((n) => n.id === chapNode.parent_id)
              : undefined;
            const siblingChapterNodes = chapParentNode
              ? nodes
                  .filter((n) => n.parent_id === chapParentNode.id)
                  .sort((a, b) => nodeSortKey(a) - nodeSortKey(b))
              : [];
            const chapNodeIndex = chapNode
              ? siblingChapterNodes.findIndex((n) => n.id === chapNode.id)
              : -1;
            const canReorderChapterNode =
              Boolean(chapNode && chapParentNode) &&
              !searchQuery.trim() &&
              siblingChapterNodes.length > 1 &&
              reorderingKey === null;

            const moveChapterNodeBy = (delta: -1 | 1) => {
              if (!chapParentNode || chapNodeIndex < 0) return;
              const targetIdx = chapNodeIndex + delta;
              if (targetIdx < 0 || targetIdx >= siblingChapterNodes.length) return;
              const reordered = [...siblingChapterNodes];
              const [moved] = reordered.splice(chapNodeIndex, 1);
              reordered.splice(targetIdx, 0, moved);
              void handleReorderNodes(
                chapParentNode.id,
                reordered.map((n) => n.id)
              );
            };

            const chapScenes = getChapterScenes(chap, chapNode, scenes);
            const totalWords = chapScenes.reduce((acc, s) => acc + (s.word_count || 0), 0);
            const chapterNumber = orderedChapters.findIndex((c) => c.id === chap.id) + 1;
            return (
              <div
                key={chap.id}
                draggable={canReorderChapterNode}
                onDragStart={() => {
                  if (!canReorderChapterNode || !chapNode || !chapParentNode) return;
                  setDraggingNode({ nodeId: chapNode.id, parentId: chapParentNode.id });
                }}
                onDragOver={(e) => {
                  if (
                    !draggingNode ||
                    !chapNode ||
                    !chapParentNode ||
                    draggingNode.parentId !== chapParentNode.id
                  ) {
                    return;
                  }
                  e.preventDefault();
                  setDragOverNodeId(chapNode.id);
                }}
                onDragLeave={() => {
                  if (chapNode && dragOverNodeId === chapNode.id) setDragOverNodeId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverNodeId(null);
                  if (
                    !draggingNode ||
                    !chapNode ||
                    !chapParentNode ||
                    draggingNode.parentId !== chapParentNode.id ||
                    draggingNode.nodeId === chapNode.id
                  ) {
                    setDraggingNode(null);
                    return;
                  }
                  const fromIdx = siblingChapterNodes.findIndex(
                    (n) => n.id === draggingNode.nodeId
                  );
                  const toIdx = siblingChapterNodes.findIndex((n) => n.id === chapNode.id);
                  setDraggingNode(null);
                  if (fromIdx < 0 || toIdx < 0) return;
                  const reordered = [...siblingChapterNodes];
                  const [moved] = reordered.splice(fromIdx, 1);
                  reordered.splice(toIdx, 0, moved);
                  void handleReorderNodes(
                    chapParentNode.id,
                    reordered.map((n) => n.id)
                  );
                }}
                onDragEnd={() => {
                  setDraggingNode(null);
                  setDragOverNodeId(null);
                }}
                style={{ "--stagger-index": idx } as CSSProperties}
                className={cn(
                  "inklore-stagger-item w-80 shrink-0 bg-[var(--bg-surface)] border rounded-2xl shadow-xs flex flex-col max-h-full overflow-hidden transition-colors",
                  chapNode && dragOverNodeId === chapNode.id
                    ? "border-[var(--action-primary)] ring-1 ring-[var(--action-primary)]/30"
                    : "border-[var(--border-decorative)]"
                )}
              >
                {/* Chapter Card Header */}
                <div className="p-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-sm text-[var(--text-primary)] min-w-0">
                      {canReorderChapterNode && (
                        <span
                          title="拖拽调整章节节点顺序"
                          className="text-[var(--text-muted)] cursor-grab active:cursor-grabbing shrink-0"
                          aria-hidden="true"
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>
                      )}
                      <span className="tabular-nums truncate">
                        第 {chapterNumber || idx + 1} 章 · {chap.title}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                      {totalWords.toLocaleString()} 字
                    </span>
                  </div>

                  {chapNode && (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="truncate">
                        {nodeSummaryText(chapNode) || "已关联章纲节点"}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {chapParentNode && (
                          <>
                            <button
                              type="button"
                              onClick={() => moveChapterNodeBy(-1)}
                              disabled={!canReorderChapterNode || chapNodeIndex <= 0}
                              aria-label={`前移章节 ${chap.title}`}
                              title="前移章节"
                              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveChapterNodeBy(1)}
                              disabled={
                                !canReorderChapterNode ||
                                chapNodeIndex >= siblingChapterNodes.length - 1
                              }
                              aria-label={`后移章节 ${chap.title}`}
                              title="后移章节"
                              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditNodeModal(chapNode)}
                          aria-label={`编辑章纲节点 ${chap.title}`}
                          title="编辑章纲节点"
                          className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--action-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Scene Cards container */}
                <div className="flex-1 overflow-y-auto p-3 space-y-3">
                  {chapScenes.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                      暂无细分场景
                    </div>
                  ) : (
                    chapScenes.map((scene, sceneIdx) => {
                      const sceneParentNode =
                        (scene.node_id
                          ? nodes.find((n) => n.id === scene.node_id)
                          : undefined) ?? chapNode;
                      const canReorderScenes =
                        Boolean(sceneParentNode) &&
                        !searchQuery.trim() &&
                        chapScenes.length > 1 &&
                        reorderingKey === null;

                      const moveSceneBy = (delta: -1 | 1) => {
                        if (!sceneParentNode) return;
                        const targetIdx = sceneIdx + delta;
                        if (targetIdx < 0 || targetIdx >= chapScenes.length) return;
                        const reordered = [...chapScenes];
                        const [moved] = reordered.splice(sceneIdx, 1);
                        reordered.splice(targetIdx, 0, moved);
                        void handleReorderScenes(
                          sceneParentNode.id,
                          reordered.map((s) => s.id)
                        );
                      };

                      return (
                        <div
                          key={scene.id}
                          draggable={canReorderScenes}
                          onDragStart={() => {
                            if (!canReorderScenes || !sceneParentNode) return;
                            setDraggingScene({
                              sceneId: scene.id,
                              parentNodeId: sceneParentNode.id,
                            });
                          }}
                          onDragOver={(e) => {
                            if (
                              !draggingScene ||
                              !sceneParentNode ||
                              draggingScene.parentNodeId !== sceneParentNode.id
                            ) {
                              return;
                            }
                            e.preventDefault();
                            setDragOverSceneId(scene.id);
                          }}
                          onDragLeave={() => {
                            if (dragOverSceneId === scene.id) setDragOverSceneId(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOverSceneId(null);
                            if (
                              !draggingScene ||
                              !sceneParentNode ||
                              draggingScene.parentNodeId !== sceneParentNode.id ||
                              draggingScene.sceneId === scene.id
                            ) {
                              setDraggingScene(null);
                              return;
                            }
                            const fromIdx = chapScenes.findIndex(
                              (s) => s.id === draggingScene.sceneId
                            );
                            const toIdx = chapScenes.findIndex((s) => s.id === scene.id);
                            setDraggingScene(null);
                            if (fromIdx < 0 || toIdx < 0) return;
                            const reordered = [...chapScenes];
                            const [moved] = reordered.splice(fromIdx, 1);
                            reordered.splice(toIdx, 0, moved);
                            void handleReorderScenes(
                              sceneParentNode.id,
                              reordered.map((s) => s.id)
                            );
                          }}
                          onDragEnd={() => {
                            setDraggingScene(null);
                            setDragOverSceneId(null);
                          }}
                          className={cn(
                            "inklore-card rounded-xl border bg-[var(--bg-paper)] p-3 transition-all space-y-2 group",
                            dragOverSceneId === scene.id
                              ? "border-[var(--action-primary)] ring-1 ring-[var(--action-primary)]/30"
                              : "border-[var(--border-decorative)]"
                          )}
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <div className="flex items-center gap-1 min-w-0 flex-1">
                              {canReorderScenes && (
                                <span
                                  title="拖拽调整场景顺序"
                                  className="text-[var(--text-muted)] cursor-grab active:cursor-grabbing shrink-0"
                                  aria-hidden="true"
                                >
                                  <GripVertical className="w-3.5 h-3.5" />
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpenChapter && onOpenChapter(chap.id)}
                                className="min-w-0 flex-1 text-left text-xs font-semibold text-[var(--text-primary)] group-hover:text-[var(--action-primary)] transition-colors truncate cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded"
                              >
                                {scene.title}
                              </button>
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => moveSceneBy(-1)}
                                disabled={!canReorderScenes || sceneIdx === 0}
                                aria-label={`上移场景 ${scene.title}`}
                                title={
                                  sceneParentNode
                                    ? "上移场景"
                                    : "当前章节未绑定大纲节点，暂不支持排序"
                                }
                                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveSceneBy(1)}
                                disabled={!canReorderScenes || sceneIdx === chapScenes.length - 1}
                                aria-label={`下移场景 ${scene.title}`}
                                title={
                                  sceneParentNode
                                    ? "下移场景"
                                    : "当前章节未绑定大纲节点，暂不支持排序"
                                }
                                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditSceneModal(scene)}
                                aria-label={`编辑场景 ${scene.title}`}
                                title="编辑场景"
                                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--action-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingScene(scene)}
                                aria-label={`删除场景 ${scene.title}`}
                                title="删除场景"
                                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onOpenChapter && onOpenChapter(chap.id)}
                            className="w-full text-left cursor-pointer block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded"
                          >
                            <p className="text-xs text-[var(--text-secondary)] line-clamp-3 leading-relaxed">
                              {scene.summary || "暂无场景描述"}
                            </p>
                          </button>

                          <div className="pt-1 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                            {scene.beats ? (
                              <span className="flex items-center gap-1 text-[var(--action-primary)] min-w-0">
                                <Sparkles className="w-3 h-3 shrink-0" />
                                <span className="truncate">{scene.beats}</span>
                              </span>
                            ) : (
                              <span>{scene.status === "written" ? "已撰写" : "待撰写"}</span>
                            )}
                            <span className="font-mono tabular-nums shrink-0">
                              {scene.word_count || 0} 字
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setActiveChapterForScene(chap.id);
                      setCreateSceneModalOpen(true);
                    }}
                    className="w-full min-h-[38px] py-2 border border-dashed border-[var(--border-decorative)] rounded-xl text-xs text-[var(--text-muted)] hover:text-[var(--action-primary)] hover:border-[var(--action-primary)] transition-colors flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加场景</span>
                  </button>
                </div>
              </div>
            );
          })
        )}

        {/* Add Chapter Card placeholder */}
        {!loading && chapters.length > 0 && (
          <button
            type="button"
            onClick={() => setCreateChapterModalOpen(true)}
            className="w-80 shrink-0 h-40 border-2 border-dashed border-[var(--border-decorative)] rounded-2xl flex flex-col items-center justify-center text-[var(--text-muted)] hover:text-[var(--action-primary)] hover:border-[var(--action-primary)] transition-all gap-2 cursor-pointer"
          >
            <Plus className="w-6 h-6" />
            <span className="text-sm font-medium">添加新章节卡片</span>
          </button>
        )}
      </div>
      )}

      {/* New Chapter Modal */}
      <Modal
        open={createChapterModalOpen}
        onClose={closeChapterModal}
        dirty={newChapterTitle.trim().length > 0}
        title="添加章节规划"
        footer={
          <>
            <Button variant="ghost" onClick={closeChapterModal} disabled={creatingChapter}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingChapter}
              disabled={!newChapterTitle.trim()}
              onClick={handleCreateChapter}
            >
              确认添加
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {chapterModalError != null && (
            <ErrorPresenter error={chapterModalError} variant="inline" />
          )}
          <label
            htmlFor="outline-new-chapter-title"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            章节标题
          </label>
          <Input
            id="outline-new-chapter-title"
            value={newChapterTitle}
            onChange={(e) => setNewChapterTitle(e.target.value)}
            placeholder="例如：万宝楼竞拍玄灵草..."
          />
        </div>
      </Modal>

      {/* New Scene Modal */}
      <Modal
        open={createSceneModalOpen}
        onClose={closeSceneModal}
        dirty={newSceneTitle.trim().length > 0 || newSceneSummary.trim().length > 0}
        title="添加细分场景"
        footer={
          <>
            <Button variant="ghost" onClick={closeSceneModal} disabled={creatingScene}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingScene}
              disabled={!newSceneTitle.trim()}
              onClick={handleCreateScene}
            >
              确认添加
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {sceneModalError != null && (
            <ErrorPresenter error={sceneModalError} variant="inline" />
          )}
          <div>
            <label
              htmlFor="outline-new-scene-title"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              场景标题
            </label>
            <Input
              id="outline-new-scene-title"
              value={newSceneTitle}
              onChange={(e) => setNewSceneTitle(e.target.value)}
              placeholder="例如：绝壁遇伏..."
            />
          </div>
          <div>
            <label
              htmlFor="outline-new-scene-summary"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              核心剧情走向 / 事件概括
            </label>
            <Textarea
              id="outline-new-scene-summary"
              value={newSceneSummary}
              onChange={(e) => setNewSceneSummary(e.target.value)}
              rows={4}
              placeholder="本场景发生什么事件？有哪些人物登场？"
            />
          </div>
        </div>
      </Modal>
      {/* Edit Scene Modal */}
      <Modal
        open={Boolean(editingScene)}
        onClose={closeEditSceneModal}
        dirty={Boolean(
          editingScene &&
            (editSceneTitle !== editingScene.title ||
              editSceneSummary !== (editingScene.summary || "") ||
              editSceneStatus !== (editingScene.status ?? "planned"))
        )}
        title="编辑场景卡片"
        footer={
          <>
            <Button variant="ghost" onClick={closeEditSceneModal} disabled={savingSceneEdit}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingSceneEdit}
              disabled={!editSceneTitle.trim()}
              onClick={handleUpdateScene}
            >
              保存修改
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {editSceneError != null && <ErrorPresenter error={editSceneError} variant="inline" />}
          <div>
            <label
              htmlFor="outline-edit-scene-title"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              场景标题
            </label>
            <Input
              id="outline-edit-scene-title"
              value={editSceneTitle}
              onChange={(e) => setEditSceneTitle(e.target.value)}
              placeholder="输入场景标题..."
            />
          </div>
          <div>
            <label
              htmlFor="outline-edit-scene-summary"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              核心剧情走向 / 事件概括
            </label>
            <Textarea
              id="outline-edit-scene-summary"
              value={editSceneSummary}
              onChange={(e) => setEditSceneSummary(e.target.value)}
              rows={4}
              placeholder="描述场景核心冲突与关键事件..."
            />
          </div>
          <div>
            <span className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              场景状态
            </span>
            <div className="flex items-center gap-2">
              {(
                [
                  { value: "planned", label: "待撰写" },
                  { value: "written", label: "已撰写" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setEditSceneStatus(option.value)}
                  className={cn(
                    "px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                    editSceneStatus === option.value
                      ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)] text-[var(--action-primary)]"
                      : "bg-[var(--bg-paper)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* Edit Outline Node Modal */}
      <Modal
        open={Boolean(editingNode)}
        onClose={closeEditNodeModal}
        dirty={Boolean(
          editingNode &&
            (editNodeTitle !== editingNode.title ||
              editNodeSummary !== nodeSummaryText(editingNode) ||
              editNodeStatus !== (editingNode.status ?? "draft"))
        )}
        title="编辑大纲节点"
        footer={
          <>
            <Button variant="ghost" onClick={closeEditNodeModal} disabled={savingNodeEdit}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingNodeEdit}
              disabled={!editNodeTitle.trim()}
              onClick={handleUpdateNode}
            >
              保存节点
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {editNodeError != null && <ErrorPresenter error={editNodeError} variant="inline" />}
          <div>
            <label
              htmlFor="outline-edit-node-title"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              节点标题
            </label>
            <Input
              id="outline-edit-node-title"
              value={editNodeTitle}
              onChange={(e) => setEditNodeTitle(e.target.value)}
              placeholder="输入大纲节点标题..."
            />
          </div>
          <div>
            <label
              htmlFor="outline-edit-node-summary"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              节点剧情梗概
            </label>
            <Textarea
              id="outline-edit-node-summary"
              value={editNodeSummary}
              onChange={(e) => setEditNodeSummary(e.target.value)}
              rows={4}
              placeholder="概述该层级节点的核心脉络..."
            />
          </div>
          <div>
            <span className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              节点状态
            </span>
            <div className="flex items-center gap-2">
              {(
                [
                  { value: "draft", label: "规划中" },
                  { value: "ready", label: "已定稿" },
                  { value: "archived", label: "已归档" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setEditNodeStatus(option.value)}
                  className={cn(
                    "px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                    editNodeStatus === option.value
                      ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)] text-[var(--action-primary)]"
                      : "bg-[var(--bg-paper)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* Delete Scene ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(deletingScene)}
        onClose={() => {
          if (!deletingScenePending) setDeletingScene(null);
        }}
        onConfirm={handleDeleteScene}
        variant="danger"
        loading={deletingScenePending}
        title="确认删除场景卡片"
        description={
          deletingScene
            ? `确定要删除场景「${deletingScene.title}」吗？此操作将从当前章节大纲中移除该场景规划。`
            : undefined
        }
        confirmText="确认删除"
        cancelText="取消"
      />
    </div>
  );
}
