import React, { useMemo, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Bookmark,
  ChevronRight,
  Clapperboard,
  GitCommitHorizontal,
  Layers,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  Input,
  Modal,
  SegmentedControl,
  Textarea,
  cn,
  useToast,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";
import {
  Chapter,
  Character,
  LoreEntry,
  Novel,
  OutlineBeat,
  OutlineBeatType,
  OutlineClue,
  OutlineClueStatus,
  OutlineHookType,
  OutlineNode,
  Scene,
  Volume,
} from "@inklore/contracts";
import { isCenterSelectionActive, type CenterWorkspaceSelection } from "./workspaceSelection";

export type OutlineSubTab = "nodes" | "beats" | "scenes" | "clues";

export interface SidebarOutlineTabProps {
  effectiveNovelId: string;
  novel: Novel | null;
  volumes: Volume[];
  chapters: Chapter[];
  characters: Character[];
  lore: LoreEntry[];
  nodes: OutlineNode[];
  beats: OutlineBeat[];
  scenes: Scene[];
  clues: OutlineClue[];
  loading: boolean;
  searchQuery: string;
  centerSelection?: CenterWorkspaceSelection;
  onSelectCenter?: (selection: CenterWorkspaceSelection) => void;
  onNodesChange: React.Dispatch<React.SetStateAction<OutlineNode[]>>;
  onBeatsChange: React.Dispatch<React.SetStateAction<OutlineBeat[]>>;
  onScenesChange: React.Dispatch<React.SetStateAction<Scene[]>>;
  onCluesChange: React.Dispatch<React.SetStateAction<OutlineClue[]>>;
}

const BEAT_TYPE_OPTIONS: Array<{ value: OutlineBeatType; label: string }> = [
  { value: "setup", label: "铺垫 (setup)" },
  { value: "conflict", label: "冲突 (conflict)" },
  { value: "turn", label: "转折 (turn)" },
  { value: "climax", label: "高潮 (climax)" },
  { value: "resolution", label: "收束 (resolution)" },
];

const HOOK_TYPE_OPTIONS: Array<{ value: OutlineHookType; label: string }> = [
  { value: "none", label: "无钩子" },
  { value: "danger", label: "危机悬念" },
  { value: "revelation", label: "真相揭秘" },
  { value: "emotion", label: "情绪张力" },
];

const CLUE_STATUS_LABELS: Record<string, string> = {
  planned: "规划中",
  planted: "已埋设",
  developing: "推进中",
  revealed: "已揭示",
  closed: "已回收",
  abandoned: "已废弃",
};

const CLUE_TRANSITIONS: Record<string, Array<{ value: Exclude<OutlineClueStatus, "planned">; label: string }>> = {
  planned: [
    { value: "planted", label: "埋设伏笔 (planted)" },
    { value: "abandoned", label: "废弃 (abandoned)" },
  ],
  planted: [
    { value: "developing", label: "推进发展 (developing)" },
    { value: "revealed", label: "揭示真相 (revealed)" },
    { value: "abandoned", label: "废弃 (abandoned)" },
  ],
  developing: [
    { value: "developing", label: "继续推进 (developing)" },
    { value: "revealed", label: "揭示真相 (revealed)" },
    { value: "abandoned", label: "废弃 (abandoned)" },
  ],
  revealed: [
    { value: "closed", label: "完成回收 (closed)" },
    { value: "abandoned", label: "废弃 (abandoned)" },
  ],
};

function levelLabel(level: string): string {
  switch (level) {
    case "master":
    case "novel":
      return "总纲";
    case "volume":
      return "卷纲";
    case "chapter":
      return "章纲";
    default:
      return level;
  }
}

export function SidebarOutlineTab({
  effectiveNovelId,
  novel,
  volumes,
  chapters,
  characters,
  lore,
  nodes,
  beats,
  scenes,
  clues,
  loading,
  searchQuery,
  centerSelection,
  onSelectCenter,
  onNodesChange,
  onBeatsChange,
  onScenesChange,
  onCluesChange,
}: SidebarOutlineTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds } = useWorkspaceSync();

  const [subTab, setSubTab] = useState<OutlineSubTab>("nodes");

  // Node Modal State
  const [nodeModalOpen, setNodeModalOpen] = useState(false);
  const [editingNode, setEditingNode] = useState<OutlineNode | null>(null);
  const [nodeLevel, setNodeLevel] = useState<"master" | "volume" | "chapter">("chapter");
  const [nodeTargetId, setNodeTargetId] = useState("");
  const [nodeTitle, setNodeTitle] = useState("");
  const [nodeSummary, setNodeSummary] = useState("");
  const [nodeStatus, setNodeStatus] = useState<"draft" | "ready" | "archived">("draft");
  const [savingNode, setSavingNode] = useState(false);
  const [deletingNode, setDeletingNode] = useState<OutlineNode | null>(null);
  const [nodeDeleting, setNodeDeleting] = useState(false);
  const [reorderingNodeId, setReorderingNodeId] = useState<string | null>(null);

  // Beat Modal State
  const [beatModalOpen, setBeatModalOpen] = useState(false);
  const [editingBeat, setEditingBeat] = useState<OutlineBeat | null>(null);
  const [beatChapterId, setBeatChapterId] = useState("");
  const [beatTitle, setBeatTitle] = useState("");
  const [beatDesc, setBeatDesc] = useState("");
  const [beatType, setBeatType] = useState<OutlineBeatType>("setup");
  const [hookType, setHookType] = useState<OutlineHookType>("none");
  const [beatTension, setBeatTension] = useState("50");
  const [beatWords, setBeatWords] = useState("800");
  const [beatStatus, setBeatStatus] = useState<"planned" | "written">("planned");
  const [savingBeat, setSavingBeat] = useState(false);
  const [deletingBeat, setDeletingBeat] = useState<OutlineBeat | null>(null);
  const [beatDeleting, setBeatDeleting] = useState(false);

  // Scene Modal State
  const [sceneModalOpen, setSceneModalOpen] = useState(false);
  const [editingScene, setEditingScene] = useState<Scene | null>(null);
  const [sceneChapterId, setSceneChapterId] = useState("");
  const [sceneTitle, setSceneTitle] = useState("");
  const [sceneSummary, setSceneSummary] = useState("");
  const [scenePovId, setScenePovId] = useState("");
  const [sceneLocId, setSceneLocId] = useState("");
  const [sceneStatus, setSceneStatus] = useState<"planned" | "written">("planned");
  const [savingScene, setSavingScene] = useState(false);
  const [deletingScene, setDeletingScene] = useState<Scene | null>(null);
  const [sceneDeleting, setSceneDeleting] = useState(false);

  // Clue Modal State
  const [clueModalOpen, setClueModalOpen] = useState(false);
  const [editingClue, setEditingClue] = useState<OutlineClue | null>(null);
  const [clueTitle, setClueTitle] = useState("");
  const [clueDesc, setClueDesc] = useState("");
  const [clueRevealChapterId, setClueRevealChapterId] = useState("");
  const [savingClue, setSavingClue] = useState(false);
  const [deletingClue, setDeletingClue] = useState<OutlineClue | null>(null);
  const [clueDeleting, setClueDeleting] = useState(false);

  // Clue Transition Modal State
  const [transitioningClue, setTransitioningClue] = useState<OutlineClue | null>(null);
  const [transitionStatus, setTransitionStatus] = useState<Exclude<OutlineClueStatus, "planned">>("planted");
  const [transitionChapterId, setTransitionChapterId] = useState("");
  const [transitionReason, setTransitionReason] = useState("");
  const [savingTransition, setSavingTransition] = useState(false);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const nodeById = useMemo(() => {
    const map = new Map<string, OutlineNode>();
    for (const n of nodes) map.set(n.id, n);
    return map;
  }, [nodes]);

  const chapterById = useMemo(() => {
    const map = new Map<string, Chapter>();
    for (const c of chapters) map.set(c.id, c);
    return map;
  }, [chapters]);

  const entityNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of characters) map.set(c.id, c.name);
    for (const l of lore) map.set(l.id, l.title);
    return map;
  }, [characters, lore]);

  const resolveChapterNameFromNodeId = (nodeId: string | null | undefined): string => {
    if (!nodeId) return "未绑定";
    const node = nodeById.get(nodeId);
    if (!node) return "未知节点";
    if (node.target_id && chapterById.has(node.target_id)) {
      return chapterById.get(node.target_id)!.title;
    }
    return node.title;
  };

  // --- Ensure Backend Hierarchy (master -> volume -> chapter) ---
  const ensureMasterNode = async (workingNodes: OutlineNode[]): Promise<{ node: OutlineNode; list: OutlineNode[] }> => {
    const existing = workingNodes.find((n) => n.level === "master" || n.level === "novel");
    if (existing) return { node: existing, list: workingNodes };
    const created = await api.outline.createNode(effectiveNovelId, {
      parent_id: null,
      level: "master",
      target_id: effectiveNovelId,
      title: novel?.title ? `${novel.title} · 总纲` : "全书总纲",
      summary: novel?.summary || "",
    });
    const next = [...workingNodes, created];
    onNodesChange(next);
    return { node: created, list: next };
  };

  const ensureVolumeNode = async (
    volumeId: string,
    workingNodes: OutlineNode[]
  ): Promise<{ node: OutlineNode; list: OutlineNode[] }> => {
    const existing = workingNodes.find((n) => n.level === "volume" && n.target_id === volumeId);
    if (existing) return { node: existing, list: workingNodes };
    const masterRes = await ensureMasterNode(workingNodes);
    const vol = volumes.find((v) => v.id === volumeId);
    const created = await api.outline.createNode(effectiveNovelId, {
      parent_id: masterRes.node.id,
      level: "volume",
      target_id: volumeId,
      title: vol?.title || "卷纲",
      summary: vol?.summary || "",
    });
    const next = [...masterRes.list, created];
    onNodesChange(next);
    return { node: created, list: next };
  };

  const ensureChapterNode = async (
    chapterId: string,
    workingNodes: OutlineNode[]
  ): Promise<{ node: OutlineNode; list: OutlineNode[] }> => {
    const existing = workingNodes.find((n) => n.level === "chapter" && n.target_id === chapterId);
    if (existing) return { node: existing, list: workingNodes };
    const chap = chapters.find((c) => c.id === chapterId);
    if (!chap) {
      throw new Error("未找到对应章节，请先创建章节");
    }
    const volId = chap.volume_id || volumes[0]?.id;
    if (!volId) {
      throw new Error("章节未归属分卷，请先在目录中添加分卷");
    }
    const volRes = await ensureVolumeNode(volId, workingNodes);
    const created = await api.outline.createNode(effectiveNovelId, {
      parent_id: volRes.node.id,
      level: "chapter",
      target_id: chap.id,
      title: chap.title,
      summary: chap.outline_summary || "",
    });
    const next = [...volRes.list, created];
    onNodesChange(next);
    return { node: created, list: next };
  };

  const handleReorderNode = async (node: OutlineNode, direction: -1 | 1) => {
    if (!node.parent_id || reorderingNodeId) return;
    const parentNode = nodeById.get(node.parent_id);
    if (!parentNode) return;
    const siblings = sortedNodes.filter(
      (n) => n.parent_id === node.parent_id && n.level === node.level
    );
    const currentIndex = siblings.findIndex((n) => n.id === node.id);
    const targetIndex = currentIndex + direction;
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= siblings.length) return;

    const reordered = [...siblings];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    const orderedIds = reordered.map((n) => n.id);
    const rank = new Map(orderedIds.map((id, idx) => [id, idx]));

    const prevNodes = nodes;
    const nextNodes = nodes.map((item) => {
      const nextPos = rank.get(item.id);
      if (nextPos === undefined) return item;
      return { ...item, position: nextPos, order_index: nextPos + 1 };
    });
    onNodesChange(nextNodes);
    setReorderingNodeId(node.id);
    try {
      const result = await api.outline.reorder(parentNode.id, {
        expected_revision: parentNode.revision,
        resource: "nodes",
        ordered_ids: orderedIds,
      });
      if (result?.parent) {
        const updatedParent = result.parent;
        onNodesChange((current) =>
          current.map((item) =>
            item.id === updatedParent.id ? { ...item, ...updatedParent } : item
          )
        );
      }
      toast.success(t("outline.toast.nodesReordered"));
    } catch (err) {
      onNodesChange(prevNodes);
      reportSafeDiagnostic("creator.sidebar_reorder_outline_nodes_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setReorderingNodeId(null);
    }
  };

  // --- Filtered lists ---
  const sortedNodes = useMemo(() => {
    const orderWeight = (lvl: string) => (lvl === "master" || lvl === "novel" ? 0 : lvl === "volume" ? 1 : 2);
    return nodes.toSorted((a, b) => {
      const lw = orderWeight(a.level) - orderWeight(b.level);
      if (lw !== 0) return lw;
      return (a.position ?? a.order_index ?? 0) - (b.position ?? b.order_index ?? 0);
    });
  }, [nodes]);

  const filteredNodes = useMemo(() => {
    if (!normalizedQuery) return sortedNodes;
    return sortedNodes.filter(
      (n) =>
        n.title.toLowerCase().includes(normalizedQuery) ||
        (n.summary || n.synopsis || "").toLowerCase().includes(normalizedQuery)
    );
  }, [sortedNodes, normalizedQuery]);

  const filteredBeats = useMemo(() => {
    const ordered = beats.toSorted((a, b) => a.position - b.position);
    if (!normalizedQuery) return ordered;
    return ordered.filter(
      (b) =>
        b.title.toLowerCase().includes(normalizedQuery) ||
        b.description.toLowerCase().includes(normalizedQuery)
    );
  }, [beats, normalizedQuery]);

  const filteredScenes = useMemo(() => {
    const ordered = scenes.toSorted((a, b) => (a.position ?? a.order_index ?? 0) - (b.position ?? b.order_index ?? 0));
    if (!normalizedQuery) return ordered;
    return ordered.filter(
      (s) =>
        s.title.toLowerCase().includes(normalizedQuery) ||
        (s.summary || "").toLowerCase().includes(normalizedQuery)
    );
  }, [scenes, normalizedQuery]);

  const filteredClues = useMemo(() => {
    if (!normalizedQuery) return clues;
    return clues.filter(
      (c) =>
        c.title.toLowerCase().includes(normalizedQuery) ||
        c.description.toLowerCase().includes(normalizedQuery)
    );
  }, [clues, normalizedQuery]);

  // --- Node CRUD ---
  const hasMasterNode = nodes.some((n) => n.level === "master" || n.level === "novel");
  const unboundVolumes = volumes.filter((v) => !nodes.some((n) => n.level === "volume" && n.target_id === v.id));
  const unboundChapters = chapters.filter((c) => !nodes.some((n) => n.level === "chapter" && n.target_id === c.id));

  const openCreateNode = () => {
    setEditingNode(null);
    if (!hasMasterNode) {
      setNodeLevel("master");
      setNodeTargetId(effectiveNovelId);
      setNodeTitle(novel?.title ? `${novel.title} · 总纲` : "全书总纲");
      setNodeSummary(novel?.summary || "");
    } else if (unboundChapters.length > 0) {
      setNodeLevel("chapter");
      setNodeTargetId(unboundChapters[0].id);
      setNodeTitle(unboundChapters[0].title);
      setNodeSummary(unboundChapters[0].outline_summary || "");
    } else if (unboundVolumes.length > 0) {
      setNodeLevel("volume");
      setNodeTargetId(unboundVolumes[0].id);
      setNodeTitle(unboundVolumes[0].title);
      setNodeSummary(unboundVolumes[0].summary || "");
    } else {
      toast.info("当前所有分卷与章节均已有对应大纲节点");
      return;
    }
    setNodeModalOpen(true);
  };

  const openEditNode = (node: OutlineNode) => {
    setEditingNode(node);
    setNodeTitle(node.title);
    setNodeSummary(node.summary ?? node.synopsis ?? "");
    setNodeStatus((node.status as "draft" | "ready" | "archived") || "draft");
    setNodeModalOpen(true);
  };

  const handleSaveNode = async () => {
    if (!effectiveNovelId || !nodeTitle.trim()) return;
    setSavingNode(true);
    try {
      if (editingNode) {
        const updated = await api.outline.updateNode(editingNode.id, {
          expected_revision: editingNode.revision,
          title: nodeTitle.trim(),
          summary: nodeSummary.trim(),
          status: nodeStatus,
        });
        onNodesChange((prev) => prev.map((n) => (n.id === updated.id ? (updated as OutlineNode) : n)));
        toast.success(`已更新节点：${updated.title}`);
      } else {
        let working = [...nodes];
        let parentId: string | null = null;
        let targetId = nodeTargetId;
        if (nodeLevel === "master") {
          targetId = effectiveNovelId;
        } else if (nodeLevel === "volume") {
          const masterRes = await ensureMasterNode(working);
          working = masterRes.list;
          parentId = masterRes.node.id;
        } else if (nodeLevel === "chapter") {
          const chap = chapters.find((c) => c.id === nodeTargetId);
          const volId = chap?.volume_id || volumes[0]?.id;
          if (!volId) throw new Error("请先在目录创建分卷");
          const volRes = await ensureVolumeNode(volId, working);
          working = volRes.list;
          parentId = volRes.node.id;
        }
        const created = await api.outline.createNode(effectiveNovelId, {
          parent_id: parentId,
          level: nodeLevel,
          target_id: targetId,
          title: nodeTitle.trim(),
          summary: nodeSummary.trim(),
        });
        onNodesChange([...working, created]);
        toast.success(`已创建节点：${created.title}`);
      }
      setNodeModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_node_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingNode(false);
    }
  };

  const handleDeleteNode = async () => {
    if (!deletingNode) return;
    setNodeDeleting(true);
    try {
      await api.outline.deleteNode(deletingNode.id, deletingNode.revision);
      const removedId = deletingNode.id;
      onNodesChange((prev) => prev.filter((n) => n.id !== removedId));
      onBeatsChange((prev) => prev.filter((b) => b.node_id !== removedId));
      onScenesChange((prev) => prev.filter((s) => s.node_id !== removedId));
      if (isCenterSelectionActive(centerSelection, "outline_node", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingNode(null);
      toast.success("大纲节点已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_node_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setNodeDeleting(false);
    }
  };

  // --- Beat CRUD ---
  const openCreateBeat = () => {
    if (chapters.length === 0) {
      toast.info("请先在「目录」中至少创建一章，再添加节拍");
      return;
    }
    setEditingBeat(null);
    setBeatChapterId(chapters[0].id);
    setBeatTitle("");
    setBeatDesc("");
    setBeatType("setup");
    setHookType("none");
    setBeatTension("50");
    setBeatWords("800");
    setBeatStatus("planned");
    setBeatModalOpen(true);
  };

  const openEditBeat = (beat: OutlineBeat) => {
    setEditingBeat(beat);
    setBeatTitle(beat.title);
    setBeatDesc(beat.description);
    setBeatType((beat.beat_type as OutlineBeatType) || "setup");
    setHookType((beat.hook_type as OutlineHookType) || "none");
    setBeatTension(String(beat.tension));
    setBeatWords(String(beat.expected_words));
    setBeatStatus(beat.status === "written" ? "written" : "planned");
    setBeatModalOpen(true);
  };

  const handleSaveBeat = async () => {
    if (!effectiveNovelId || !beatTitle.trim()) return;
    const tension = Math.max(0, Math.min(100, Math.round(Number(beatTension) || 0)));
    const expectedWords = Math.max(0, Math.min(200000, Math.round(Number(beatWords) || 0)));
    setSavingBeat(true);
    try {
      if (editingBeat) {
        const updated = await api.outline.updateBeat(editingBeat.id, {
          expected_revision: editingBeat.revision,
          node_id: editingBeat.node_id,
          title: beatTitle.trim(),
          description: beatDesc.trim(),
          beat_type: beatType,
          hook_type: hookType,
          tension,
          expected_words: expectedWords,
          status: beatStatus,
        });
        onBeatsChange((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
        toast.success(`已更新节拍：${updated.title}`);
      } else {
        const chapNodeRes = await ensureChapterNode(beatChapterId, [...nodes]);
        const created = await api.outline.createBeat(effectiveNovelId, {
          node_id: chapNodeRes.node.id,
          title: beatTitle.trim(),
          description: beatDesc.trim(),
          beat_type: beatType,
          hook_type: hookType,
          tension,
          expected_words: expectedWords,
        });
        onBeatsChange((prev) => [...prev, created]);
        toast.success(`已创建节拍：${created.title}`);
      }
      setBeatModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_beat_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingBeat(false);
    }
  };

  const handleDeleteBeat = async () => {
    if (!deletingBeat) return;
    setBeatDeleting(true);
    try {
      const removedId = deletingBeat.id;
      await api.outline.deleteBeat(removedId, deletingBeat.revision);
      onBeatsChange((prev) => prev.filter((b) => b.id !== removedId));
      if (isCenterSelectionActive(centerSelection, "outline_beat", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingBeat(null);
      toast.success("节拍已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_beat_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setBeatDeleting(false);
    }
  };

  // --- Scene CRUD ---
  const openCreateScene = () => {
    if (chapters.length === 0) {
      toast.info("请先在「目录」中至少创建一章，再添加场景");
      return;
    }
    setEditingScene(null);
    setSceneChapterId(chapters[0].id);
    setSceneTitle("");
    setSceneSummary("");
    setScenePovId("");
    setSceneLocId("");
    setSceneStatus("planned");
    setSceneModalOpen(true);
  };

  const openEditScene = (scene: Scene) => {
    setEditingScene(scene);
    setSceneTitle(scene.title);
    setSceneSummary(scene.summary || "");
    setScenePovId(scene.pov_entity_id || "");
    setSceneLocId(scene.location_entity_id || "");
    setSceneStatus(scene.status === "written" ? "written" : "planned");
    setSceneModalOpen(true);
  };

  const handleSaveScene = async () => {
    if (!effectiveNovelId || !sceneTitle.trim()) return;
    setSavingScene(true);
    try {
      if (editingScene) {
        const nodeId = editingScene.node_id;
        if (!nodeId) throw new Error("Missing scene node_id");
        const updated = await api.outline.updateScene(editingScene.id, {
          expected_revision: editingScene.revision ?? 1,
          node_id: nodeId,
          title: sceneTitle.trim(),
          summary: sceneSummary.trim(),
          pov_entity_id: scenePovId || null,
          location_entity_id: sceneLocId || null,
          source_revision: editingScene.source_revision ?? null,
          source_hash: editingScene.source_hash ?? null,
          start_offset: editingScene.start_offset ?? null,
          end_offset: editingScene.end_offset ?? null,
          status: sceneStatus,
        });
        onScenesChange((prev) =>
          prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s))
        );
        toast.success(`已更新场景：${updated.title}`);
      } else {
        const chapNodeRes = await ensureChapterNode(sceneChapterId, [...nodes]);
        const created = await api.outline.createScene(effectiveNovelId, {
          node_id: chapNodeRes.node.id,
          title: sceneTitle.trim(),
          summary: sceneSummary.trim(),
          pov_entity_id: scenePovId || null,
          location_entity_id: sceneLocId || null,
          source_revision: null,
          source_hash: null,
          start_offset: null,
          end_offset: null,
        });
        onScenesChange((prev) => [...prev, created]);
        toast.success(`已创建场景：${created.title}`);
      }
      setSceneModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_scene_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingScene(false);
    }
  };

  const handleDeleteScene = async () => {
    if (!deletingScene) return;
    setSceneDeleting(true);
    try {
      const removedId = deletingScene.id;
      await api.outline.deleteScene(removedId, deletingScene.revision ?? 1);
      onScenesChange((prev) => prev.filter((s) => s.id !== removedId));
      if (isCenterSelectionActive(centerSelection, "scene", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingScene(null);
      toast.success("场景已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_scene_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSceneDeleting(false);
    }
  };

  // --- Clue CRUD & Transition ---
  const openCreateClue = () => {
    setEditingClue(null);
    setClueTitle("");
    setClueDesc("");
    setClueRevealChapterId("");
    setClueModalOpen(true);
  };

  const openEditClue = (clue: OutlineClue) => {
    setEditingClue(clue);
    setClueTitle(clue.title);
    setClueDesc(clue.description);
    const revealNode = clue.planned_reveal_node_id ? nodeById.get(clue.planned_reveal_node_id) : undefined;
    setClueRevealChapterId(revealNode?.target_id || "");
    setClueModalOpen(true);
  };

  const handleSaveClue = async () => {
    if (!effectiveNovelId || !clueTitle.trim()) return;
    setSavingClue(true);
    try {
      let working = [...nodes];
      const masterRes = await ensureMasterNode(working);
      working = masterRes.list;

      let revealNodeId: string | null = null;
      if (clueRevealChapterId) {
        const chapNodeRes = await ensureChapterNode(clueRevealChapterId, working);
        revealNodeId = chapNodeRes.node.id;
      }

      if (editingClue) {
        const updated = await api.outline.updateClue(editingClue.id, {
          expected_revision: editingClue.revision,
          title: clueTitle.trim(),
          description: clueDesc.trim(),
          planned_reveal_node_id: revealNodeId,
        });
        onCluesChange((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        toast.success(`已更新伏笔：${updated.title}`);
      } else {
        const created = await api.outline.createClue(effectiveNovelId, {
          title: clueTitle.trim(),
          description: clueDesc.trim(),
          planned_reveal_node_id: revealNodeId,
        });
        onCluesChange((prev) => [...prev, created]);
        toast.success(`已创建伏笔：${created.title}`);
      }
      setClueModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_clue_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingClue(false);
    }
  };

  const openTransitionClue = (clue: OutlineClue) => {
    const opts = CLUE_TRANSITIONS[clue.status] || [];
    if (opts.length === 0) return;
    setTransitioningClue(clue);
    setTransitionStatus(opts[0].value);
    setTransitionChapterId(chapters[0]?.id || "");
    setTransitionReason("");
  };

  const handleConfirmTransition = async () => {
    if (!transitioningClue) return;
    setSavingTransition(true);
    try {
      let nodeId: string | null = null;
      if (transitionStatus !== "abandoned") {
        if (!transitionChapterId) throw new Error("请选择关联章节");
        const chapNodeRes = await ensureChapterNode(transitionChapterId, [...nodes]);
        nodeId = chapNodeRes.node.id;
      }
      const updated = await api.outline.transitionClue(transitioningClue.id, {
        expected_revision: transitioningClue.revision,
        to_status: transitionStatus,
        node_id: nodeId,
        reason: transitionReason.trim() || null,
      });
      onCluesChange((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setTransitioningClue(null);
      toast.success(`伏笔状态已更新为「${CLUE_STATUS_LABELS[updated.status] || updated.status}」`);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_transition_clue_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingTransition(false);
    }
  };

  const handleDeleteClue = async () => {
    if (!deletingClue) return;
    setClueDeleting(true);
    try {
      const removedId = deletingClue.id;
      await api.outline.deleteClue(removedId, deletingClue.revision);
      onCluesChange((prev) => prev.filter((c) => c.id !== removedId));
      if (isCenterSelectionActive(centerSelection, "clue", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingClue(null);
      toast.success("伏笔已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_clue_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setClueDeleting(false);
    }
  };

  const locationOptions = useMemo(
    () => lore.filter((l) => l.category === "place" || l.category === "geography" || l.category === "faction"),
    [lore]
  );

  return (
    <div className="space-y-2.5">
      <SegmentedControl
        size="sm"
        fullWidth
        ariaLabel="章纲数据结构分类"
        value={subTab}
        onChange={setSubTab}
        options={[
          { value: "nodes", label: `节点 ${nodes.length}` },
          { value: "beats", label: `节拍 ${beats.length}` },
          { value: "scenes", label: `场景 ${scenes.length}` },
          { value: "clues", label: `伏笔 ${clues.length}` },
        ]}
      />

      <button
        type="button"
        onClick={() => onSelectCenter?.({ kind: "pacing_analysis" })}
        style={{
          background: isCenterSelectionActive(centerSelection, "pacing_analysis")
            ? "linear-gradient(135deg, color-mix(in srgb, var(--action-primary) 16%, var(--bg-paper)), color-mix(in srgb, var(--action-primary) 6%, var(--bg-surface)))"
            : "linear-gradient(135deg, color-mix(in srgb, var(--action-primary) 10%, var(--bg-paper)), var(--bg-surface))",
        }}
        className={cn(
          "group w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-all cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40",
          isCenterSelectionActive(centerSelection, "pacing_analysis")
            ? "border-[var(--action-primary)] shadow-xs"
            : "border-[var(--action-primary)]/28 hover:border-[var(--action-primary)]/70"
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/12 text-[var(--action-primary)] flex items-center justify-center shrink-0">
            <Activity className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
            节奏张力分析
          </span>
        </div>
        <ChevronRight
          className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:text-[var(--action-primary)] shrink-0 transition-transform group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      </button>

      {loading && nodes.length === 0 ? (
        <div className="p-4 text-center text-xs text-[var(--text-muted)]">{t("common.loading")}</div>
      ) : null}

      {/* 1. Outline Nodes */}
      {subTab === "nodes" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
              大纲树节点 ({filteredNodes.length})
            </span>
            <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateNode} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
              新增节点
            </Button>
          </div>
          {filteredNodes.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <Layers className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无大纲节点</p>
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredNodes.map((node) => {
                const isSelected = isCenterSelectionActive(centerSelection, "outline_node", node.id);
                const siblings =
                  !normalizedQuery && node.parent_id
                    ? sortedNodes.filter(
                        (item) => item.parent_id === node.parent_id && item.level === node.level
                      )
                    : [];
                const siblingIndex = siblings.findIndex((item) => item.id === node.id);
                const canReorder = siblings.length > 1 && siblingIndex >= 0;
                return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectCenter?.({ kind: "outline_node", id: node.id })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCenter?.({ kind: "outline_node", id: node.id });
                    }
                  }}
                  className={cn(
                    "group px-2 py-1.5 rounded-lg border space-y-0.5 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                    node.level === "volume" && "ml-2.5",
                    node.level === "chapter" && "ml-5",
                    isSelected
                      ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8 text-[var(--action-primary)]"
                      : "border-transparent hover:bg-[var(--bg-subtle)]/60"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Badge size="sm" variant={node.level === "master" ? "info" : "secondary"}>
                        {levelLabel(node.level)}
                      </Badge>
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {node.title}
                      </span>
                      {highlightedIds[node.id] && (
                        <span className="shrink-0 rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--action-primary)]">
                          {highlightedIds[node.id].action === "created" ? "AI 新建" : "AI 更新"}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      {canReorder && (
                        <>
                          <button
                            type="button"
                            disabled={siblingIndex === 0 || reorderingNodeId !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleReorderNode(node, -1);
                            }}
                            title="上移"
                            aria-label={`上移节点 ${node.title}`}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={siblingIndex === siblings.length - 1 || reorderingNodeId !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleReorderNode(node, 1);
                            }}
                            title="下移"
                            aria-label={`下移节点 ${node.title}`}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditNode(node);
                        }}
                        aria-label={`编辑节点 ${node.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingNode(node);
                        }}
                        aria-label={`删除节点 ${node.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  {(node.summary || node.synopsis) && (
                    <p className="text-[11px] text-[var(--text-secondary)] line-clamp-1 leading-relaxed">
                      {node.summary || node.synopsis}
                    </p>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. Beats */}
      {subTab === "beats" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
              剧情节拍 ({filteredBeats.length})
            </span>
            <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateBeat} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
              新增节拍
            </Button>
          </div>
          {filteredBeats.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <Activity className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无剧情节拍</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredBeats.map((beat) => {
                const isSelected = isCenterSelectionActive(centerSelection, "outline_beat", beat.id);
                return (
                <div
                  key={beat.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectCenter?.({ kind: "outline_beat", id: beat.id })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCenter?.({ kind: "outline_beat", id: beat.id });
                    }
                  }}
                  className={cn(
                    "group px-2 py-2 rounded-lg border space-y-1 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                    isSelected
                      ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8"
                      : "border-transparent hover:bg-[var(--bg-subtle)]/60"
                  )}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-semibold text-[var(--text-primary)] truncate">
                        {beat.title}
                      </div>
                      <div className="flex items-center gap-1 flex-wrap">
                        <Badge size="sm" variant="secondary">
                          {resolveChapterNameFromNodeId(beat.node_id)}
                        </Badge>
                        <Badge size="sm" variant="outline">
                          {beat.beat_type}
                        </Badge>
                        {beat.hook_type !== "none" && (
                          <Badge size="sm" variant="warning">
                            钩子: {beat.hook_type}
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditBeat(beat);
                        }}
                        aria-label={`编辑节拍 ${beat.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingBeat(beat);
                        }}
                        aria-label={`删除节拍 ${beat.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  {beat.description && (
                    <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                      {beat.description}
                    </p>
                  )}
                  <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] font-mono tabular-nums">
                    <span>张力 {beat.tension}/100 · {beat.expected_words}字</span>
                    {beat.status === "written" && <span>已成文</span>}
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 3. Scenes */}
      {subTab === "scenes" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
              场次规划 ({filteredScenes.length})
            </span>
            <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateScene} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
              新增场景
            </Button>
          </div>
          {filteredScenes.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <Clapperboard className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无场景卡片</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredScenes.map((scene) => {
                const isSelected = isCenterSelectionActive(centerSelection, "scene", scene.id);
                return (
                <div
                  key={scene.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectCenter?.({ kind: "scene", id: scene.id })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCenter?.({ kind: "scene", id: scene.id });
                    }
                  }}
                  className={cn(
                    "group px-2 py-2 rounded-lg border space-y-1 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                    isSelected
                      ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8"
                      : "border-transparent hover:bg-[var(--bg-subtle)]/60"
                  )}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-semibold text-[var(--text-primary)] truncate">
                        {scene.title}
                      </div>
                      <div className="flex items-center gap-1 flex-wrap">
                        <Badge size="sm" variant="secondary">
                          {resolveChapterNameFromNodeId(scene.node_id)}
                        </Badge>
                        {scene.pov_entity_id && (
                          <Badge size="sm" variant="outline">
                            POV: {entityNameMap.get(scene.pov_entity_id) || "角色"}
                          </Badge>
                        )}
                        {scene.location_entity_id && (
                          <Badge size="sm" variant="outline">
                            地: {entityNameMap.get(scene.location_entity_id) || "地点"}
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditScene(scene);
                        }}
                        aria-label={`编辑场景 ${scene.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingScene(scene);
                        }}
                        aria-label={`删除场景 ${scene.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  {scene.summary && (
                    <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                      {scene.summary}
                    </p>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 4. Clues */}
      {subTab === "clues" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
              伏笔账本 ({filteredClues.length})
            </span>
            <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateClue} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
              新增伏笔
            </Button>
          </div>
          {filteredClues.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <Bookmark className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无伏笔线索</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredClues.map((clue) => {
                const canTransition = Boolean(CLUE_TRANSITIONS[clue.status]?.length);
                const isSelected = isCenterSelectionActive(centerSelection, "clue", clue.id);
                return (
                  <div
                    key={clue.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => onSelectCenter?.({ kind: "clue", id: clue.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectCenter?.({ kind: "clue", id: clue.id });
                      }
                    }}
                    className={cn(
                      "group px-2 py-2 rounded-md border-l-2 space-y-1 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                      isSelected
                        ? "border-l-[var(--action-primary)] bg-[var(--action-primary)]/10"
                        : "border-l-transparent hover:bg-[var(--bg-subtle)]/65"
                    )}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-semibold text-[var(--text-primary)] truncate">
                          {clue.title}
                        </div>
                        <div className="flex items-center gap-1 flex-wrap">
                          <Badge
                            size="sm"
                            variant={
                              clue.status === "closed" || clue.status === "revealed"
                                ? "success"
                                : clue.status === "abandoned"
                                  ? "secondary"
                                  : "warning"
                            }
                          >
                            {CLUE_STATUS_LABELS[clue.status] || clue.status}
                          </Badge>
                          {clue.planned_reveal_node_id && (
                            <Badge size="sm" variant="outline">
                              预揭: {resolveChapterNameFromNodeId(clue.planned_reveal_node_id)}
                            </Badge>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        {canTransition && (
                          <button
                            type="button"
                            title="推进伏笔状态"
                            aria-label={`推进伏笔 ${clue.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openTransitionClue(clue);
                            }}
                            className="p-1 rounded text-[var(--action-primary)] hover:bg-[var(--bg-paper)] cursor-pointer"
                          >
                            <GitCommitHorizontal className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditClue(clue);
                          }}
                          aria-label={`编辑伏笔 ${clue.title}`}
                          className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeletingClue(clue);
                          }}
                          aria-label={`删除伏笔 ${clue.title}`}
                          className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    {clue.description && (
                      <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                        {clue.description}
                      </p>
                    )}
                    <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] font-mono tabular-nums">
                      <span>
                        {clue.planted_node_id
                          ? `埋设: ${resolveChapterNameFromNodeId(clue.planted_node_id)}`
                          : "待埋设"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Node Modal */}
      <Modal
        open={nodeModalOpen}
        onClose={() => {
          if (!savingNode) setNodeModalOpen(false);
        }}
        title={editingNode ? "编辑大纲节点" : "新建大纲节点"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingNode} onClick={() => setNodeModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingNode}
              disabled={!nodeTitle.trim()}
              onClick={handleSaveNode}
            >
              {editingNode ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {!editingNode && (
            <>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">节点层级</label>
                <select
                  value={nodeLevel}
                  onChange={(e) => {
                    const lvl = e.target.value as "master" | "volume" | "chapter";
                    setNodeLevel(lvl);
                    if (lvl === "master") setNodeTargetId(effectiveNovelId);
                    else if (lvl === "volume") setNodeTargetId(unboundVolumes[0]?.id || "");
                    else setNodeTargetId(unboundChapters[0]?.id || "");
                  }}
                  className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                >
                  {!hasMasterNode && <option value="master">全书总纲 (master)</option>}
                  {unboundVolumes.length > 0 && <option value="volume">分卷大纲 (volume)</option>}
                  {unboundChapters.length > 0 && <option value="chapter">章节大纲 (chapter)</option>}
                </select>
              </div>
              {nodeLevel === "volume" && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">绑定分卷</label>
                  <select
                    value={nodeTargetId}
                    onChange={(e) => {
                      setNodeTargetId(e.target.value);
                      const v = unboundVolumes.find((item) => item.id === e.target.value);
                      if (v) setNodeTitle(v.title);
                    }}
                    className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                  >
                    {unboundVolumes.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {nodeLevel === "chapter" && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">绑定章节</label>
                  <select
                    value={nodeTargetId}
                    onChange={(e) => {
                      setNodeTargetId(e.target.value);
                      const c = unboundChapters.find((item) => item.id === e.target.value);
                      if (c) setNodeTitle(c.title);
                    }}
                    className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                  >
                    {unboundChapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">节点标题 *</label>
            <Input value={nodeTitle} onChange={(e) => setNodeTitle(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">节点摘要</label>
            <Textarea rows={4} value={nodeSummary} onChange={(e) => setNodeSummary(e.target.value)} />
          </div>
          {editingNode && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">状态</label>
              <select
                value={nodeStatus}
                onChange={(e) => setNodeStatus(e.target.value as "draft" | "ready" | "archived")}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="draft">草稿 (draft)</option>
                <option value="ready">定稿就绪 (ready)</option>
                <option value="archived">已归档 (archived)</option>
              </select>
            </div>
          )}
        </div>
      </Modal>

      {/* Beat Modal */}
      <Modal
        open={beatModalOpen}
        onClose={() => {
          if (!savingBeat) setBeatModalOpen(false);
        }}
        title={editingBeat ? "编辑剧情节拍" : "新建剧情节拍"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingBeat} onClick={() => setBeatModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={savingBeat} disabled={!beatTitle.trim()} onClick={handleSaveBeat}>
              {editingBeat ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {!editingBeat && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">所属章节 *</label>
              <select
                value={beatChapterId}
                onChange={(e) => setBeatChapterId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">节拍标题 *</label>
            <Input value={beatTitle} onChange={(e) => setBeatTitle(e.target.value)} placeholder="如：茶馆遇袭，亮出底牌" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">节拍类型</label>
              <select
                value={beatType}
                onChange={(e) => setBeatType(e.target.value as OutlineBeatType)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {BEAT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">悬念钩子</label>
              <select
                value={hookType}
                onChange={(e) => setHookType(e.target.value as OutlineHookType)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {HOOK_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">情绪张力 (0-100)</label>
              <Input type="number" min={0} max={100} value={beatTension} onChange={(e) => setBeatTension(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">预期字数</label>
              <Input type="number" min={0} max={200000} value={beatWords} onChange={(e) => setBeatWords(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">节拍细纲描述</label>
            <Textarea rows={3} value={beatDesc} onChange={(e) => setBeatDesc(e.target.value)} />
          </div>
          {editingBeat && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">完成状态</label>
              <select
                value={beatStatus}
                onChange={(e) => setBeatStatus(e.target.value as "planned" | "written")}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="planned">待写 (planned)</option>
                <option value="written">已写 (written)</option>
              </select>
            </div>
          )}
        </div>
      </Modal>

      {/* Scene Modal */}
      <Modal
        open={sceneModalOpen}
        onClose={() => {
          if (!savingScene) setSceneModalOpen(false);
        }}
        title={editingScene ? "编辑场景卡片" : "新建场景卡片"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingScene} onClick={() => setSceneModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={savingScene} disabled={!sceneTitle.trim()} onClick={handleSaveScene}>
              {editingScene ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {!editingScene && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">所属章节 *</label>
              <select
                value={sceneChapterId}
                onChange={(e) => setSceneChapterId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">场景标题 *</label>
            <Input value={sceneTitle} onChange={(e) => setSceneTitle(e.target.value)} placeholder="如：雨夜城隍庙对峙" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">视角人物 (POV)</label>
              <select
                value={scenePovId}
                onChange={(e) => setScenePovId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="">不限定</option>
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">场景地点词条</label>
              <select
                value={sceneLocId}
                onChange={(e) => setSceneLocId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="">不限定</option>
                {(locationOptions.length > 0 ? locationOptions : lore).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">场景概要</label>
            <Textarea rows={3} value={sceneSummary} onChange={(e) => setSceneSummary(e.target.value)} />
          </div>
          {editingScene && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">完成状态</label>
              <select
                value={sceneStatus}
                onChange={(e) => setSceneStatus(e.target.value as "planned" | "written")}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="planned">规划中 (planned)</option>
                <option value="written">已落笔 (written)</option>
              </select>
            </div>
          )}
        </div>
      </Modal>

      {/* Clue Modal */}
      <Modal
        open={clueModalOpen}
        onClose={() => {
          if (!savingClue) setClueModalOpen(false);
        }}
        title={editingClue ? "编辑伏笔线索" : "新建伏笔线索"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingClue} onClick={() => setClueModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={savingClue} disabled={!clueTitle.trim()} onClick={handleSaveClue}>
              {editingClue ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">伏笔标题 *</label>
            <Input value={clueTitle} onChange={(e) => setClueTitle(e.target.value)} placeholder="如：青铜残片中的神识印记" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">预计回收章节</label>
            <select
              value={clueRevealChapterId}
              onChange={(e) => setClueRevealChapterId(e.target.value)}
              className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
            >
              <option value="">暂未指定回收章节</option>
              {chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">伏笔说明</label>
            <Textarea rows={3} value={clueDesc} onChange={(e) => setClueDesc(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* Clue Transition Modal */}
      <Modal
        open={Boolean(transitioningClue)}
        onClose={() => {
          if (!savingTransition) setTransitioningClue(null);
        }}
        title="推进伏笔状态"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingTransition} onClick={() => setTransitioningClue(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingTransition}
              disabled={
                (transitionStatus !== "abandoned" && !transitionChapterId) ||
                (transitionStatus === "abandoned" && !transitionReason.trim())
              }
              onClick={handleConfirmTransition}
            >
              确认推进
            </Button>
          </div>
        }
      >
        {transitioningClue && (
          <div className="space-y-3">
            <div className="text-xs text-[var(--text-secondary)]">
              当前伏笔：<span className="font-semibold text-[var(--text-primary)]">{transitioningClue.title}</span>
              （{CLUE_STATUS_LABELS[transitioningClue.status] || transitioningClue.status}）
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">目标状态</label>
              <select
                value={transitionStatus}
                onChange={(e) => setTransitionStatus(e.target.value as Exclude<OutlineClueStatus, "planned">)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {(CLUE_TRANSITIONS[transitioningClue.status] || []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            {transitionStatus !== "abandoned" && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">发生章节 *</label>
                <select
                  value={transitionChapterId}
                  onChange={(e) => setTransitionChapterId(e.target.value)}
                  className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                >
                  {chapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                变更说明{transitionStatus === "abandoned" ? " *" : "（可选）"}
              </label>
              <Textarea
                rows={2}
                value={transitionReason}
                onChange={(e) => setTransitionReason(e.target.value)}
                placeholder={transitionStatus === "abandoned" ? "请说明废弃原因" : "记录本次推进详情"}
              />
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirms */}
      <ConfirmDialog
        open={Boolean(deletingNode)}
        onClose={() => { if (!nodeDeleting) setDeletingNode(null); }}
        onConfirm={handleDeleteNode}
        loading={nodeDeleting}
        variant="danger"
        title="确认删除大纲节点？"
        description={deletingNode ? `将删除节点「${deletingNode.title}」。` : undefined}
      />
      <ConfirmDialog
        open={Boolean(deletingBeat)}
        onClose={() => { if (!beatDeleting) setDeletingBeat(null); }}
        onConfirm={handleDeleteBeat}
        loading={beatDeleting}
        variant="danger"
        title="确认删除节拍？"
        description={deletingBeat ? `将删除节拍「${deletingBeat.title}」。` : undefined}
      />
      <ConfirmDialog
        open={Boolean(deletingScene)}
        onClose={() => { if (!sceneDeleting) setDeletingScene(null); }}
        onConfirm={handleDeleteScene}
        loading={sceneDeleting}
        variant="danger"
        title="确认删除场景？"
        description={deletingScene ? `将删除场景「${deletingScene.title}」。` : undefined}
      />
      <ConfirmDialog
        open={Boolean(deletingClue)}
        onClose={() => { if (!clueDeleting) setDeletingClue(null); }}
        onConfirm={handleDeleteClue}
        loading={clueDeleting}
        variant="danger"
        title="确认删除伏笔？"
        description={deletingClue ? `将删除伏笔「${deletingClue.title}」。` : undefined}
      />
    </div>
  );
}
