import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  FileText,
  FolderPlus,
  GripVertical,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Button, ConfirmDialog, Input, Modal, Textarea, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { Chapter, Volume, isValidRevision } from "@inklore/contracts";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";

export interface SidebarCatalogTabProps {
  effectiveNovelId: string;
  volumes: Volume[];
  chapters: Chapter[];
  chaptersLoaded: boolean;
  loadError: unknown;
  activeChapter: Chapter | null;
  searchQuery: string;
  isDraftLocked: () => boolean;
  onSwitchBlocked: () => void;
  onSelectChapter: (chapter: Chapter) => void;
  onVolumesChange: React.Dispatch<React.SetStateAction<Volume[]>>;
  onChaptersChange: React.Dispatch<React.SetStateAction<Chapter[]>>;
  onActiveChapterUpdated: (chapter: Chapter) => void;
  onActiveChapterDeleted: (remainingChapters: Chapter[]) => void;
  onRequestRefreshAll: () => void;
}

export function SidebarCatalogTab({
  effectiveNovelId,
  volumes,
  chapters,
  chaptersLoaded,
  loadError,
  activeChapter,
  searchQuery,
  isDraftLocked,
  onSwitchBlocked,
  onSelectChapter,
  onVolumesChange,
  onChaptersChange,
  onActiveChapterUpdated,
  onActiveChapterDeleted,
  onRequestRefreshAll,
}: SidebarCatalogTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds } = useWorkspaceSync();

  const [collapsedVolIds, setCollapsedVolIds] = useState<Record<string, boolean>>({});
  const [inlineEdit, setInlineEdit] = useState<{
    kind: "chapter" | "volume";
    id: string;
    originalTitle: string;
    chapter?: Chapter;
    volume?: Volume;
  } | null>(null);
  const [inlineValue, setInlineValue] = useState("");
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineSaving, setInlineSaving] = useState(false);
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const [draggingChapterId, setDraggingChapterId] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<{
    kind: "chapter" | "volume";
    id: string;
  } | null>(null);

  useEffect(() => {
    if (inlineEdit) {
      requestAnimationFrame(() => {
        inlineInputRef.current?.focus();
        inlineInputRef.current?.select();
      });
    }
  }, [inlineEdit]);

  const startInlineRenameChapter = (chap: Chapter) => {
    setInlineError(null);
    setInlineValue(chap.title);
    setInlineEdit({ kind: "chapter", id: chap.id, originalTitle: chap.title, chapter: chap });
  };

  const startInlineRenameVolume = (vol: Volume) => {
    setInlineError(null);
    setInlineValue(vol.title);
    setInlineEdit({ kind: "volume", id: vol.id, originalTitle: vol.title, volume: vol });
  };

  const cancelInlineEdit = () => {
    setInlineEdit(null);
    setInlineError(null);
  };

  const commitInlineEdit = async () => {
    if (!inlineEdit || inlineSaving) return;
    const trimmed = inlineValue.trim();
    if (!trimmed) {
      setInlineError("名称不能为空");
      return;
    }
    if (trimmed === inlineEdit.originalTitle) {
      cancelInlineEdit();
      return;
    }
    setInlineSaving(true);
    setInlineError(null);

    if (inlineEdit.kind === "chapter" && inlineEdit.chapter) {
      const target = inlineEdit.chapter;
      const snapshot = chapters;
      const optimistic = { ...target, title: trimmed };
      onChaptersChange((prev) => prev.map((c) => (c.id === target.id ? optimistic : c)));
      if (activeChapter?.id === target.id) {
        onActiveChapterUpdated(optimistic);
      }
      setInlineEdit(null);
      try {
        const updated = await api.content.updateChapter(target.id, {
          expected_revision: target.revision,
          title: trimmed,
          outline_summary: target.outline_summary || "",
          chapter_summary: target.chapter_summary || "",
          story_time: target.story_time || "",
        });
        onChaptersChange((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        if (activeChapter?.id === updated.id) {
          onActiveChapterUpdated(updated);
        }
        toast.success(`已重命名章节：${updated.title}`);
      } catch (err) {
        onChaptersChange(snapshot);
        if (activeChapter?.id === target.id) {
          onActiveChapterUpdated(target);
        }
        toast.error(safeErrorText(err, t));
      } finally {
        setInlineSaving(false);
      }
      return;
    }

    if (inlineEdit.kind === "volume" && inlineEdit.volume) {
      const target = inlineEdit.volume;
      const snapshot = volumes;
      const optimistic = { ...target, title: trimmed };
      onVolumesChange((prev) => prev.map((v) => (v.id === target.id ? optimistic : v)));
      setInlineEdit(null);
      try {
        const updated = await api.content.updateVolume(target.id, {
          expected_revision: target.revision,
          title: trimmed,
          summary: target.summary || "",
        });
        onVolumesChange((prev) => prev.map((v) => (v.id === updated.id ? updated : v)));
        toast.success(`已重命名分卷：${updated.title}`);
      } catch (err) {
        onVolumesChange(snapshot);
        toast.error(safeErrorText(err, t));
      } finally {
        setInlineSaving(false);
      }
      return;
    }
    setInlineSaving(false);
  };

  const handleDropChapter = async (target: { kind: "chapter" | "volume"; id: string }) => {
    const sourceId = draggingChapterId;
    setDraggingChapterId(null);
    setDragOverTarget(null);
    if (!sourceId || !effectiveNovelId || sourceId === target.id) return;

    const ordered = [...sortedChapters];
    const fromIdx = ordered.findIndex((c) => c.id === sourceId);
    if (fromIdx < 0) return;
    const [moved] = ordered.splice(fromIdx, 1);

    let nextVolId = moved.volume_id;
    let insertIdx = ordered.length;
    if (target.kind === "chapter") {
      const targetIdx = ordered.findIndex((c) => c.id === target.id);
      if (targetIdx < 0) return;
      nextVolId = ordered[targetIdx].volume_id;
      insertIdx = targetIdx;
    } else if (target.kind === "volume") {
      nextVolId = target.id;
      const lastInVol = ordered.reduce((acc, c, idx) => (c.volume_id === nextVolId ? idx : acc), -1);
      insertIdx = lastInVol >= 0 ? lastInVol + 1 : ordered.length;
    }

    const updatedMoved = { ...moved, volume_id: nextVolId };
    ordered.splice(insertIdx, 0, updatedMoved);

    const perVolumeCounter: Record<string, number> = {};
    const optimisticChapters = ordered.map((c) => {
      const vid = c.volume_id || sortedVolumes[0]?.id || "";
      const pos = perVolumeCounter[vid] ?? 0;
      perVolumeCounter[vid] = pos + 1;
      return { ...c, volume_id: vid, position: pos, order_index: pos + 1 };
    });

    const snapshot = chapters;
    onChaptersChange(optimisticChapters);
    try {
      const org = await api.content.getOrganization(effectiveNovelId);
      const res = await api.content.reorderOrganization(effectiveNovelId, {
        expected_revision: org.novel_revision,
        volume_ids: sortedVolumes.map((v) => v.id),
        chapters: optimisticChapters.map((c) => ({
          chapter_id: c.id,
          volume_id: c.volume_id || sortedVolumes[0]?.id || "",
          position: c.position,
        })),
      });
      onVolumesChange(res.volumes);
      onChaptersChange(res.chapters);
      toast.success("已更新章节排序");
    } catch (err) {
      onChaptersChange(snapshot);
      reportSafeDiagnostic("creator.sidebar_reorder_failed", err);
      toast.error(safeErrorText(err, t));
    }
  };

  // Volume Create / Edit / Delete
  const [volumeModalOpen, setVolumeModalOpen] = useState(false);
  const [editingVolume, setEditingVolume] = useState<Volume | null>(null);
  const [volumeTitle, setVolumeTitle] = useState("");
  const [volumeSummary, setVolumeSummary] = useState("");
  const [savingVolume, setSavingVolume] = useState(false);
  const [deletingVolume, setDeletingVolume] = useState<Volume | null>(null);
  const [volumeDeleting, setVolumeDeleting] = useState(false);

  // Chapter Create / Edit / Delete
  const [chapterModalOpen, setChapterModalOpen] = useState(false);
  const [editingChapter, setEditingChapter] = useState<Chapter | null>(null);
  const [chapterVolumeId, setChapterVolumeId] = useState("");
  const [chapterTitle, setChapterTitle] = useState("");
  const [chapterOutlineSummary, setChapterOutlineSummary] = useState("");
  const [chapterSummary, setChapterSummary] = useState("");
  const [chapterStoryTime, setChapterStoryTime] = useState("");
  const [savingChapter, setSavingChapter] = useState(false);
  const [deletingChapter, setDeletingChapter] = useState<Chapter | null>(null);
  const [chapterDeleting, setChapterDeleting] = useState(false);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const sortedVolumes = useMemo(
    () =>
      [...volumes].sort(
        (a, b) => (a.position ?? a.order_index ?? 0) - (b.position ?? b.order_index ?? 0)
      ),
    [volumes]
  );

  const sortedChapters = useMemo(
    () =>
      [...chapters].sort(
        (a, b) => (a.position ?? a.order_index ?? 0) - (b.position ?? b.order_index ?? 0)
      ),
    [chapters]
  );

  const filteredChapters = useMemo(() => {
    if (!normalizedQuery) return sortedChapters;
    return sortedChapters.filter(
      (c) =>
        c.title.toLowerCase().includes(normalizedQuery) ||
        (c.outline_summary || "").toLowerCase().includes(normalizedQuery) ||
        (c.story_time || "").toLowerCase().includes(normalizedQuery)
    );
  }, [sortedChapters, normalizedQuery]);

  const volumeIdsSet = useMemo(() => new Set(sortedVolumes.map((v) => v.id)), [sortedVolumes]);

  const unassignedChapters = useMemo(
    () => filteredChapters.filter((c) => !c.volume_id || !volumeIdsSet.has(c.volume_id)),
    [filteredChapters, volumeIdsSet]
  );

  const toggleVolumeCollapse = (volumeId: string) => {
    setCollapsedVolIds((prev) => ({ ...prev, [volumeId]: !prev[volumeId] }));
  };

  // --- Volumes ---
  const openCreateVolume = () => {
    setEditingVolume(null);
    setVolumeTitle("");
    setVolumeSummary("");
    setVolumeModalOpen(true);
  };

  const openEditVolume = (vol: Volume) => {
    setEditingVolume(vol);
    setVolumeTitle(vol.title);
    setVolumeSummary(vol.summary || "");
    setVolumeModalOpen(true);
  };

  const handleSaveVolume = async () => {
    if (!effectiveNovelId || !volumeTitle.trim()) return;
    setSavingVolume(true);
    try {
      if (editingVolume) {
        const updated = await api.content.updateVolume(editingVolume.id, {
          expected_revision: editingVolume.revision,
          title: volumeTitle.trim(),
          summary: volumeSummary.trim(),
        });
        onVolumesChange((prev) => prev.map((v) => (v.id === updated.id ? updated : v)));
        toast.success(`已更新分卷：${updated.title}`);
      } else {
        const created = await api.content.createVolume(effectiveNovelId, {
          title: volumeTitle.trim(),
          summary: volumeSummary.trim(),
        });
        onVolumesChange((prev) => [...prev, created]);
        toast.success(`已创建分卷：${created.title}`);
      }
      setVolumeModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_volume_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingVolume(false);
    }
  };

  const handleConfirmDeleteVolume = async () => {
    if (!deletingVolume) return;
    const affectsActive = Boolean(activeChapter && activeChapter.volume_id === deletingVolume.id);
    if (affectsActive && isDraftLocked()) {
      setDeletingVolume(null);
      onSwitchBlocked();
      return;
    }
    setVolumeDeleting(true);
    try {
      await api.content.deleteVolume(deletingVolume.id, deletingVolume.revision);
      const removedId = deletingVolume.id;
      const nextChapters = chapters.filter((c) => c.volume_id !== removedId);
      onVolumesChange((prev) => prev.filter((v) => v.id !== removedId));
      onChaptersChange(nextChapters);
      if (affectsActive) {
        onActiveChapterDeleted(nextChapters);
      }
      setDeletingVolume(null);
      toast.success("分卷已删除");
      onRequestRefreshAll();
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_volume_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setVolumeDeleting(false);
    }
  };

  // --- Chapters ---
  const openCreateChapter = (preferredVolumeId?: string) => {
    if (isDraftLocked()) {
      onSwitchBlocked();
      return;
    }
    setEditingChapter(null);
    setChapterVolumeId(preferredVolumeId || sortedVolumes[0]?.id || "");
    setChapterTitle("");
    setChapterOutlineSummary("");
    setChapterSummary("");
    setChapterStoryTime("");
    setChapterModalOpen(true);
  };

  const openEditChapter = (chap: Chapter) => {
    setEditingChapter(chap);
    setChapterVolumeId(chap.volume_id || "");
    setChapterTitle(chap.title);
    setChapterOutlineSummary(chap.outline_summary || "");
    setChapterSummary(chap.chapter_summary || "");
    setChapterStoryTime(chap.story_time || "");
    setChapterModalOpen(true);
  };

  const handleSaveChapter = async () => {
    if (!effectiveNovelId || !chapterTitle.trim()) return;
    if (!editingChapter && isDraftLocked()) {
      onSwitchBlocked();
      return;
    }
    setSavingChapter(true);
    try {
      if (editingChapter) {
        const updated = await api.content.updateChapter(editingChapter.id, {
          expected_revision: editingChapter.revision,
          title: chapterTitle.trim(),
          outline_summary: chapterOutlineSummary.trim(),
          chapter_summary: chapterSummary.trim(),
          story_time: chapterStoryTime.trim(),
        });
        onChaptersChange((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        if (activeChapter?.id === updated.id) {
          onActiveChapterUpdated(updated);
        }
        toast.success(`已更新章节：${updated.title}`);
      } else {
        let volId = chapterVolumeId || sortedVolumes[0]?.id;
        if (!volId) {
          const createdVol = await api.content.createVolume(effectiveNovelId, {
            title: "第一卷 正文卷",
            summary: "长篇主线第一卷",
          });
          onVolumesChange((prev) => [...prev, createdVol]);
          volId = createdVol.id;
        }
        const created = await api.content.createChapter(effectiveNovelId, {
          volume_id: volId,
          title: chapterTitle.trim(),
          outline_summary: chapterOutlineSummary.trim() || undefined,
          chapter_summary: chapterSummary.trim() || undefined,
          story_time: chapterStoryTime.trim() || undefined,
        });
        if (!isValidRevision(created.revision)) {
          throw new Error("Invalid chapter revision");
        }
        onChaptersChange((prev) => [...prev, created]);
        onSelectChapter(created);
        toast.success(`已创建章节：${created.title}`);
      }
      setChapterModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_chapter_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingChapter(false);
    }
  };

  const handleConfirmDeleteChapter = async () => {
    if (!deletingChapter) return;
    const isActive = activeChapter?.id === deletingChapter.id;
    if (isActive && isDraftLocked()) {
      setDeletingChapter(null);
      onSwitchBlocked();
      return;
    }
    setChapterDeleting(true);
    try {
      await api.content.deleteChapter(deletingChapter.id, deletingChapter.revision);
      const remaining = chapters.filter((c) => c.id !== deletingChapter.id);
      onChaptersChange(remaining);
      if (isActive) {
        onActiveChapterDeleted(remaining);
      }
      setDeletingChapter(null);
      toast.success("章节已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_chapter_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setChapterDeleting(false);
    }
  };

  const renderChapterRow = (chap: Chapter, idx: number) => {
    const isSelected = activeChapter?.id === chap.id;
    const isEditing = inlineEdit?.kind === "chapter" && inlineEdit.id === chap.id;
    const isDragOver = dragOverTarget?.kind === "chapter" && dragOverTarget.id === chap.id;
    return (
      <div
        key={chap.id}
        draggable={!isEditing && !inlineSaving}
        onDragStart={(e) => {
          setDraggingChapterId(chap.id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", chap.id);
        }}
        onDragEnd={() => {
          setDraggingChapterId(null);
          setDragOverTarget(null);
        }}
        onDragOver={(e) => {
          if (!draggingChapterId || draggingChapterId === chap.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setDragOverTarget({ kind: "chapter", id: chap.id });
        }}
        onDrop={(e) => {
          e.preventDefault();
          void handleDropChapter({ kind: "chapter", id: chap.id });
        }}
        className={cn(
          "group relative rounded-xl border transition-colors",
          isSelected
            ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/35 shadow-2xs"
            : "border-transparent hover:bg-[var(--bg-subtle)]/70",
          isDragOver && "border-t-2 border-t-[var(--action-primary)]",
          draggingChapterId === chap.id && "opacity-55"
        )}
      >
        <div
          onClick={() => {
            if (!isEditing) onSelectChapter(chap);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            startInlineRenameChapter(chap);
          }}
          className="w-full text-left p-2 pr-14 space-y-1 cursor-pointer"
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (!isEditing && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              onSelectChapter(chap);
            }
          }}
        >
          <div className="flex items-start gap-1.5">
            <GripVertical
              className="w-3 h-3 mt-0.5 shrink-0 text-[var(--text-muted)]/60 opacity-0 group-hover:opacity-100 cursor-grab"
              aria-hidden="true"
            />
            <span
              className={cn(
                "px-1.5 py-0.5 rounded font-mono font-bold text-[10px] tabular-nums shrink-0",
                isSelected
                  ? "bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                  : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
              )}
            >
              {chap.order_index || idx + 1}
            </span>
            {isEditing ? (
              <div className="flex-1 min-w-0 space-y-1" onClick={(e) => e.stopPropagation()}>
                <input
                  ref={inlineInputRef}
                  type="text"
                  value={inlineValue}
                  onChange={(e) => {
                    setInlineValue(e.target.value);
                    if (inlineError) setInlineError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void commitInlineEdit();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelInlineEdit();
                    }
                  }}
                  onBlur={() => {
                    if (inlineValue.trim()) {
                      void commitInlineEdit();
                    } else {
                      cancelInlineEdit();
                    }
                  }}
                  aria-label="行内重命名章节"
                  className="w-full rounded border border-[var(--action-primary)] bg-[var(--bg-paper)] px-1.5 py-0.5 text-xs font-medium text-[var(--text-primary)] outline-none"
                />
                {inlineError && (
                  <p className="text-[10px] text-[var(--status-danger)]">{inlineError}</p>
                )}
              </div>
            ) : (
              <div
                className="flex-1 font-medium text-[var(--text-primary)] line-clamp-1 leading-snug"
                title="双击可快速重命名"
              >
                {chap.title}
              </div>
            )}
            {highlightedIds[chap.id] && (
              <span className="shrink-0 rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--action-primary)]">
                {highlightedIds[chap.id].action === "created" ? "AI 新建" : "AI 更新"}
              </span>
            )}
            {chap.status === "confirmed" && (
              <CheckCircle2
                className="w-3.5 h-3.5 shrink-0 text-[var(--status-success)]"
                aria-label="已定稿"
              />
            )}
          </div>
          {(chap.outline_summary || chap.story_time) && (
            <div className="pl-6 space-y-0.5">
              {chap.story_time && (
                <div className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                  <Clock3 className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">{chap.story_time}</span>
                </div>
              )}
              {chap.outline_summary && (
                <p className="text-[11px] text-[var(--text-secondary)] line-clamp-1">
                  {chap.outline_summary}
                </p>
              )}
            </div>
          )}
          <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono tabular-nums pl-6">
            <span>{chap.word_count.toLocaleString()} 字</span>
            <span>rev.{chap.revision}</span>
          </div>
        </div>

        <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <button
            type="button"
            title="编辑章节元数据"
            aria-label={`编辑章节 ${chap.title}`}
            onClick={(e) => {
              e.stopPropagation();
              openEditChapter(chap);
            }}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-paper)] cursor-pointer"
          >
            <Pencil className="w-3 h-3" />
          </button>
          <button
            type="button"
            title="删除章节"
            aria-label={`删除章节 ${chap.title}`}
            onClick={(e) => {
              e.stopPropagation();
              setDeletingChapter(chap);
            }}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--bg-paper)] cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-2.5">
      {/* Action Toolbar */}
      <div className="flex items-center justify-between gap-2 px-1 py-0.5 border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] tabular-nums">
        <span>
          {volumes.length} 卷 · {chapters.length} 章
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!chaptersLoaded || loadError != null}
            onClick={openCreateVolume}
            icon={<FolderPlus className="w-3 h-3" />}
            className="h-6 px-1.5 text-[11px] text-[var(--text-secondary)]"
          >
            加卷
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!chaptersLoaded || loadError != null || isDraftLocked()}
            onClick={() => openCreateChapter()}
            icon={<Plus className="w-3 h-3" />}
            className="h-6 px-1.5 text-[11px] text-[var(--action-primary)]"
          >
            加章
          </Button>
        </div>
      </div>

      {/* Volume + Chapter Tree */}
      {!chaptersLoaded ? (
        <div className="p-4 text-[var(--text-muted)] text-center">
          {loadError != null ? t("editor.loadFailed") : t("common.loading")}
        </div>
      ) : sortedVolumes.length === 0 && sortedChapters.length === 0 ? (
        <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2.5">
          <FileText className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
          <p>暂无分卷与章节</p>
          <div className="flex items-center justify-center gap-2">
            <Button size="sm" variant="outline" icon={<FolderPlus className="w-3 h-3" />} onClick={openCreateVolume}>
              新建分卷
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={<Plus className="w-3 h-3" />}
              disabled={loadError != null || isDraftLocked()}
              onClick={() => openCreateChapter()}
            >
              新建第一章
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {sortedVolumes.map((vol) => {
            const volChapters = filteredChapters.filter((c) => c.volume_id === vol.id);
            const collapsed = Boolean(collapsedVolIds[vol.id]);
            return (
              <div
                key={vol.id}
                className="rounded-xl border border-[var(--border-decorative)]/80 bg-[var(--bg-subtle)]/35 overflow-hidden"
              >
                <div
                  className={cn(
                    "group flex items-center justify-between gap-1 px-2 py-1.5 bg-[var(--bg-subtle)]/55",
                    dragOverTarget?.kind === "volume" && dragOverTarget.id === vol.id && "ring-2 ring-inset ring-[var(--action-primary)]"
                  )}
                  onDragOver={(e) => {
                    if (!draggingChapterId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    setDragOverTarget({ kind: "volume", id: vol.id });
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleDropChapter({ kind: "volume", id: vol.id });
                  }}
                >
                  {inlineEdit?.kind === "volume" && inlineEdit.id === vol.id ? (
                    <div className="flex-1 min-w-0 pr-1 space-y-0.5">
                      <input
                        ref={inlineInputRef}
                        type="text"
                        value={inlineValue}
                        onChange={(e) => {
                          setInlineValue(e.target.value);
                          if (inlineError) setInlineError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitInlineEdit();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelInlineEdit();
                          }
                        }}
                        onBlur={() => {
                          if (inlineValue.trim()) {
                            void commitInlineEdit();
                          } else {
                            cancelInlineEdit();
                          }
                        }}
                        aria-label="行内重命名分卷"
                        className="w-full rounded border border-[var(--action-primary)] bg-[var(--bg-paper)] px-1.5 py-0.5 text-xs font-semibold text-[var(--text-primary)] outline-none"
                      />
                      {inlineError && (
                        <p className="text-[10px] text-[var(--status-danger)]">{inlineError}</p>
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggleVolumeCollapse(vol.id)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startInlineRenameVolume(vol);
                      }}
                      title="单击折叠 / 双击重命名分卷"
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {collapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      )}
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {vol.title}
                      </span>
                      <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                        ({volChapters.length})
                      </span>
                    </button>
                  )}
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      title="在此卷新建章节"
                      aria-label={`在 ${vol.title} 新建章节`}
                      onClick={() => openCreateChapter(vol.id)}
                      className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--action-primary)] hover:bg-[var(--bg-paper)] cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="编辑分卷"
                      aria-label={`编辑分卷 ${vol.title}`}
                      onClick={() => openEditVolume(vol)}
                      className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-paper)] cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="删除分卷"
                      aria-label={`删除分卷 ${vol.title}`}
                      onClick={() => setDeletingVolume(vol)}
                      className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--bg-paper)] cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {!collapsed && (
                  <div className="p-1 space-y-1">
                    {vol.summary && (
                      <p className="px-2 pt-0.5 text-[11px] text-[var(--text-muted)] line-clamp-2">
                        {vol.summary}
                      </p>
                    )}
                    {volChapters.length === 0 ? (
                      <div className="px-2 py-2 text-[11px] text-[var(--text-muted)] text-center">
                        {normalizedQuery ? "无匹配章节" : "本卷暂无章节"}
                      </div>
                    ) : (
                      volChapters.map((chap, idx) => renderChapterRow(chap, idx))
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {unassignedChapters.length > 0 && (
            <div className="rounded-xl border border-[var(--border-decorative)]/80 bg-[var(--bg-subtle)]/35 p-1 space-y-1">
              <div className="px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                {t("ws.unassigned")} ({unassignedChapters.length})
              </div>
              {unassignedChapters.map((chap, idx) => renderChapterRow(chap, idx))}
            </div>
          )}
        </div>
      )}

      {/* Volume Create / Edit Modal */}
      <Modal
        open={volumeModalOpen}
        onClose={() => {
          if (!savingVolume) setVolumeModalOpen(false);
        }}
        title={editingVolume ? "编辑分卷" : "新建分卷"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingVolume} onClick={() => setVolumeModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingVolume}
              disabled={!volumeTitle.trim()}
              onClick={handleSaveVolume}
            >
              {editingVolume ? "保存修改" : "确认创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">分卷标题 *</label>
            <Input
              value={volumeTitle}
              onChange={(e) => setVolumeTitle(e.target.value)}
              onPressEnter={handleSaveVolume}
              placeholder="例如：第一卷 风起青萍"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">分卷概要</label>
            <Textarea
              rows={3}
              value={volumeSummary}
              onChange={(e) => setVolumeSummary(e.target.value)}
              placeholder="本卷核心剧情弧线与阶段目标"
            />
          </div>
        </div>
      </Modal>

      {/* Chapter Create / Edit Modal */}
      <Modal
        open={chapterModalOpen}
        onClose={() => {
          if (!savingChapter) setChapterModalOpen(false);
        }}
        title={editingChapter ? "编辑章节元数据" : "新建章节"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingChapter} onClick={() => setChapterModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingChapter}
              disabled={!chapterTitle.trim()}
              onClick={handleSaveChapter}
            >
              {editingChapter ? "保存修改" : "确认创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {!editingChapter && sortedVolumes.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">所属分卷</label>
              <select
                value={chapterVolumeId}
                onChange={(e) => setChapterVolumeId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25"
              >
                {sortedVolumes.map((vol) => (
                  <option key={vol.id} value={vol.id}>
                    {vol.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">章节标题 *</label>
            <Input
              value={chapterTitle}
              onChange={(e) => setChapterTitle(e.target.value)}
              onPressEnter={handleSaveChapter}
              placeholder="例如：第一章 初入江湖"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">故事时间锚点</label>
            <Input
              value={chapterStoryTime}
              onChange={(e) => setChapterStoryTime(e.target.value)}
              placeholder="例如：第 1 天 · 傍晚 / 三年后秋"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">章纲规划</label>
            <Textarea
              rows={2}
              value={chapterOutlineSummary}
              onChange={(e) => setChapterOutlineSummary(e.target.value)}
              placeholder="本章需要完成的剧情目标与冲突点"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">写后滚动摘要</label>
            <Textarea
              rows={2}
              value={chapterSummary}
              onChange={(e) => setChapterSummary(e.target.value)}
              placeholder="本章写完后的事实与事件沉淀摘要"
            />
          </div>
        </div>
      </Modal>

      {/* Delete Volume Confirm */}
      <ConfirmDialog
        open={Boolean(deletingVolume)}
        onClose={() => {
          if (!volumeDeleting) setDeletingVolume(null);
        }}
        onConfirm={handleConfirmDeleteVolume}
        loading={volumeDeleting}
        variant="danger"
        title="确认删除分卷？"
        description={
          deletingVolume
            ? `将删除分卷「${deletingVolume.title}」及其下属章节记录（支持保留期内恢复）。`
            : undefined
        }
        confirmText="确认删除"
      />

      {/* Delete Chapter Confirm */}
      <ConfirmDialog
        open={Boolean(deletingChapter)}
        onClose={() => {
          if (!chapterDeleting) setDeletingChapter(null);
        }}
        onConfirm={handleConfirmDeleteChapter}
        loading={chapterDeleting}
        variant="danger"
        title="确认删除章节？"
        description={
          deletingChapter
            ? `将删除章节「${deletingChapter.title}」（当前字数 ${deletingChapter.word_count.toLocaleString()} 字）。`
            : undefined
        }
        confirmText="确认删除"
      />
    </div>
  );
}
