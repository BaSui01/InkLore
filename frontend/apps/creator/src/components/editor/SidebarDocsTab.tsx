import React, { useMemo, useRef, useState } from "react";
import { ChevronRight, FileCode2, FileUp, Image as ImageIcon, Pencil, Pin, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import {
  AuthenticatedImage,
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  ErrorPresenter,
  Input,
  Modal,
  SegmentedControl,
  Textarea,
  cn,
  useImeComposition,
  useToast,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";
import type { KnowledgeCategory, KnowledgeDoc, KnowledgeSearchResult, MediaAsset } from "@inklore/contracts";
import { isCenterSelectionActive, type CenterWorkspaceSelection } from "./workspaceSelection";

export type DocsSubTab = "knowledge" | "media";

export interface SidebarDocsTabProps {
  effectiveNovelId: string;
  docs: KnowledgeDoc[];
  mediaAssets: MediaAsset[];
  loading: boolean;
  searchQuery: string;
  centerSelection?: CenterWorkspaceSelection;
  onSelectCenter?: (selection: CenterWorkspaceSelection) => void;
  onDocsChange: React.Dispatch<React.SetStateAction<KnowledgeDoc[]>>;
  onMediaChange: React.Dispatch<React.SetStateAction<MediaAsset[]>>;
}

const DOC_CATEGORIES: Array<{ value: KnowledgeCategory; label: string }> = [
  { value: "world_doc", label: "世界设定集 (world_doc)" },
  { value: "style_bible", label: "文风圣经 (style_bible)" },
  { value: "research", label: "考据资料 (research)" },
  { value: "glossary", label: "术语表 (glossary)" },
  { value: "web_note", label: "网页摘录 (web_note)" },
];

function categoryLabel(cat: string): string {
  switch (cat) {
    case "style_bible":
      return "文风";
    case "research":
      return "考据";
    case "world_doc":
      return "设定集";
    case "glossary":
      return "术语";
    case "web_note":
      return "摘录";
    default:
      return cat;
  }
}

function mediaKindLabel(kind: string): string {
  switch (kind) {
    case "cover":
      return "封面";
    case "character_portrait":
      return "立绘";
    case "scene_art":
      return "场景";
    case "illustration":
      return "插图";
    default:
      return kind;
  }
}

function parseTags(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,，\n]+/)) {
    const t = part.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export function SidebarDocsTab({
  effectiveNovelId,
  docs,
  mediaAssets,
  loading,
  searchQuery,
  centerSelection,
  onSelectCenter,
  onDocsChange,
  onMediaChange,
}: SidebarDocsTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds } = useWorkspaceSync();

  const [subTab, setSubTab] = useState<DocsSubTab>("knowledge");

  // Doc Modal State
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<KnowledgeDoc | null>(null);
  const [docTitle, setDocTitle] = useState("");
  const [docCategory, setDocCategory] = useState<string>("world_doc");
  const [docScope, setDocScope] = useState<"novel" | "global">("novel");
  const [docPinned, setDocPinned] = useState(false);
  const [docTags, setDocTags] = useState("");
  const [docSourceUrl, setDocSourceUrl] = useState("");
  const [docContent, setDocContent] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);
  const [togglingPinId, setTogglingPinId] = useState<string | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<KnowledgeDoc | null>(null);
  const [docDeleting, setDocDeleting] = useState(false);

  // Media Preview / Delete
  const [previewMedia, setPreviewMedia] = useState<MediaAsset | null>(null);
  const [deletingMedia, setDeletingMedia] = useState<MediaAsset | null>(null);
  const [mediaDeleting, setMediaDeleting] = useState(false);
  const [failedMediaIds, setFailedMediaIds] = useState<Record<string, boolean>>({});

  // Import & Semantic Retrieval Drawer
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const testIme = useImeComposition();
  const [searchDrawerOpen, setSearchDrawerOpen] = useState(false);
  const [searchScope, setSearchScope] = useState<"novel" | "global">("novel");
  const [testQuery, setTestQuery] = useState("");
  const [testPinnedOnly, setTestPinnedOnly] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<KnowledgeSearchResult | null>(null);
  const [searchError, setSearchError] = useState<unknown>(null);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredDocs = useMemo(() => {
    const ordered = docs.toSorted((a, b) => Number(b.pinned) - Number(a.pinned));
    if (!normalizedQuery) return ordered;
    return ordered.filter(
      (d) =>
        d.title.toLowerCase().includes(normalizedQuery) ||
        d.content.toLowerCase().includes(normalizedQuery) ||
        d.tags.some((tag) => tag.toLowerCase().includes(normalizedQuery))
    );
  }, [docs, normalizedQuery]);

  const filteredMedia = useMemo(() => {
    if (!normalizedQuery) return mediaAssets;
    return mediaAssets.filter(
      (m) =>
        (m.caption || "").toLowerCase().includes(normalizedQuery) ||
        (m.prompt || "").toLowerCase().includes(normalizedQuery) ||
        m.kind.toLowerCase().includes(normalizedQuery)
    );
  }, [mediaAssets, normalizedQuery]);

  const openCreateDoc = () => {
    setEditingDoc(null);
    setDocTitle("");
    setDocCategory("world_doc");
    setDocScope("novel");
    setDocPinned(false);
    setDocTags("");
    setDocSourceUrl("");
    setDocContent("");
    setDocModalOpen(true);
  };

  const openEditDoc = (doc: KnowledgeDoc) => {
    setEditingDoc(doc);
    setDocTitle(doc.title);
    setDocCategory(doc.category || "world_doc");
    setDocScope(doc.novel_id ? "novel" : "global");
    setDocPinned(Boolean(doc.pinned));
    setDocTags((doc.tags || []).join(", "));
    setDocSourceUrl(doc.source_url || "");
    setDocContent(doc.content || "");
    setDocModalOpen(true);
  };

  const handleSaveDoc = async () => {
    if (!docTitle.trim() || !docContent.trim()) return;
    setSavingDoc(true);
    try {
      const tags = parseTags(docTags);
      if (editingDoc) {
        const updated = await api.content.updateKnowledgeDoc(editingDoc.id, {
          expected_revision: editingDoc.revision,
          category: docCategory,
          title: docTitle.trim(),
          content: docContent,
          source_url: docSourceUrl.trim(),
          tags,
          pinned: docPinned,
        });
        onDocsChange((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
        toast.success(`已更新文档：${updated.title}`);
      } else {
        const created = await api.content.createKnowledgeDoc(
          docScope === "novel" ? effectiveNovelId : null,
          {
            category: docCategory,
            title: docTitle.trim(),
            content: docContent,
            source_url: docSourceUrl.trim() || undefined,
            tags,
            pinned: docPinned,
          }
        );
        onDocsChange((prev) => [created, ...prev]);
        toast.success(`已创建文档：${created.title}`);
      }
      setDocModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_doc_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingDoc(false);
    }
  };

  const handleTogglePin = async (doc: KnowledgeDoc) => {
    setTogglingPinId(doc.id);
    try {
      const updated = await api.content.updateKnowledgeDoc(doc.id, {
        expected_revision: doc.revision,
        category: doc.category,
        title: doc.title,
        content: doc.content,
        source_url: doc.source_url,
        tags: doc.tags,
        pinned: !doc.pinned,
      });
      onDocsChange((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_toggle_pin_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setTogglingPinId(null);
    }
  };

  const handleDeleteDoc = async () => {
    if (!deletingDoc) return;
    setDocDeleting(true);
    try {
      const removedId = deletingDoc.id;
      await api.content.deleteKnowledgeDoc(removedId, deletingDoc.revision);
      onDocsChange((prev) => prev.filter((d) => d.id !== removedId));
      if (isCenterSelectionActive(centerSelection, "knowledge_doc", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingDoc(null);
      toast.success("知识文档已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_doc_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setDocDeleting(false);
    }
  };

  const handleDeleteMedia = async () => {
    if (!deletingMedia) return;
    setMediaDeleting(true);
    try {
      const removedId = deletingMedia.id;
      await api.content.deleteMedia(effectiveNovelId, removedId);
      onMediaChange((prev) => prev.filter((m) => m.id !== removedId));
      if (isCenterSelectionActive(centerSelection, "media_asset", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      if (previewMedia?.id === deletingMedia.id) setPreviewMedia(null);
      setDeletingMedia(null);
      toast.success("视觉素材已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_media_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setMediaDeleting(false);
    }
  };

  const handleImportTextFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const rawText = await file.text();
      setEditingDoc(null);
      setDocTitle(file.name.replace(/\.(txt|md)$/i, "").slice(0, 120));
      setDocCategory("research");
      setDocScope("novel");
      setDocPinned(false);
      setDocTags("");
      setDocSourceUrl("");
      setDocContent(rawText.slice(0, 200000));
      setDocModalOpen(true);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_import_doc_failed", err);
      toast.error(safeErrorText(err, t));
    }
  };

  const handleRunSearchTest = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = testQuery.trim();
    if (!q || searching) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.content.searchKnowledge({
        novel_id: searchScope === "novel" ? effectiveNovelId : null,
        query: q,
        pinned_only: testPinnedOnly || undefined,
        limit: 10,
      });
      setSearchResult(res);
    } catch (err) {
      setSearchError(err);
    } finally {
      setSearching(false);
    }
  };

  const handleSelectHitDoc = async (docId: string) => {
    const existing = docs.find((d) => d.id === docId);
    if (existing) {
      onSelectCenter?.({ kind: "knowledge_doc", id: existing.id });
      setSearchDrawerOpen(false);
      return;
    }
    try {
      const loaded = await api.content.getKnowledgeDoc(docId);
      onDocsChange((prev) => (prev.some((d) => d.id === loaded.id) ? prev : [loaded, ...prev]));
      onSelectCenter?.({ kind: "knowledge_doc", id: loaded.id });
      setSearchDrawerOpen(false);
    } catch (err) {
      setSearchError(err);
    }
  };

  return (
    <div className="space-y-2.5">
      <SegmentedControl
        size="sm"
        fullWidth
        ariaLabel="文档与视觉素材分类"
        value={subTab}
        onChange={setSubTab}
        options={[
          { value: "knowledge", label: `知识文档 ${docs.length}` },
          { value: "media", label: `视觉素材 ${mediaAssets.length}` },
        ]}
      />

      <button
        type="button"
        onClick={() => onSelectCenter?.({ kind: "inspiration" })}
        style={{
          background: isCenterSelectionActive(centerSelection, "inspiration")
            ? "linear-gradient(135deg, color-mix(in srgb, var(--action-primary) 16%, var(--bg-paper)), color-mix(in srgb, var(--action-primary) 6%, var(--bg-surface)))"
            : "linear-gradient(135deg, color-mix(in srgb, var(--action-primary) 10%, var(--bg-paper)), var(--bg-surface))",
        }}
        className={cn(
          "group w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-all cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40",
          isCenterSelectionActive(centerSelection, "inspiration")
            ? "border-[var(--action-primary)] shadow-xs"
            : "border-[var(--action-primary)]/28 hover:border-[var(--action-primary)]/70"
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/12 text-[var(--action-primary)] flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
            灵感拆书
          </span>
        </div>
        <ChevronRight
          className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:text-[var(--action-primary)] shrink-0 transition-transform group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      </button>

      {subTab === "knowledge" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-1 px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums truncate">
              资料 ({filteredDocs.length})
            </span>
            <div className="flex items-center gap-0.5 shrink-0">
              <input
                ref={importFileRef}
                type="file"
                accept=".txt,.md,text/plain,text/markdown"
                className="hidden"
                onChange={(e) => void handleImportTextFile(e)}
              />
              <button
                type="button"
                onClick={() => importFileRef.current?.click()}
                title={t("knowledge.importFile")}
                aria-label={t("knowledge.importFile")}
                className="h-6 w-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <FileUp className="w-3 h-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setSearchDrawerOpen(true)}
                title={t("knowledge.testSearchBtn")}
                aria-label={t("knowledge.testSearchBtn")}
                className="h-6 w-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <Search className="w-3 h-3" aria-hidden="true" />
              </button>
              <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateDoc} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
                新增文档
              </Button>
            </div>
          </div>
          {loading && docs.length === 0 ? (
            <div className="p-4 text-center text-xs text-[var(--text-muted)]">{t("common.loading")}</div>
          ) : filteredDocs.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <FileCode2 className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无知识库文档</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredDocs.map((doc) => {
                const isSelected = isCenterSelectionActive(centerSelection, "knowledge_doc", doc.id);
                return (
                <div
                  key={doc.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectCenter?.({ kind: "knowledge_doc", id: doc.id })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCenter?.({ kind: "knowledge_doc", id: doc.id });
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
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="font-semibold text-[var(--text-primary)] truncate">
                          {doc.title}
                        </span>
                        {highlightedIds[doc.id] && (
                          <span className="shrink-0 rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--action-primary)]">
                            {highlightedIds[doc.id].action === "created" ? "AI 新建" : "AI 更新"}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 flex-wrap">
                        <Badge size="sm" variant="secondary">
                          {categoryLabel(doc.category)}
                        </Badge>
                        <Badge size="sm" variant="outline">
                          {doc.novel_id ? "本作" : "全局"}
                        </Badge>
                        {doc.pinned && (
                          <Badge size="sm" variant="info">
                            置顶注入
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        disabled={togglingPinId === doc.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleTogglePin(doc);
                        }}
                        title={doc.pinned ? "取消置顶" : "置顶注入上下文"}
                        aria-label={`${doc.pinned ? "取消置顶" : "置顶"} ${doc.title}`}
                        className={cn(
                          "p-1 rounded cursor-pointer",
                          doc.pinned
                            ? "text-[var(--action-primary)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        )}
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditDoc(doc);
                        }}
                        aria-label={`编辑文档 ${doc.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingDoc(doc);
                        }}
                        aria-label={`删除文档 ${doc.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                    {doc.content}
                  </p>
                  <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] font-mono tabular-nums">
                    <span>{doc.content.length.toLocaleString()} 字</span>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === "media" && (
        <div className="space-y-2">
          <div className="px-1 text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
            视觉资产 ({filteredMedia.length})
          </div>
          {loading && mediaAssets.length === 0 ? (
            <div className="p-4 text-center text-xs text-[var(--text-muted)]">{t("common.loading")}</div>
          ) : filteredMedia.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <ImageIcon className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无视觉素材</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {filteredMedia.map((asset) => {
                const imgUrl = `/v1/platform/files/${encodeURIComponent(asset.file_id)}/download`;
                const failed = Boolean(failedMediaIds[asset.id]);
                const isSelected = isCenterSelectionActive(centerSelection, "media_asset", asset.id);
                return (
                  <div
                    key={asset.id}
                    className={cn(
                      "group relative rounded-xl border overflow-hidden transition-colors",
                      isSelected
                        ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                        : "border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 hover:border-[var(--border-control)]"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (onSelectCenter) {
                          onSelectCenter({ kind: "media_asset", id: asset.id });
                        } else {
                          setPreviewMedia(asset);
                        }
                      }}
                      className="block w-full aspect-[4/3] bg-[var(--bg-paper)] overflow-hidden cursor-pointer"
                    >
                      {failed ? (
                        <div className="w-full h-full flex items-center justify-center text-[var(--text-muted)]">
                          <ImageIcon className="w-5 h-5" />
                        </div>
                      ) : (
                        <AuthenticatedImage
                          src={imgUrl}
                          alt={asset.caption || asset.kind}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                          onError={() => setFailedMediaIds((prev) => ({ ...prev, [asset.id]: true }))}
                        />
                      )}
                    </button>
                    <div className="p-1.5 flex items-center justify-between gap-1">
                      <Badge size="sm" variant="secondary">
                        {mediaKindLabel(asset.kind)}
                      </Badge>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingMedia(asset);
                        }}
                        aria-label={`删除素材 ${asset.caption || asset.id}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Doc Create / Edit Modal */}
      <Modal
        open={docModalOpen}
        onClose={() => { if (!savingDoc) setDocModalOpen(false); }}
        title={editingDoc ? "编辑知识库文档" : "新建知识库文档"}
        maxWidth="lg"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingDoc} onClick={() => setDocModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingDoc}
              disabled={!docTitle.trim() || !docContent.trim()}
              onClick={handleSaveDoc}
            >
              {editingDoc ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">文档标题 *</label>
              <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="文档标题" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">文档分类</label>
              <select
                value={docCategory}
                onChange={(e) => setDocCategory(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {DOC_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {!editingDoc && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">归属范围</label>
                <select
                  value={docScope}
                  onChange={(e) => setDocScope(e.target.value as "novel" | "global")}
                  className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                >
                  <option value="novel">当前作品专属</option>
                  <option value="global">作者全局资料库</option>
                </select>
              </div>
              <label className="flex items-center gap-2 pt-5 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={docPinned}
                  onChange={(e) => setDocPinned(e.target.checked)}
                />
                <span>置顶常驻上下文（写作时自动引用）</span>
              </label>
            </div>
          )}
          {editingDoc && (
            <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={docPinned}
                onChange={(e) => setDocPinned(e.target.checked)}
              />
              <span>置顶常驻上下文（写作时自动引用）</span>
            </label>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">标签（逗号分隔）</label>
              <Input value={docTags} onChange={(e) => setDocTags(e.target.value)} placeholder="修仙体系, 宗门礼仪" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">来源链接（可选）</label>
              <Input value={docSourceUrl} onChange={(e) => setDocSourceUrl(e.target.value)} placeholder="https://..." />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">正文内容 *</label>
            <Textarea rows={7} value={docContent} onChange={(e) => setDocContent(e.target.value)} placeholder="写入参考资料、设定条文或文风规范..." />
          </div>
        </div>
      </Modal>

      {/* Media Preview Modal */}
      <Modal
        open={Boolean(previewMedia)}
        onClose={() => setPreviewMedia(null)}
        title={previewMedia ? `${mediaKindLabel(previewMedia.kind)}预览` : ""}
        maxWidth="lg"
      >
        {previewMedia && (
          <div className="space-y-3">
            <div className="rounded-xl overflow-hidden border border-[var(--border-decorative)] bg-[var(--bg-paper)]">
              <AuthenticatedImage
                src={`/v1/platform/files/${encodeURIComponent(previewMedia.file_id)}/download`}
                alt={previewMedia.caption || previewMedia.kind}
                loading="lazy"
                decoding="async"
                className="w-full max-h-[60vh] object-contain"
              />
            </div>
            {previewMedia.caption && (
              <p className="text-xs text-[var(--text-primary)]">{previewMedia.caption}</p>
            )}
            {previewMedia.prompt && (
              <p className="text-[11px] text-[var(--text-muted)]">Prompt: {previewMedia.prompt}</p>
            )}
          </div>
        )}
      </Modal>

      {/* Delete Confirms */}
      <ConfirmDialog
        open={Boolean(deletingDoc)}
        onClose={() => { if (!docDeleting) setDeletingDoc(null); }}
        onConfirm={handleDeleteDoc}
        loading={docDeleting}
        variant="danger"
        title="确认删除知识文档？"
        description={deletingDoc ? `将删除文档「${deletingDoc.title}」。` : undefined}
      />
      <ConfirmDialog
        open={Boolean(deletingMedia)}
        onClose={() => { if (!mediaDeleting) setDeletingMedia(null); }}
        onConfirm={handleDeleteMedia}
        loading={mediaDeleting}
        variant="danger"
        title="确认删除视觉素材？"
        description={deletingMedia ? `将软删除素材（${mediaKindLabel(deletingMedia.kind)}）。` : undefined}
      />

      {/* Semantic Retrieval Hit Test Drawer */}
      <Drawer
        open={searchDrawerOpen}
        onClose={() => setSearchDrawerOpen(false)}
        size="lg"
        title={t("knowledge.testSearchBtn")}
        subtitle={searchScope === "novel" ? t("knowledge.scope.novel") : t("knowledge.scope.global")}
      >
        <div className="space-y-4">
          <form onSubmit={(e) => void handleRunSearchTest(e)} className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={testQuery}
                  onChange={(e) => setTestQuery(e.target.value)}
                  onCompositionStart={testIme.handleCompositionStart}
                  onCompositionEnd={testIme.handleCompositionEnd}
                  onKeyDown={(e) => {
                    if (testIme.shouldBlockKeyAction(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleRunSearchTest();
                    }
                  }}
                  placeholder={t("knowledge.testSearchPh")}
                  aria-label={t("knowledge.testSearchPh")}
                  className="w-full h-10 pl-9 pr-3 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)]"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                variant="primary"
                loading={searching}
                disabled={!testQuery.trim()}
              >
                {t("knowledge.testSearchRun")}
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  size="sm"
                  ariaLabel={t("knowledge.title")}
                  value={searchScope}
                  onChange={setSearchScope}
                  options={[
                    { value: "novel", label: t("knowledge.scope.novel") },
                    { value: "global", label: t("knowledge.scope.global") },
                  ]}
                />
                <button
                  type="button"
                  role="switch"
                  aria-checked={testPinnedOnly}
                  onClick={() => setTestPinnedOnly((prev) => !prev)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition-colors cursor-pointer",
                    testPinnedOnly
                      ? "border-[var(--accent-gold)] bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)] font-medium"
                      : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)]"
                  )}
                >
                  <Pin className="w-3 h-3" aria-hidden="true" />
                  <span>{t("knowledge.pinned.true")}</span>
                </button>
              </div>

              {searchResult && (
                <Badge size="sm" variant="info">
                  {searchResult.mode}
                </Badge>
              )}
            </div>
          </form>

          {searchError != null && (
            <ErrorPresenter
              error={searchError}
              variant="inline"
              onRetry={() => void handleRunSearchTest()}
            />
          )}

          {searchResult && (
            <div className="space-y-2.5">
              {searchResult.hits.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-paper)] p-6 text-center text-xs text-[var(--text-muted)]">
                  {t("knowledge.empty")}
                </div>
              ) : (
                searchResult.hits.map((hit) => (
                  <button
                    key={`${hit.doc_id}:${hit.chunk_index}`}
                    type="button"
                    onClick={() => void handleSelectHitDoc(hit.doc_id)}
                    className="w-full text-left rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 space-y-2 hover:border-[var(--action-primary)] transition-colors cursor-pointer"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        {hit.title}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge size="sm" variant="secondary">
                          {hit.source}
                        </Badge>
                        <span className="font-mono text-[11px] tabular-nums text-[var(--action-primary)] font-semibold">
                          {hit.score.toFixed(4)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant="default">
                        {t(`knowledge.category.${hit.category}`)}
                      </Badge>
                      <span className="text-[11px] font-mono text-[var(--text-muted)]">
                        #{hit.chunk_index}
                      </span>
                      {hit.pinned && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-gold)]/50 bg-[var(--accent-gold-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-gold-text)]">
                          <Pin className="w-2.5 h-2.5" aria-hidden="true" />
                          {t("knowledge.badgePinned")}
                        </span>
                      )}
                    </div>

                    <p className="text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                      {hit.snippet}
                    </p>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </Drawer>
    </div>
  );
}
