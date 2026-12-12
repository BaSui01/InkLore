import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  BookMarked,
  BookOpenText,
  CalendarClock,
  Check,
  Compass,
  Feather,
  GitFork,
  Hash,
  Library,
  Network,
  PenLine,
  ScrollText,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Users,
  X,
} from "lucide-react";
import { Badge, Button, Input, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type {
  Chapter,
  Character,
  LoreCategory,
  LoreEntry,
  MediaAsset,
  Novel,
  WorldRelation,
} from "@inklore/contracts";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";
import type { CenterWorkspaceSelection } from "./workspaceSelection";
import { InlineEditableBlock } from "./InlineEditableBlock";
import { RichMarkdownEditor } from "./RichMarkdownEditor";
import { VisualAssetFrame } from "./VisualAssetFrame";

export interface WorldviewDetailPanelProps {
  mode: "book" | "lore" | "relation";
  novelId: string;
  novel: Novel | null;
  loreItem?: LoreEntry | null;
  relationItem?: WorldRelation | null;
  characters: Character[];
  chapters?: Chapter[];
  allLore: LoreEntry[];
  relations: WorldRelation[];
  mediaAssets?: MediaAsset[];
  activeChapterTitle?: string;
  onBackToEditor?: () => void;
  onNovelUpdated: (updated: Novel) => void;
  onLoreUpdated: (updated: LoreEntry) => void;
  onRelationUpdated: (updated: WorldRelation) => void;
  onCollaborateWorldview?: (context: {
    mode: "book" | "lore" | "relation";
    title: string;
    prompt: string;
  }) => void;
  onMediaGenerated?: () => void;
  onSelectCenter: (selection: CenterWorkspaceSelection) => void;
}

const LORE_CATEGORY_OPTIONS: Array<{ value: LoreCategory; label: string }> = [
  { value: "faction", label: "势力组织" },
  { value: "place", label: "地理疆域" },
  { value: "system", label: "修炼/规则体系" },
  { value: "item", label: "神兵法宝" },
  { value: "history", label: "历史纪年" },
  { value: "other", label: "其他设定" },
];

const NOVEL_CATEGORY_SUGGESTIONS = ["玄幻", "仙侠", "科幻", "都市", "悬疑", "历史", "奇幻", "轻小说"];

function normalizeLoreCategory(cat: string | undefined): LoreCategory {
  if (
    cat === "faction" ||
    cat === "place" ||
    cat === "system" ||
    cat === "item" ||
    cat === "history" ||
    cat === "other"
  ) {
    return cat;
  }
  if (cat === "power_system") return "system";
  if (cat === "geography") return "place";
  return "other";
}

function loreCategoryLabel(cat: string | undefined): string {
  switch (normalizeLoreCategory(cat)) {
    case "faction":
      return "势力组织";
    case "place":
      return "地理疆域";
    case "system":
      return "规则体系";
    case "item":
      return "神兵法宝";
    case "history":
      return "历史纪年";
    default:
      return "其他设定";
  }
}

export function WorldviewDetailPanel({
  mode,
  novelId,
  novel,
  loreItem,
  relationItem,
  characters,
  chapters = [],
  allLore,
  relations,
  mediaAssets = [],
  onNovelUpdated,
  onLoreUpdated,
  onRelationUpdated,
  onCollaborateWorldview,
  onMediaGenerated,
  onSelectCenter,
}: WorldviewDetailPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds } = useWorkspaceSync();

  const novelRef = useRef(novel);
  novelRef.current = novel;

  const patchNovelField = useCallback(
    async (
      patch: Partial<{
        logline: string;
        summary: string;
        tone: string;
        narrative_pov: string;
        target_audience: string;
        cover_file_id: string | null;
        cover_prompt: string;
      }>,
      diagKey: string
    ) => {
      const cur = novelRef.current;
      if (!cur) return;
      try {
        const updated = await api.content.updateNovel(cur.id, {
          expected_revision: cur.revision,
          title: cur.title,
          summary: patch.summary !== undefined ? patch.summary : cur.summary || "",
          category: cur.category || "未分类",
          target_words: cur.target_words ?? 100000,
          target_completion_date: cur.target_completion_date || null,
          logline: patch.logline !== undefined ? patch.logline : cur.logline || "",
          tags: cur.tags || [],
          tone: patch.tone !== undefined ? patch.tone : cur.tone || "",
          narrative_pov:
            patch.narrative_pov !== undefined ? patch.narrative_pov : cur.narrative_pov || "",
          target_audience:
            patch.target_audience !== undefined
              ? patch.target_audience
              : cur.target_audience || "",
          cover_file_id:
            patch.cover_file_id !== undefined ? patch.cover_file_id : cur.cover_file_id ?? null,
          cover_prompt:
            patch.cover_prompt !== undefined ? patch.cover_prompt : cur.cover_prompt ?? "",
        });
        novelRef.current = updated;
        onNovelUpdated(updated);
      } catch (err) {
        reportSafeDiagnostic(diagKey, err);
        toast.error(safeErrorText(err, t));
        throw err;
      }
    },
    [api.content, onNovelUpdated, t, toast]
  );

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Book metadata form state
  const [novelTitle, setNovelTitle] = useState("");
  const [novelCategory, setNovelCategory] = useState("");
  const [novelTone, setNovelTone] = useState("");
  const [novelPov, setNovelPov] = useState("");
  const [novelAudience, setNovelAudience] = useState("");
  const [novelTargetWords, setNovelTargetWords] = useState("100000");
  const [novelTargetDate, setNovelTargetDate] = useState("");
  const [novelTags, setNovelTags] = useState("");

  // Lore metadata form state
  const [loreTitle, setLoreTitle] = useState("");
  const [loreCategory, setLoreCategory] = useState<LoreCategory>("system");
  const [loreStatus, setLoreStatus] = useState<"active" | "archived">("active");

  // Relation metadata form state
  const [relSubjectId, setRelSubjectId] = useState("");
  const [relObjectId, setRelObjectId] = useState("");
  const [relPredicate, setRelPredicate] = useState("");
  const [relWeight, setRelWeight] = useState("60");
  const [relStatus, setRelStatus] = useState<"active" | "retired">("active");

  const activeId =
    mode === "book" ? novel?.id ?? "" : mode === "lore" ? loreItem?.id ?? "" : relationItem?.id ?? "";
  const activeRevision =
    mode === "book"
      ? novel?.revision ?? 0
      : mode === "lore"
        ? loreItem?.revision ?? 0
        : relationItem?.revision ?? 0;

  useEffect(() => {
    setSettingsOpen(false);
    if (mode === "book" && novel) {
      setNovelTitle(novel.title);
      setNovelCategory(novel.category || "");
      setNovelTone(novel.tone || "");
      setNovelPov(novel.narrative_pov || "");
      setNovelAudience(novel.target_audience || "");
      setNovelTargetWords(String(novel.target_words ?? 100000));
      setNovelTargetDate(novel.target_completion_date || "");
      setNovelTags((novel.tags ?? []).join(", "));
    } else if (mode === "lore" && loreItem) {
      setLoreTitle(loreItem.title);
      setLoreCategory(normalizeLoreCategory(loreItem.category));
      setLoreStatus(loreItem.status === "archived" ? "archived" : "active");
    } else if (mode === "relation" && relationItem) {
      setRelSubjectId(relationItem.subject_id);
      setRelObjectId(relationItem.object_id);
      setRelPredicate(relationItem.predicate);
      setRelWeight(String(relationItem.weight));
      setRelStatus(relationItem.status === "retired" ? "retired" : "active");
    }
  }, [mode, activeId, activeRevision]);

  const entityOptions = useMemo(() => {
    const chars = characters.map((c) => ({ id: c.id, kind: "character" as const, label: `[角色] ${c.name}`, name: c.name }));
    const lores = allLore.map((l) => ({ id: l.id, kind: "lore" as const, label: `[设定] ${l.title}`, name: l.title }));
    return [...chars, ...lores];
  }, [characters, allLore]);

  const entityById = useMemo(() => {
    const map = new Map<string, { id: string; kind: "character" | "lore"; name: string }>();
    for (const item of entityOptions) map.set(item.id, item);
    return map;
  }, [entityOptions]);

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      if (mode === "book" && novel) {
        if (!novelTitle.trim()) return;
        const targetWords = Math.max(0, Math.min(100000000, Math.round(Number(novelTargetWords) || 0)));
        const parsedTags = novelTags
          .split(/[,，\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const updated = await api.content.updateNovel(novel.id, {
          expected_revision: novel.revision,
          title: novelTitle.trim(),
          summary: (novel.summary || "").trim(),
          category: novelCategory.trim() || "未分类",
          target_words: targetWords,
          target_completion_date: novelTargetDate.trim() || null,
          logline: (novel.logline || "").trim(),
          tags: parsedTags,
          tone: novelTone.trim(),
          narrative_pov: novelPov.trim(),
          target_audience: novelAudience.trim(),
          cover_file_id: novel.cover_file_id ?? null,
          cover_prompt: novel.cover_prompt ?? "",
        });
        onNovelUpdated(updated);
        toast.success("已更新书籍档案属性");
      } else if (mode === "lore" && loreItem) {
        if (!loreTitle.trim()) return;
        const updated = await api.worldview.updateLore(loreItem.id, {
          expected_revision: loreItem.revision,
          title: loreTitle.trim().slice(0, 120),
          description: (loreItem.description || loreItem.content || "").trim(),
          category: loreCategory,
          status: loreStatus,
          portrait_file_id: loreItem.portrait_file_id ?? null,
          profile: loreItem.profile || {},
        });
        onLoreUpdated(updated);
        toast.success(`已更新词条属性：${updated.title}`);
      } else if (mode === "relation" && relationItem) {
        if (!relSubjectId || !relObjectId || !relPredicate.trim()) return;
        const weight = Math.max(0, Math.min(100, Math.round(Number(relWeight) || 0)));
        const updated = await api.worldview.updateRelation(relationItem.id, {
          expected_revision: relationItem.revision,
          subject_id: relSubjectId,
          predicate: relPredicate.trim().slice(0, 60),
          object_id: relObjectId,
          description: (relationItem.description || "").trim().slice(0, 2000),
          weight,
          status: relStatus,
        });
        onRelationUpdated(updated);
        toast.success("已更新关系属性");
      }
      setSettingsOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.worldview_panel_save_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSaving(false);
    }
  };

  const renderEntityButton = (id: string) => {
    const ent = entityById.get(id);
    if (!ent) return <span className="font-semibold text-[var(--text-primary)]">{id.slice(0, 8)}</span>;
    return (
      <button
        type="button"
        onClick={() =>
          onSelectCenter(
            ent.kind === "character"
              ? { kind: "character", id: ent.id }
              : { kind: "lore", id: ent.id }
          )
        }
        className="font-semibold text-[var(--action-primary)] hover:underline cursor-pointer"
      >
        {ent.name}
      </button>
    );
  };

  const headerTitle =
    mode === "book"
      ? novel?.title || "书籍设定"
      : mode === "lore"
        ? loreItem?.title || "世界观词条"
        : relationItem
          ? `${entityById.get(relationItem.subject_id)?.name || "主体"} · ${relationItem.predicate} · ${entityById.get(relationItem.object_id)?.name || "客体"}`
          : "关系详情";

  const loreRelations = useMemo(() => {
    if (mode !== "lore" || !loreItem) return [];
    return relations.filter((r) => r.subject_id === loreItem.id || r.object_id === loreItem.id);
  }, [mode, loreItem, relations]);

  const loreProfileEntries = useMemo(() => {
    if (!loreItem?.profile) return [];
    return Object.entries(loreItem.profile).filter(([, v]) => typeof v === "string" && v.trim());
  }, [loreItem]);

  const activeSyncId =
    mode === "lore"
      ? loreItem?.id
      : mode === "relation"
        ? relationItem?.id
        : novel?.id;
  const isSyncedHighlight = Boolean(activeSyncId && highlightedIds[activeSyncId]);

  const handleTriggerAiOptimize = () => {
    if (!onCollaborateWorldview) return;
    if (mode === "lore" && loreItem) {
      onCollaborateWorldview({
        mode,
        title: loreItem.title,
        prompt: `请结合全书设定、章节上下文与关联人物，推演并核查世界观词条《${loreItem.title}》（分类：${loreCategoryLabel(loreItem.category)}）是否存在规则漏洞或前后冲突，提出补充维度并可直接调用世界观工具更新完善该词条。`,
      });
    } else if (mode === "relation" && relationItem) {
      onCollaborateWorldview({
        mode,
        title: headerTitle,
        prompt: `请结合已确认的章节与人物设定，核查关系链「${headerTitle}」的因果依据、羁绊张力演变与后续伏笔空间，给出深化建议或直接调用世界观工具完善关系描述。`,
      });
    } else if (novel) {
      onCollaborateWorldview({
        mode: "book",
        title: novel.title,
        prompt: `请结合全书既有设定与章节进展，审视作品《${novel.title}》的核心卖点、基调设定与主线方向，给出深化优化建议。`,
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
      {/* Top Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/45 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
              {mode === "book" ? (
                <BookOpenText className="w-4 h-4" />
              ) : mode === "lore" ? (
                <BookMarked className="w-4 h-4" />
              ) : (
                <GitFork className="w-4 h-4" />
              )}
            </span>
            <h2 className="truncate text-base font-bold text-[var(--text-primary)]">{headerTitle}</h2>
            {mode === "book" && novel && (
              <Badge size="sm" variant="secondary" className="gap-1">
                <Tag className="w-3 h-3" />
                <span>{novel.category || "未分类"}</span>
              </Badge>
            )}
            {mode === "lore" && loreItem && (
              <>
                <Badge size="sm" variant="secondary">
                  {loreCategoryLabel(loreItem.category)}
                </Badge>
                {loreItem.status === "archived" && (
                  <Badge size="sm" variant="warning">
                    已归档
                  </Badge>
                )}
              </>
            )}
            {mode === "relation" && relationItem?.status === "retired" && (
              <Badge size="sm" variant="warning">
                已停用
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
          {onCollaborateWorldview && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              onClick={handleTriggerAiOptimize}
            >
              {t("detailPanel.aiOptimizeWorldview")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={<Network className="w-3.5 h-3.5" />}
            onClick={() => onSelectCenter({ kind: "worldview_graph" })}
          >
            全书关系图谱
          </Button>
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
        {mode === "book" && novel && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">作品书名 *</label>
                    <Input value={novelTitle} onChange={(e) => setNovelTitle(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">题材分类</label>
                    <Input
                      value={novelCategory}
                      onChange={(e) => setNovelCategory(e.target.value)}
                      list="center-novel-cat-opts"
                    />
                    <datalist id="center-novel-cat-opts">
                      {NOVEL_CATEGORY_SUGGESTIONS.map((item) => (
                        <option key={item} value={item} />
                      ))}
                    </datalist>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">目标字数</label>
                    <Input
                      type="number"
                      min={0}
                      value={novelTargetWords}
                      onChange={(e) => setNovelTargetWords(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">预计完本日期</label>
                    <Input
                      type="date"
                      value={novelTargetDate}
                      onChange={(e) => setNovelTargetDate(e.target.value)}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">基调文风</label>
                    <Input value={novelTone} onChange={(e) => setNovelTone(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">叙事视角</label>
                    <Input value={novelPov} onChange={(e) => setNovelPov(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">目标读者</label>
                    <Input value={novelAudience} onChange={(e) => setNovelAudience(e.target.value)} />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">作品标签（逗号分隔）</label>
                  <Input value={novelTags} onChange={(e) => setNovelTags(e.target.value)} />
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
              <div className="@container flex flex-col gap-5 items-start">
                <div className="w-full flex flex-col @[560px]:flex-row gap-5 items-start">
                  <VisualAssetFrame
                    novelId={novelId}
                    fileId={novel.cover_file_id}
                    title={novel.title}
                    generateLabel="AI 生成封面"
                    emptyLabel="暂无书籍封面"
                    mediaAssets={mediaAssets}
                    onMediaGenerated={onMediaGenerated}
                    buildDefaultPrompt={() =>
                      [
                        novel.cover_prompt?.trim(),
                        novel.title ? `小说《${novel.title}》竖版精装封面` : "",
                        novel.category ? `题材：${novel.category}` : "",
                        novel.tone ? `氛围基调：${novel.tone}` : "",
                        novel.logline || novel.summary || "",
                      ]
                        .filter(Boolean)
                        .join("，")
                    }
                    onBoundFileId={async (nextFileId, promptUsed) => {
                      await patchNovelField(
                        {
                          cover_file_id: nextFileId,
                          cover_prompt: promptUsed ?? novel.cover_prompt ?? "",
                        },
                        "creator.book_cover_bind_failed"
                      );
                    }}
                  />

                  <div className="flex-1 min-w-0 w-full space-y-4">
                    {(() => {
                      const draftWordsTotal = chapters.reduce((acc, ch) => acc + (ch.word_count || 0), 0);
                      const displayedWords = Math.max(novel.word_count || 0, draftWordsTotal);
                      const progressPct =
                        novel.target_words > 0
                          ? Math.min(100, Math.round((displayedWords / novel.target_words) * 100))
                          : 0;
                      const showDraftHint = novel.word_count === 0 && draftWordsTotal > 0;
                      return (
                        <div className="grid grid-cols-1 @[420px]:grid-cols-2 gap-3">
                          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-3.5 tabular-nums transition-colors hover:border-[var(--border-control)]">
                            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--text-muted)]">
                              <span className="inline-flex items-center gap-1.5">
                                <PenLine className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                                <span>写作字数进度</span>
                              </span>
                              {showDraftHint ? (
                                <span className="text-[10px] font-normal text-[var(--text-muted)]">
                                  含草稿 {chapters.length} 章
                                </span>
                              ) : novel.target_words > 0 ? (
                                <span className="font-mono text-[10.5px]">{progressPct}%</span>
                              ) : null}
                            </div>
                            <div className="mt-1.5 text-sm font-mono font-bold text-[var(--text-primary)]">
                              {displayedWords.toLocaleString()} / {novel.target_words.toLocaleString()} 字
                            </div>
                            {novel.target_words > 0 && (
                              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]/70">
                                <div
                                  className="h-full rounded-full bg-[var(--action-primary)] transition-all"
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                            )}
                          </div>

                          <InlineEditableBlock
                            label="基调文风"
                            icon={<Feather className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                            value={novel.tone || ""}
                            emptyText="填写基调与文风..."
                            minRows={1}
                            className="p-3.5 sm:p-3.5 space-y-1"
                            onSave={(nextTone) =>
                              patchNovelField(
                                { tone: nextTone.trim() },
                                "creator.book_tone_inline_save_failed"
                              )
                            }
                          />

                          <InlineEditableBlock
                            label="叙事视角"
                            icon={<Compass className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                            value={novel.narrative_pov || ""}
                            emptyText="填写叙事视角..."
                            minRows={1}
                            className="p-3.5 sm:p-3.5 space-y-1"
                            onSave={(nextPov) =>
                              patchNovelField(
                                { narrative_pov: nextPov.trim() },
                                "creator.book_pov_inline_save_failed"
                              )
                            }
                          />

                          <InlineEditableBlock
                            label="目标读者"
                            icon={<Users className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                            headerExtra={
                              novel.target_completion_date ? (
                                <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)]">
                                  <CalendarClock className="w-3 h-3" />
                                  {novel.target_completion_date}
                                </span>
                              ) : null
                            }
                            value={novel.target_audience || ""}
                            emptyText="填写目标读者画像..."
                            minRows={1}
                            className="p-3.5 sm:p-3.5 space-y-1"
                            onSave={(nextAudience) =>
                              patchNovelField(
                                { target_audience: nextAudience.trim() },
                                "creator.book_audience_inline_save_failed"
                              )
                            }
                          />
                        </div>
                      );
                    })()}

                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-2.5 py-1 tabular-nums">
                        <Users className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                        <span>角色</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)]">{characters.length}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-2.5 py-1 tabular-nums">
                        <Library className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                        <span>设定词条</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)]">{allLore.length}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectCenter({ kind: "worldview_graph" })}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-2.5 py-1 tabular-nums transition-colors hover:border-[var(--action-primary)]/40 hover:text-[var(--action-primary)] cursor-pointer"
                      >
                        <Network className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                        <span>关系连线</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)]">{relations.length}</span>
                      </button>
                    </div>

                    <InlineEditableBlock
                      label="核心卖点"
                      icon={<Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                      value={novel.logline || ""}
                      emptyText="暂未填写一句话核心卖点，点击此处直接填写..."
                      minRows={2}
                      onSave={(nextLogline) =>
                        patchNovelField(
                          { logline: nextLogline.trim() },
                          "creator.book_logline_inline_save_failed"
                        )
                      }
                    />
                  </div>
                </div>
              </div>

              <RichMarkdownEditor
                label="书籍简介与大纲导读"
                icon={<ScrollText className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                value={novel.summary || ""}
                emptyText="暂未填写书籍简介，点击此处直接撰写..."
                minRows={8}
                onSave={(nextSummary) =>
                  patchNovelField(
                    { summary: nextSummary.trim() },
                    "creator.book_summary_inline_save_failed"
                  )
                }
              />

              {(novel.tags?.length || 0) > 0 && (
                <div className="flex flex-wrap gap-2">
                  {(novel.tags || []).map((tag) => (
                    <Badge key={tag} size="sm" variant="outline" className="gap-1">
                      <Hash className="w-3 h-3 text-[var(--text-muted)]" />
                      <span>{tag}</span>
                    </Badge>
                  ))}
                </div>
              )}
            </div>
        )}

        {mode === "lore" && loreItem && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">词条标题 *</label>
                    <Input value={loreTitle} onChange={(e) => setLoreTitle(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">设定分类</label>
                    <select
                      value={loreCategory}
                      onChange={(e) => setLoreCategory(e.target.value as LoreCategory)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      {LORE_CATEGORY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">词条状态</label>
                    <select
                      value={loreStatus}
                      onChange={(e) => setLoreStatus(e.target.value === "archived" ? "archived" : "active")}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="active">活跃</option>
                      <option value="archived">已归档</option>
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

            <div className="flex flex-col sm:flex-row gap-5 items-start">
              <VisualAssetFrame
                novelId={novelId}
                fileId={loreItem.portrait_file_id}
                title={loreItem.title}
                generateLabel="AI 生成设定图"
                emptyLabel="暂无设定配图"
                mediaAssets={mediaAssets}
                onMediaGenerated={onMediaGenerated}
                buildDefaultPrompt={() =>
                  [
                    `世界观概念设定图：${loreItem.title}`,
                    loreCategoryLabel(loreItem.category),
                    loreItem.description || loreItem.content || "",
                  ]
                    .filter(Boolean)
                    .join("，")
                }
                onBoundFileId={async (nextFileId) => {
                  const updated = await api.worldview.updateLore(loreItem.id, {
                    expected_revision: loreItem.revision,
                    title: loreItem.title,
                    description: loreItem.description || loreItem.content || "",
                    category: normalizeLoreCategory(loreItem.category),
                    status: loreItem.status === "archived" ? "archived" : "active",
                    portrait_file_id: nextFileId,
                    profile: loreItem.profile || {},
                  });
                  onLoreUpdated(updated);
                }}
              />
              <RichMarkdownEditor
                label="世界观词条内容"
                icon={<ScrollText className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                value={loreItem.description || loreItem.content || ""}
                emptyText="暂无详细设定描述，点击此处直接撰写..."
                minRows={8}
                className="flex-1 min-w-0 w-full"
                onSave={async (nextDesc) => {
                  try {
                    const updated = await api.worldview.updateLore(loreItem.id, {
                      expected_revision: loreItem.revision,
                      title: loreItem.title,
                      description: nextDesc.trim(),
                      category: normalizeLoreCategory(loreItem.category),
                      status: loreItem.status === "archived" ? "archived" : "active",
                      portrait_file_id: loreItem.portrait_file_id ?? null,
                      profile: loreItem.profile || {},
                    });
                    onLoreUpdated(updated);
                  } catch (err) {
                    reportSafeDiagnostic("creator.lore_inline_save_failed", err);
                    toast.error(safeErrorText(err, t));
                    throw err;
                  }
                }}
              />
            </div>

              {loreProfileEntries.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {loreProfileEntries.map(([key, val]) => (
                    <div
                      key={key}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3.5 space-y-1"
                    >
                      <div className="text-[11px] font-semibold text-[var(--text-muted)]">{key}</div>
                      <div className="text-sm text-[var(--text-primary)] whitespace-pre-wrap">
                        {String(val)}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {loreRelations.length > 0 && (
                <section className="space-y-2.5">
                  <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                    <GitFork className="w-3.5 h-3.5" />
                    <span>关联图谱 ({loreRelations.length})</span>
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {loreRelations.map((rel) => (
                      <div
                        key={rel.id}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-3 space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          {renderEntityButton(rel.subject_id)}
                          <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                          <button
                            type="button"
                            onClick={() => onSelectCenter({ kind: "relation", id: rel.id })}
                            className="cursor-pointer"
                          >
                            <Badge size="sm" variant="default">
                              {rel.predicate}
                            </Badge>
                          </button>
                          <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                          {renderEntityButton(rel.object_id)}
                        </div>
                        {rel.description && (
                          <p className="text-xs text-[var(--text-secondary)]">{rel.description}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
        )}

        {mode === "relation" && relationItem && (
          <div className="w-full space-y-6 select-text">
            {settingsOpen && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">主体</label>
                    <select
                      value={relSubjectId}
                      onChange={(e) => setRelSubjectId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      {entityOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">关系谓词 *</label>
                    <Input value={relPredicate} onChange={(e) => setRelPredicate(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">客体</label>
                    <select
                      value={relObjectId}
                      onChange={(e) => setRelObjectId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      {entityOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">羁绊强度 (0-100)</label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={relWeight}
                      onChange={(e) => setRelWeight(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">关系状态</label>
                    <select
                      value={relStatus}
                      onChange={(e) => setRelStatus(e.target.value === "retired" ? "retired" : "active")}
                      className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)]"
                    >
                      <option value="active">活跃</option>
                      <option value="retired">已停用</option>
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

            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2.5 text-base">
                {renderEntityButton(relationItem.subject_id)}
                <ArrowRight className="w-4 h-4 text-[var(--text-muted)]" />
                <Badge size="md" variant="info">
                  {relationItem.predicate}
                </Badge>
                <ArrowRight className="w-4 h-4 text-[var(--text-muted)]" />
                {renderEntityButton(relationItem.object_id)}
              </div>
              <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-[var(--text-muted)]">
                <span>羁绊强度</span>
                <span className="font-bold text-[var(--text-primary)]">{relationItem.weight}/100</span>
              </div>
            </section>

            <RichMarkdownEditor
              label="关系脉络与背景说明"
              icon={<ScrollText className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              value={relationItem.description || ""}
              emptyText="暂无关系说明，点击此处直接撰写..."
              minRows={7}
              onSave={async (nextDesc) => {
                try {
                  const updated = await api.worldview.updateRelation(relationItem.id, {
                    expected_revision: relationItem.revision,
                    subject_id: relationItem.subject_id,
                    predicate: relationItem.predicate,
                    object_id: relationItem.object_id,
                    description: nextDesc.trim().slice(0, 2000),
                    weight: relationItem.weight,
                    status: relationItem.status === "retired" ? "retired" : "active",
                  });
                  onRelationUpdated(updated);
                } catch (err) {
                  reportSafeDiagnostic("creator.relation_inline_save_failed", err);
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
