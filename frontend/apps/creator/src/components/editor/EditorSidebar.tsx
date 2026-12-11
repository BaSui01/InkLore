import React, { useCallback, useEffect, useState } from "react";
import { BookPlus, RefreshCw, Search, X } from "lucide-react";
import { Button, ErrorPresenter, Input, Modal, Textarea, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  Chapter,
  Character,
  KnowledgeDoc,
  LoreEntry,
  MediaAsset,
  Novel,
  OutlineBeat,
  OutlineClue,
  OutlineNode,
  Scene,
  Volume,
  WorldRelation,
} from "@inklore/contracts";
import { SidebarCatalogTab } from "./SidebarCatalogTab";
import { SidebarOutlineTab } from "./SidebarOutlineTab";
import { SidebarWorldviewTab } from "./SidebarWorldviewTab";
import { SidebarDocsTab } from "./SidebarDocsTab";

export type EditorSidebarTab = "settings" | "outline" | "catalog" | "docs";

export interface EditorSidebarProps {
  effectiveNovelId: string;
  novel: Novel | null;
  volumes: Volume[];
  chapters: Chapter[];
  chaptersLoaded: boolean;
  characters: Character[];
  charactersLoaded: boolean;
  lore: LoreEntry[];
  loadError: unknown;
  activeChapter: Chapter | null;
  activeTab: EditorSidebarTab;
  onTabChange: (tab: EditorSidebarTab) => void;
  isDraftLocked: () => boolean;
  onSwitchBlocked: () => void;
  onSelectChapter: (chapter: Chapter) => void;
  onNovelUpdated: (novel: Novel) => void;
  onNovelCreated: (novelId: string) => void;
  onVolumesChange: React.Dispatch<React.SetStateAction<Volume[]>>;
  onChaptersChange: React.Dispatch<React.SetStateAction<Chapter[]>>;
  onActiveChapterUpdated: (chapter: Chapter) => void;
  onActiveChapterDeleted: (remainingChapters: Chapter[]) => void;
  onCharactersChange: React.Dispatch<React.SetStateAction<Character[]>>;
  onLoreChange: React.Dispatch<React.SetStateAction<LoreEntry[]>>;
  selectedCharacterId?: string | null;
  onSelectCharacter?: (character: Character | null) => void;
  onRequestRefreshAll: () => void;
  refreshSeq: number;
}

