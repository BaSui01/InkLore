import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Bookmark,
  BookOpen,
  Check,
  Clapperboard,
  GitCommitHorizontal,
  Layers,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Badge, Button, Input, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type {
  Chapter,
  Character,
  LoreEntry,
  OutlineBeat,
  OutlineBeatType,
  OutlineClue,
  OutlineClueStatus,
  OutlineHookType,
  OutlineNode,
  Scene,
} from "@inklore/contracts";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";
import type { CenterWorkspaceSelection } from "./workspaceSelection";
import { RichMarkdownEditor } from "./RichMarkdownEditor";

export interface OutlineDetailPanelProps {
  mode: "outline_node" | "outline_beat" | "scene" | "clue";
  node?: OutlineNode | null;
  beat?: OutlineBeat | null;
  scene?: Scene | null;
  clue?: OutlineClue | null;
  nodes: OutlineNode[];
  beats: OutlineBeat[];
  scenes: Scene[];
  chapters: Chapter[];
  characters: Character[];
  lore: LoreEntry[];
  activeChapterTitle?: string;
  onBackToEditor?: () => void;
  onOpenChapter: (chapter: Chapter) => void;
  onNodeUpdated: (updated: OutlineNode) => void;
  onBeatUpdated: (updated: OutlineBeat) => void;
  onSceneUpdated: (updated: Scene) => void;
  onClueUpdated: (updated: OutlineClue) => void;
  onCollaborateOutline?: (context: {
    mode: "outline_node" | "outline_beat" | "scene" | "clue";
    title: string;
    prompt: string;
  }) => void;
  onSelectCenter: (selection: CenterWorkspaceSelection) => void;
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
    { value: "planted", label: "埋设伏笔" },
    { value: "abandoned", label: "废弃" },
  ],
  planted: [
    { value: "developing", label: "推进发展" },
    { value: "revealed", label: "揭示真相" },
    { value: "abandoned", label: "废弃" },
  ],
  developing: [
    { value: "developing", label: "继续推进" },
    { value: "revealed", label: "揭示真相" },
    { value: "abandoned", label: "废弃" },
  ],
  revealed: [
    { value: "closed", label: "完成回收" },
    { value: "abandoned", label: "废弃" },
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

export function OutlineDetailPanel({
  mode,
  node,
  beat,
  scene,
  clue,
  nodes,
  beats,
  scenes,
  chapters,
  characters,
  lore,
  onOpenChapter,
  onNodeUpdated,
  onBeatUpdated,
  onSceneUpdated,
  onClueUpdated,
  onCollaborateOutline,
  onSelectCenter,
}: OutlineDetailPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds } = useWorkspaceSync();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [transitionOpen, setTransitionOpen] = useState(false);
  const [transitionStatus, setTransitionStatus] = useState<Exclude<OutlineClueStatus, "planned">>("planted");
  const [transitionNodeId, setTransitionNodeId] = useState("");
  const [transitionReason, setTransitionReason] = useState("");

  // Node metadata form
  const [nodeTitle, setNodeTitle] = useState("");
  const [nodeStatus, setNodeStatus] = useState<"draft" | "ready" | "archived">("draft");

  // Beat metadata form
  const [beatTitle, setBeatTitle] = useState("");
  const [beatType, setBeatType] = useState<OutlineBeatType>("setup");
  const [hookType, setHookType] = useState<OutlineHookType>("none");
  const [beatTension, setBeatTension] = useState("50");
  const [beatWords, setBeatWords] = useState("800");
  const [beatStatus, setBeatStatus] = useState<"planned" | "written">("planned");

  // Scene metadata form
  const [sceneTitle, setSceneTitle] = useState("");
  const [scenePovId, setScenePovId] = useState("");
  const [sceneLocId, setSceneLocId] = useState("");
  const [sceneStatus, setSceneStatus] = useState<"planned" | "written">("planned");

  // Clue metadata form
  const [clueTitle, setClueTitle] = useState("");
  const [clueRevealNodeId, setClueRevealNodeId] = useState("");

  const activeId =
    mode === "outline_node"
      ? node?.id ?? ""
      : mode === "outline_beat"
        ? beat?.id ?? ""
        : mode === "scene"
          ? scene?.id ?? ""
          : clue?.id ?? "";
  const activeRevision =
    mode === "outline_node"
      ? node?.revision ?? 0
      : mode === "outline_beat"
        ? beat?.revision ?? 0
        : mode === "scene"
          ? scene?.revision ?? 1
          : clue?.revision ?? 0;

  const chapterById = useMemo(() => {
    const map = new Map<string, Chapter>();
    for (const c of chapters) map.set(c.id, c);
    return map;
  }, [chapters]);

  const nodeById = useMemo(() => {
    const map = new Map<string, OutlineNode>();
    for (const n of nodes) map.set(n.id, n);
    return map;
  }, [nodes]);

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

  const chapterNodes = useMemo(
    () => nodes.filter((n) => n.level === "chapter"),
    [nodes]
  );

  useEffect(() => {
    setSettingsOpen(false);
    setTransitionOpen(false);
    if (mode === "outline_node" && node) {
      setNodeTitle(node.title);
      setNodeStatus((node.status as "draft" | "ready" | "archived") || "draft");
    } else if (mode === "outline_beat" && beat) {
      setBeatTitle(beat.title);
      setBeatType((beat.beat_type as OutlineBeatType) || "setup");
      setHookType((beat.hook_type as OutlineHookType) || "none");
      setBeatTension(String(beat.tension));
      setBeatWords(String(beat.expected_words));
      setBeatStatus(beat.status === "written" ? "written" : "planned");
    } else if (mode === "scene" && scene) {
      setSceneTitle(scene.title);
      setScenePovId(scene.pov_entity_id || "");
      setSceneLocId(scene.location_entity_id || "");
      setSceneStatus(scene.status === "written" ? "written" : "planned");
    } else if (mode === "clue" && clue) {
      setClueTitle(clue.title);
      setClueRevealNodeId(clue.planned_reveal_node_id || "");
      const opts = CLUE_TRANSITIONS[clue.status] || [];
      if (opts[0]) setTransitionStatus(opts[0].value);
      setTransitionNodeId(chapterNodes[0]?.id || "");
      setTransitionReason("");
    }
  }, [mode, activeId, activeRevision, chapterNodes]);

  const resolveChapterFromNode = (nodeId: string | null | undefined): Chapter | undefined => {
    if (!nodeId) return undefined;
    const n = nodeById.get(nodeId);
    if (!n?.target_id) return undefined;
    return chapterById.get(n.target_id);
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      if (mode === "outline_node" && node) {
        if (!nodeTitle.trim()) return;
        const updated = await api.outline.updateNode(node.id, {
          expected_revision: node.revision,
          title: nodeTitle.trim(),
          summary: (node.summary ?? node.synopsis ?? "").trim(),
          status: nodeStatus,
        });
        onNodeUpdated(updated as OutlineNode);
        toast.success(`已更新节点属性：${updated.title}`);
      } else if (mode === "outline_beat" && beat) {
        if (!beatTitle.trim()) return;
        const tension = Math.max(0, Math.min(100, Math.round(Number(beatTension) || 0)));
        const expectedWords = Math.max(0, Math.min(200000, Math.round(Number(beatWords) || 0)));
        const updated = await api.outline.updateBeat(beat.id, {
          expected_revision: beat.revision,
          node_id: beat.node_id,
          title: beatTitle.trim(),
          description: (beat.description || "").trim(),
          beat_type: beatType,
          hook_type: hookType,
          tension,
          expected_words: expectedWords,
          status: beatStatus,
        });
        onBeatUpdated(updated);
        toast.success(`已更新节拍属性：${updated.title}`);
      } else if (mode === "scene" && scene) {
        if (!sceneTitle.trim() || !scene.node_id) return;
        const updated = await api.outline.updateScene(scene.id, {
          expected_revision: scene.revision ?? 1,
          node_id: scene.node_id,
          title: sceneTitle.trim(),
          summary: (scene.summary || "").trim(),
          pov_entity_id: scenePovId || null,
          location_entity_id: sceneLocId || null,
          source_revision: scene.source_revision ?? null,
          source_hash: scene.source_hash ?? null,
          start_offset: scene.start_offset ?? null,
          end_offset: scene.end_offset ?? null,
          status: sceneStatus,
        });
        onSceneUpdated({ ...scene, ...updated });
        toast.success(`已更新场景属性：${updated.title}`);
      } else if (mode === "clue" && clue) {
        if (!clueTitle.trim()) return;
        const updated = await api.outline.updateClue(clue.id, {
          expected_revision: clue.revision,
          title: clueTitle.trim(),
          description: (clue.description || "").trim(),
          planned_reveal_node_id: clueRevealNodeId || null,
        });
        onClueUpdated(updated);
        toast.success(`已更新伏笔属性：${updated.title}`);
      }
      setSettingsOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.outline_panel_save_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSaving(false);
    }
  };

  const handleTransitionClue = async () => {
    if (!clue) return;
    setSaving(true);
    try {
      const updated = await api.outline.transitionClue(clue.id, {
        expected_revision: clue.revision,
        to_status: transitionStatus,
        node_id: transitionStatus === "abandoned" ? null : transitionNodeId || null,
        reason: transitionReason.trim() || null,
      });
      onClueUpdated(updated);
      setTransitionOpen(false);
      toast.success(`伏笔状态已更新为「${CLUE_STATUS_LABELS[updated.status] || updated.status}」`);
    } catch (err) {
      reportSafeDiagnostic("creator.outline_panel_transition_clue_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSaving(false);
    }
  };

  const title =
    mode === "outline_node"
      ? node?.title || "大纲节点"
      : mode === "outline_beat"
        ? beat?.title || "剧情节拍"
        : mode === "scene"
          ? scene?.title || "场景卡片"
          : clue?.title || "伏笔线索";

  const childNodes = useMemo(
    () => (mode === "outline_node" && node ? nodes.filter((n) => n.parent_id === node.id) : []),
    [mode, node, nodes]
  );
  const nodeBeats = useMemo(
    () => (mode === "outline_node" && node ? beats.filter((b) => b.node_id === node.id) : []),
    [mode, node, beats]
  );
  const nodeScenes = useMemo(
    () => (mode === "outline_node" && node ? scenes.filter((s) => s.node_id === node.id) : []),
    [mode, node, scenes]
  );

  const linkedChapter =
    mode === "outline_node" && node?.target_id
      ? chapterById.get(node.target_id)
      : mode === "outline_beat" && beat
        ? resolveChapterFromNode(beat.node_id)
        : mode === "scene" && scene
          ? resolveChapterFromNode(scene.node_id)
          : undefined;

  const canTransitionClue = Boolean(mode === "clue" && clue && CLUE_TRANSITIONS[clue.status]?.length);
  const isSyncedHighlight = Boolean(activeId && highlightedIds[activeId]);

  const handleTriggerAiOutline = () => {
    if (!onCollaborateOutline) return;
    if (mode === "clue" && clue) {
      onCollaborateOutline({
        mode,
        title: clue.title,
        prompt: `请围绕伏笔「${clue.title}」（当前状态：${CLUE_STATUS_LABELS[clue.status] || clue.status}）结合已写章节与大纲结构，规划该伏笔的中段推进时机与高潮回收方案，并可直接调用大纲工具更新计划回收节点。`,
      });
    } else if (mode === "outline_beat" && beat) {
      onCollaborateOutline({
        mode,
        title: beat.title,
        prompt: `请围绕剧情节拍「${beat.title}」（张力值：${beat.tension}/100）检验节奏推进与结尾钩子设计，给出张力拉升建议或直接更新节拍细纲。`,
      });
    } else if (mode === "scene" && scene) {
      onCollaborateOutline({
        mode,
        title: scene.title,
        prompt: `请审视场景卡「${scene.title}」的视角人物、冲突目标与因果衔接，补充细节或推进章节细纲完善。`,
      });
    } else if (node) {
      onCollaborateOutline({
        mode: "outline_node",
        title: node.title,
        prompt: `请围绕${levelLabel(node.level)}「${node.title}」结合前后章纲与未收伏笔，细化事件因果链、拆分关键剧情节拍与冲突高潮。`,
      });
    }
  };

  return (
    <div
      className={cn(
        "flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden transition-shadow duration-500",
        isSyncedHighlight && "ring-2 ring-inset ring-[var(--action-primary)]/45"
      )}
    >
      {/* Header Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/45 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {mode === "outline_node" ? (
              <Layers className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            ) : mode === "outline_beat" ? (
              <Activity className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            ) : mode === "scene" ? (
              <Clapperboard className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            ) : (
              <Bookmark className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            )}
            <h2 className="truncate text-base font-bold text-[var(--text-primary)]">{title}</h2>
            {mode === "outline_node" && node && (
              <Badge size="sm" variant={node.level === "master" ? "info" : "secondary"}>
                {levelLabel(node.level)}
              </Badge>
            )}
            {mode === "clue" && clue && (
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
            )}
            {isSyncedHighlight && (
              <Badge size="sm" variant="success" className="animate-pulse">
                {t("detailPanel.aiSynced")}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onCollaborateOutline && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              onClick={handleTriggerAiOutline}
            >
              {t("detailPanel.aiOptimizeOutline")}
            </Button>
          )}
          {linkedChapter && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              icon={<BookOpen className="w-3.5 h-3.5" />}
              onClick={() => onOpenChapter(linkedChapter)}
            >
              跳转章节正文
            </Button>
          )}
          {canTransitionClue && (
            <Button
              type="button"
              size="sm"
              variant={transitionOpen ? "primary" : "outline"}
              icon={<GitCommitHorizontal className="w-3.5 h-3.5" />}
              onClick={() => setTransitionOpen((prev) => !prev)}
            >
              推进状态
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={settingsOpen ? "primary" : "outline"}
            icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            属性设置
          </Button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-6">
        {/* Outline Node */}
        {mode === "outline_node" && node && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">节点标题 *</label>
                    <Input value={nodeTitle} onChange={(e) => setNodeTitle(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">规划状态</label>
                    <select
                      value={nodeStatus}
                      onChange={(e) => setNodeStatus(e.target.value as "draft" | "ready" | "archived")}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="draft">草稿</option>
                      <option value="ready">就绪</option>
                      <option value="archived">归档</option>
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<X className="w-3.5 h-3.5" />}
                    disabled={saving}
                    onClick={() => setSettingsOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Check className="w-3.5 h-3.5" />}
                    loading={saving}
                    onClick={() => void handleSaveSettings()}
                  >
                    保存属性
                  </Button>
                </div>
              </div>
            )}

            <RichMarkdownEditor
              label="大纲概要"
              value={node.summary || node.synopsis || ""}
              emptyText="暂无大纲概要描述，点击此处直接撰写..."
              minRows={9}
              onSave={async (nextSummary) => {
                try {
                  const updated = await api.outline.updateNode(node.id, {
                    expected_revision: node.revision,
                    title: node.title,
                    summary: nextSummary.trim(),
                    status: (node.status as "draft" | "ready" | "archived") || "draft",
                  });
                  onNodeUpdated(updated as OutlineNode);
                } catch (err) {
                  reportSafeDiagnostic("creator.outline_node_inline_save_failed", err);
                  toast.error(safeErrorText(err, t));
                  throw err;
                }
              }}
            />

              {childNodes.length > 0 && (
                <section className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-[var(--text-muted)]">
                    下级节点 ({childNodes.length})
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {childNodes.map((child) => (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => onSelectCenter({ kind: "outline_node", id: child.id })}
                        className="text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5 hover:border-[var(--action-primary)] transition-colors cursor-pointer space-y-1"
                      >
                        <div className="flex items-center gap-1.5">
                          <Badge size="sm" variant="secondary">
                            {levelLabel(child.level)}
                          </Badge>
                          <span className="font-semibold text-sm text-[var(--text-primary)] truncate">
                            {child.title}
                          </span>
                        </div>
                        {(child.summary || child.synopsis) && (
                          <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                            {child.summary || child.synopsis}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {nodeBeats.length > 0 && (
                <section className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-[var(--text-muted)]">
                    关联剧情节拍 ({nodeBeats.length})
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {nodeBeats.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onSelectCenter({ kind: "outline_beat", id: b.id })}
                        className="text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5 hover:border-[var(--action-primary)] transition-colors cursor-pointer space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sm text-[var(--text-primary)] truncate">
                            {b.title}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                            张力 {b.tension}/100
                          </span>
                        </div>
                        {b.description && (
                          <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                            {b.description}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {nodeScenes.length > 0 && (
                <section className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-[var(--text-muted)]">
                    关联场次卡片 ({nodeScenes.length})
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {nodeScenes.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onSelectCenter({ kind: "scene", id: s.id })}
                        className="text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5 hover:border-[var(--action-primary)] transition-colors cursor-pointer space-y-1"
                      >
                        <div className="font-semibold text-sm text-[var(--text-primary)] truncate">
                          {s.title}
                        </div>
                        {s.summary && (
                          <p className="text-xs text-[var(--text-secondary)] line-clamp-2">{s.summary}</p>
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
        )}

        {/* Outline Beat */}
        {mode === "outline_beat" && beat && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">节拍标题 *</label>
                    <Input value={beatTitle} onChange={(e) => setBeatTitle(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">节拍类型</label>
                    <select
                      value={beatType}
                      onChange={(e) => setBeatType(e.target.value as OutlineBeatType)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      {BEAT_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">悬念钩子</label>
                    <select
                      value={hookType}
                      onChange={(e) => setHookType(e.target.value as OutlineHookType)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      {HOOK_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">情绪张力 (0-100)</label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={beatTension}
                      onChange={(e) => setBeatTension(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">预计字数</label>
                    <Input
                      type="number"
                      min={0}
                      value={beatWords}
                      onChange={(e) => setBeatWords(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">完成状态</label>
                    <select
                      value={beatStatus}
                      onChange={(e) => setBeatStatus(e.target.value === "written" ? "written" : "planned")}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="planned">规划中</option>
                      <option value="written">已成文</option>
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<X className="w-3.5 h-3.5" />}
                    disabled={saving}
                    onClick={() => setSettingsOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Check className="w-3.5 h-3.5" />}
                    loading={saving}
                    onClick={() => void handleSaveSettings()}
                  >
                    保存属性
                  </Button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5">
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">节拍类型</div>
                <div className="mt-1 text-sm font-medium text-[var(--text-primary)]">{beat.beat_type}</div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5">
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">情绪张力</div>
                <div className="mt-1 text-sm font-mono font-bold text-[var(--text-primary)] tabular-nums">
                  {beat.tension} / 100
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5">
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">预计篇幅</div>
                <div className="mt-1 text-sm font-mono font-bold text-[var(--text-primary)] tabular-nums">
                  {beat.expected_words.toLocaleString()} 字
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5">
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">完成状态</div>
                <div className="mt-1 text-sm font-medium text-[var(--text-primary)]">
                  {beat.status === "written" ? "已成文" : "规划中"}
                </div>
              </div>
            </div>

            <RichMarkdownEditor
              label="节拍细纲内容"
              value={beat.description || ""}
              emptyText="暂无节拍细节说明，点击此处直接撰写..."
              minRows={9}
              onSave={async (nextDesc) => {
                try {
                  const updated = await api.outline.updateBeat(beat.id, {
                    expected_revision: beat.revision,
                    node_id: beat.node_id,
                    title: beat.title,
                    description: nextDesc.trim(),
                    beat_type: (beat.beat_type as OutlineBeatType) || "setup",
                    hook_type: (beat.hook_type as OutlineHookType) || "none",
                    tension: beat.tension,
                    expected_words: beat.expected_words,
                    status: beat.status === "written" ? "written" : "planned",
                  });
                  onBeatUpdated(updated);
                } catch (err) {
                  reportSafeDiagnostic("creator.outline_beat_inline_save_failed", err);
                  toast.error(safeErrorText(err, t));
                  throw err;
                }
              }}
            />
          </div>
        )}

        {/* Scene */}
        {mode === "scene" && scene && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">场景标题 *</label>
                    <Input value={sceneTitle} onChange={(e) => setSceneTitle(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">场次状态</label>
                    <select
                      value={sceneStatus}
                      onChange={(e) => setSceneStatus(e.target.value === "written" ? "written" : "planned")}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="planned">规划中</option>
                      <option value="written">已成文</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">POV 主视角角色</label>
                    <select
                      value={scenePovId}
                      onChange={(e) => setScenePovId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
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
                    <label className="text-xs font-medium text-[var(--text-secondary)]">发生地点</label>
                    <select
                      value={sceneLocId}
                      onChange={(e) => setSceneLocId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="">不限定</option>
                      {lore.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<X className="w-3.5 h-3.5" />}
                    disabled={saving}
                    onClick={() => setSettingsOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Check className="w-3.5 h-3.5" />}
                    loading={saving}
                    onClick={() => void handleSaveSettings()}
                  >
                    保存属性
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {scene.pov_entity_id && charById.get(scene.pov_entity_id) && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectCenter({ kind: "character", id: scene.pov_entity_id! })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--action-primary)] cursor-pointer"
                >
                  <span>POV 角色：</span>
                  <span className="text-[var(--action-primary)]">
                    {charById.get(scene.pov_entity_id)!.name}
                  </span>
                </button>
              )}
              {scene.location_entity_id && loreById.get(scene.location_entity_id) && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectCenter({ kind: "lore", id: scene.location_entity_id! })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--action-primary)] cursor-pointer"
                >
                  <span>场景地点：</span>
                  <span className="text-[var(--action-primary)]">
                    {loreById.get(scene.location_entity_id)!.title}
                  </span>
                </button>
              )}
              <Badge size="sm" variant={scene.status === "written" ? "success" : "secondary"}>
                {scene.status === "written" ? "已成文" : "规划中"}
              </Badge>
            </div>

            <RichMarkdownEditor
              label="场景演出安排"
              value={scene.summary || ""}
              emptyText="暂无场景描述，点击此处直接撰写..."
              minRows={9}
              onSave={async (nextSummary) => {
                if (!scene.node_id) return;
                try {
                  const updated = await api.outline.updateScene(scene.id, {
                    expected_revision: scene.revision ?? 1,
                    node_id: scene.node_id,
                    title: scene.title,
                    summary: nextSummary.trim(),
                    pov_entity_id: scene.pov_entity_id ?? null,
                    location_entity_id: scene.location_entity_id ?? null,
                    source_revision: scene.source_revision ?? null,
                    source_hash: scene.source_hash ?? null,
                    start_offset: scene.start_offset ?? null,
                    end_offset: scene.end_offset ?? null,
                    status: scene.status === "written" ? "written" : "planned",
                  });
                  onSceneUpdated({ ...scene, ...updated });
                } catch (err) {
                  reportSafeDiagnostic("creator.outline_scene_inline_save_failed", err);
                  toast.error(safeErrorText(err, t));
                  throw err;
                }
              }}
            />
          </div>
        )}

        {/* Clue */}
        {mode === "clue" && clue && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">伏笔标题 *</label>
                    <Input value={clueTitle} onChange={(e) => setClueTitle(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">预计揭示节点</label>
                    <select
                      value={clueRevealNodeId}
                      onChange={(e) => setClueRevealNodeId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="">暂未指定</option>
                      {chapterNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<X className="w-3.5 h-3.5" />}
                    disabled={saving}
                    onClick={() => setSettingsOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Check className="w-3.5 h-3.5" />}
                    loading={saving}
                    onClick={() => void handleSaveSettings()}
                  >
                    保存属性
                  </Button>
                </div>
              </div>
            )}
            {transitionOpen && canTransitionClue && (
              <div className="rounded-xl border border-[var(--action-primary)]/40 bg-[var(--action-primary)]/5 p-4 space-y-3">
                <div className="text-xs font-semibold text-[var(--text-primary)]">推进伏笔状态</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs text-[var(--text-secondary)]">目标状态</label>
                    <select
                      value={transitionStatus}
                      onChange={(e) =>
                        setTransitionStatus(e.target.value as Exclude<OutlineClueStatus, "planned">)
                      }
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      {(CLUE_TRANSITIONS[clue.status] || []).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {transitionStatus !== "abandoned" && (
                    <div className="space-y-1">
                      <label className="text-xs text-[var(--text-secondary)]">关联章纲节点</label>
                      <select
                        value={transitionNodeId}
                        onChange={(e) => setTransitionNodeId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                      >
                        {chapterNodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <label className="text-xs text-[var(--text-secondary)]">变更说明（可选）</label>
                    <Input
                      value={transitionReason}
                      onChange={(e) => setTransitionReason(e.target.value)}
                      placeholder="推进依据或回收备注"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setTransitionOpen(false)}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={saving}
                    onClick={() => void handleTransitionClue()}
                  >
                    确认推进
                  </Button>
                </div>
              </div>
            )}

            <RichMarkdownEditor
              label="伏笔详情"
              value={clue.description || ""}
              emptyText="暂无伏笔详情描述，点击此处直接撰写..."
              minRows={9}
              onSave={async (nextDesc) => {
                try {
                  const updated = await api.outline.updateClue(clue.id, {
                    expected_revision: clue.revision,
                    title: clue.title,
                    description: nextDesc.trim(),
                    planned_reveal_node_id: clue.planned_reveal_node_id ?? null,
                  });
                  onClueUpdated(updated);
                } catch (err) {
                  reportSafeDiagnostic("creator.outline_clue_inline_save_failed", err);
                  toast.error(safeErrorText(err, t));
                  throw err;
                }
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