export function EditorSidebar({
  effectiveNovelId,
  novel,
  volumes,
  chapters,
  chaptersLoaded,
  characters,
  charactersLoaded,
  lore,
  loadError,
  activeChapter,
  activeTab,
  onTabChange,
  isDraftLocked,
  onSwitchBlocked,
  onSelectChapter,
  onNovelUpdated,
  onNovelCreated,
  onVolumesChange,
  onChaptersChange,
  onActiveChapterUpdated,
  onActiveChapterDeleted,
  onCharactersChange,
  onLoreChange,
  selectedCharacterId,
  onSelectCharacter,
  onRequestRefreshAll,
  refreshSeq,
}: EditorSidebarProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Extra domain states owned by Sidebar (Outline, Relations, KnowledgeDocs, MediaAssets)
  const [outlineNodes, setOutlineNodes] = useState<OutlineNode[]>([]);
  const [beats, setBeats] = useState<OutlineBeat[]>([]);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [clues, setClues] = useState<OutlineClue[]>([]);
  const [relations, setRelations] = useState<WorldRelation[]>([]);
  const [knowledgeDocs, setKnowledgeDocs] = useState<KnowledgeDoc[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [extraLoading, setExtraLoading] = useState(false);
  const [extraError, setExtraError] = useState<unknown>(null);

  // Create Novel Modal (for empty workspace mode when !effectiveNovelId)
  const [createNovelOpen, setCreateNovelOpen] = useState(false);
  const [newNovelTitle, setNewNovelTitle] = useState("");
  const [newNovelCategory, setNewNovelCategory] = useState("玄幻");
  const [newNovelSummary, setNewNovelSummary] = useState("");
  const [creatingNovel, setCreatingNovel] = useState(false);

  const loadExtraDomains = useCallback(async () => {
    if (!effectiveNovelId) {
      setOutlineNodes([]);
      setBeats([]);
      setScenes([]);
      setClues([]);
      setRelations([]);
      setKnowledgeDocs([]);
      setMediaAssets([]);
      setExtraError(null);
      return;
    }
    setExtraLoading(true);
    setExtraError(null);
    try {
      const [nodesRes, cluesRes, relRes, docsRes, mediaRes] = await Promise.allSettled([
        api.outline.listNodes(effectiveNovelId, 100),
        api.outline.listClues(effectiveNovelId, 100),
        api.worldview.listRelations(effectiveNovelId, 100),
        api.content.listKnowledgeDocs({ novelId: effectiveNovelId, scope: "all", limit: 100 }),
        api.content.listMedia(effectiveNovelId, { limit: 100 }),
      ]);

      let loadedChapterNodes: OutlineNode[] = [];
      if (nodesRes.status === "fulfilled") {
        setOutlineNodes(nodesRes.value);
        loadedChapterNodes = nodesRes.value.filter((n) => n.level === "chapter");
      }
      if (cluesRes.status === "fulfilled") setClues(cluesRes.value);
      if (relRes.status === "fulfilled") setRelations(relRes.value);
      if (docsRes.status === "fulfilled") setKnowledgeDocs(docsRes.value);
      if (mediaRes.status === "fulfilled") setMediaAssets(mediaRes.value);

      // Load beats & scenes per chapter node (backend requires ?node_id=...)
      if (loadedChapterNodes.length > 0) {
        const beatPromises = loadedChapterNodes.map((n) => api.outline.listBeats(effectiveNovelId, n.id, 100));
        const scenePromises = loadedChapterNodes.map((n) => api.outline.listScenes(effectiveNovelId, n.id, 100));
        const [beatResults, sceneResults] = await Promise.all([
          Promise.allSettled(beatPromises),
          Promise.allSettled(scenePromises),
        ]);
        const nextBeats: OutlineBeat[] = [];
        for (const r of beatResults) {
          if (r.status === "fulfilled") nextBeats.push(...r.value);
        }
        const nextScenes: Scene[] = [];
        for (const r of sceneResults) {
          if (r.status === "fulfilled") nextScenes.push(...r.value);
        }
        setBeats(nextBeats);
        setScenes(nextScenes);
      } else if (nodesRes.status === "fulfilled") {
        setBeats([]);
        setScenes([]);
      }

      const firstFail = [nodesRes, cluesRes, relRes, docsRes, mediaRes].find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );
      if (firstFail) {
        setExtraError(firstFail.reason);
      }
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_load_extra_failed", err);
      setExtraError(err);
    } finally {
      setExtraLoading(false);
    }
  }, [api, effectiveNovelId]);

  useEffect(() => {
    void loadExtraDomains();
  }, [loadExtraDomains, refreshSeq]);

  const handleCreateNovel = async () => {
    if (!newNovelTitle.trim()) return;
    setCreatingNovel(true);
    try {
      const created = await api.content.createNovel({
        title: newNovelTitle.trim(),
        category: newNovelCategory.trim() || "玄幻",
        summary: newNovelSummary.trim(),
        target_words: 200000,
      });
      setCreateNovelOpen(false);
      setNewNovelTitle("");
      setNewNovelSummary("");
      toast.success(`已创建作品：${created.title}`);
      onNovelCreated(created.id);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_create_novel_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingNovel(false);
    }
  };

  const settingsCount = characters.length + lore.length + relations.length;
  const outlineCount = outlineNodes.length + beats.length + scenes.length + clues.length;
  const catalogCount = chapters.length;
  const docsCount = knowledgeDocs.length + mediaAssets.length;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* 4-Tab Bar */}
      <div className="h-10 border-b border-[var(--border-subtle)] flex items-center px-1.5 text-xs gap-0.5 shrink-0">
        {(
          [
            { key: "settings", label: `设定 (${settingsCount})` },
            { key: "outline", label: `章纲 (${outlineCount})` },
            { key: "catalog", label: `目录 (${catalogCount})` },
            { key: "docs", label: `文档 (${docsCount})` },
          ] as Array<{ key: EditorSidebarTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => onTabChange(tab.key)}
            className={cn(
              "flex-1 py-2 text-center border-b-2 transition-colors cursor-pointer tabular-nums truncate px-0.5",
              activeTab === tab.key
                ? "font-semibold text-[var(--action-primary)] border-[var(--action-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Search + Refresh Bar */}
      {effectiveNovelId && (
        <div className="p-2.5 pb-2 border-b border-[var(--border-subtle)] flex items-center gap-1.5 shrink-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setDebouncedSearch(searchInput);
              }}
              placeholder="搜索目录、设定、章纲、文档..."
              aria-label="搜索侧边栏数据"
              className="w-full h-8 rounded-lg pl-8 pr-7 text-xs bg-[var(--bg-paper)] border border-[var(--border-control)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)] transition-colors"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput("");
                  setDebouncedSearch("");
                }}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              onRequestRefreshAll();
              void loadExtraDomains();
            }}
            title="刷新全部侧栏数据"
            aria-label="刷新全部侧栏数据"
            className="h-8 w-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", extraLoading && "animate-spin")} />
          </button>
        </div>
      )}

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto p-2 text-xs">
        {!effectiveNovelId ? (
          <div className="p-5 text-center space-y-3 my-4 rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-subtle)]/30">
            <BookPlus className="w-7 h-7 mx-auto text-[var(--action-primary)]/80" />
            <div className="space-y-1">
              <p className="font-semibold text-[var(--text-primary)]">尚未绑定作品</p>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                你可以在右侧让多智能体策划立项并自动建书，或直接手动创建作品以解锁目录、章纲、设定与知识库管理。
              </p>
            </div>
            <Button
              size="sm"
              variant="primary"
              icon={<BookPlus className="w-3.5 h-3.5" />}
              onClick={() => setCreateNovelOpen(true)}
            >
              新建作品
            </Button>
          </div>
        ) : (
          <>
            {extraError != null && (
              <div className="mb-2">
                <ErrorPresenter error={extraError} variant="inline" onRetry={() => void loadExtraDomains()} />
              </div>
            )}

            {activeTab === "catalog" && (
              <SidebarCatalogTab
                effectiveNovelId={effectiveNovelId}
                volumes={volumes}
                chapters={chapters}
                chaptersLoaded={chaptersLoaded}
                loadError={loadError}
                activeChapter={activeChapter}
                searchQuery={debouncedSearch}
                isDraftLocked={isDraftLocked}
                onSwitchBlocked={onSwitchBlocked}
                onSelectChapter={onSelectChapter}
                onVolumesChange={onVolumesChange}
                onChaptersChange={onChaptersChange}
                onActiveChapterUpdated={onActiveChapterUpdated}
                onActiveChapterDeleted={onActiveChapterDeleted}
                onRequestRefreshAll={onRequestRefreshAll}
              />
            )}

            {activeTab === "outline" && (
              <SidebarOutlineTab
                effectiveNovelId={effectiveNovelId}
                novel={novel}
                volumes={volumes}
                chapters={chapters}
                characters={characters}
                lore={lore}
                nodes={outlineNodes}
                beats={beats}
                scenes={scenes}
                clues={clues}
                loading={extraLoading}
                searchQuery={debouncedSearch}
                onNodesChange={setOutlineNodes}
                onBeatsChange={setBeats}
                onScenesChange={setScenes}
                onCluesChange={setClues}
              />
            )}

            {activeTab === "settings" && (
              <SidebarWorldviewTab
                effectiveNovelId={effectiveNovelId}
                novel={novel}
                characters={characters}
                charactersLoaded={charactersLoaded}
                lore={lore}
                relations={relations}
                loadingExtra={extraLoading}
                searchQuery={debouncedSearch}
                selectedCharacterId={selectedCharacterId}
                onSelectCharacter={onSelectCharacter}
                onNovelUpdated={onNovelUpdated}
                onCharactersChange={onCharactersChange}
                onLoreChange={onLoreChange}
                onRelationsChange={setRelations}
              />
            )}

            {activeTab === "docs" && (
              <SidebarDocsTab
                effectiveNovelId={effectiveNovelId}
                docs={knowledgeDocs}
                mediaAssets={mediaAssets}
                loading={extraLoading}
                searchQuery={debouncedSearch}
                onDocsChange={setKnowledgeDocs}
                onMediaChange={setMediaAssets}
              />
            )}
          </>
        )}
      </div>

      {/* Create Novel Modal */}
      <Modal
        open={createNovelOpen}
        onClose={() => { if (!creatingNovel) setCreateNovelOpen(false); }}
        title="创建新作品"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={creatingNovel} onClick={() => setCreateNovelOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingNovel}
              disabled={!newNovelTitle.trim()}
              onClick={handleCreateNovel}
            >
              创建并进入
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">作品标题 *</label>
            <Input
              value={newNovelTitle}
              onChange={(e) => setNewNovelTitle(e.target.value)}
              onPressEnter={handleCreateNovel}
              placeholder="例如：诛仙：科学修仙录"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">题材分类</label>
            <Input
              value={newNovelCategory}
              onChange={(e) => setNewNovelCategory(e.target.value)}
              placeholder="玄幻 / 仙侠 / 科幻"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">作品简介</label>
            <Textarea
              rows={3}
              value={newNovelSummary}
              onChange={(e) => setNewNovelSummary(e.target.value)}
              placeholder="简要描述核心设定与主线方向"
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
