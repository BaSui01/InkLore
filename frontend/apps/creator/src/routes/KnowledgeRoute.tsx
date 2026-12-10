import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Database,
  Edit3,
  Eye,
  FileText,
  FileUp,
  Globe,
  Link2,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  type CreateKnowledgeDocInput,
  type KnowledgeCategory,
  type KnowledgeDoc,
  type KnowledgeSearchResult,
  type UpdateKnowledgeDocInput,
} from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { useWorkspaceSync } from "../context/WorkspaceSyncContext";
import {
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  ErrorPresenter,
  Input,
  SegmentedControl,
  SkeletonCard,
  Textarea,
  cn,
  isImeComposing,
  useImeComposition,
  useToast,
} from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { InspirationPanel } from "../components/knowledge/InspirationPanel";

export interface KnowledgeRouteProps {
  novelId?: string;
}

type KnowledgeScope = "novel" | "global";
type CategoryFilter = "all" | KnowledgeCategory;
type PinnedFilter = "all" | "true" | "false";

const CATEGORIES: KnowledgeCategory[] = [
  "style_bible",
  "research",
  "world_doc",
  "glossary",
  "web_note",
];

function parseTagList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const tag = part.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

function serializeTags(tags?: string[]): string {
  return (tags ?? []).filter((t) => t.trim().length > 0).join(", ");
}

function makeSnippet(content: string, maxLen = 120): string {
  const compact = content.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

function renderMarkdownPreview(content: string): React.ReactNode {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let codeBuffer: string[] = [];
  let inCode = false;

  const flushCode = (key: string) => {
    if (codeBuffer.length === 0) return;
    blocks.push(
      <pre
        key={key}
        className="my-2 overflow-x-auto rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-subtle)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
      >
        <code>{codeBuffer.join("\n")}</code>
      </pre>
    );
    codeBuffer = [];
  };

  lines.forEach((line, idx) => {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        flushCode(`code-${idx}`);
        inCode = false;
      } else {
        inCode = true;
      }
      return;
    }
    if (inCode) {
      codeBuffer.push(line);
      return;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      blocks.push(<div key={`sp-${idx}`} className="h-2" />);
      return;
    }
    if (trimmed.startsWith("### ")) {
      blocks.push(
        <h3 key={`h3-${idx}`} className="mt-3 mb-1 text-sm font-semibold text-[var(--text-primary)]">
          {trimmed.slice(4)}
        </h3>
      );
      return;
    }
    if (trimmed.startsWith("## ")) {
      blocks.push(
        <h2 key={`h2-${idx}`} className="mt-4 mb-1.5 text-base font-semibold text-[var(--text-primary)]">
          {trimmed.slice(3)}
        </h2>
      );
      return;
    }
    if (trimmed.startsWith("# ")) {
      blocks.push(
        <h1 key={`h1-${idx}`} className="mt-4 mb-2 text-lg font-bold text-[var(--text-primary)]">
          {trimmed.slice(2)}
        </h1>
      );
      return;
    }
    if (trimmed.startsWith("> ")) {
      blocks.push(
        <blockquote
          key={`bq-${idx}`}
          className="my-1.5 border-l-2 border-[var(--action-primary)]/50 pl-3 text-xs italic text-[var(--text-secondary)]"
        >
          {trimmed.slice(2)}
        </blockquote>
      );
      return;
    }
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      blocks.push(
        <div key={`li-${idx}`} className="flex items-start gap-2 pl-2 text-sm leading-relaxed text-[var(--text-primary)]">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--action-primary)]" />
          <span>{trimmed.slice(2)}</span>
        </div>
      );
      return;
    }
    blocks.push(
      <p key={`p-${idx}`} className="text-sm leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
        {line}
      </p>
    );
  });

  if (inCode) {
    flushCode("code-end");
  }

  return blocks;
}

export function KnowledgeRoute({ novelId }: KnowledgeRouteProps) {
  const { t } = useI18n();
  const toast = useToast();
  const api = useMemo(() => getApiSDK(), []);
  const ime = useImeComposition();
  const testIme = useImeComposition();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fetchSeqRef = useRef(0);

  const { versions: syncVersions } = useWorkspaceSync();
  const [scope, setScope] = useState<KnowledgeScope>(() => (novelId ? "novel" : "global"));
  const [sectionTab, setSectionTab] = useState<"docs" | "inspiration">("docs");
  const [keywordInput, setKeywordInput] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [pinnedFilter, setPinnedFilter] = useState<PinnedFilter>("all");

  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [editorTab, setEditorTab] = useState<"edit" | "preview">("edit");
  const [dragOverEditor, setDragOverEditor] = useState(false);

  // Draft fields
  const [draftTitle, setDraftTitle] = useState("");
  const [draftCategory, setDraftCategory] = useState<KnowledgeCategory>("world_doc");
  const [draftTags, setDraftTags] = useState("");
  const [draftSourceUrl, setDraftSourceUrl] = useState("");
  const [draftPinned, setDraftPinned] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [draftRevision, setDraftRevision] = useState<number | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Retrieval Test Drawer
  const [searchDrawerOpen, setSearchDrawerOpen] = useState(false);
  const [testQuery, setTestQuery] = useState("");
  const [testPinnedOnly, setTestPinnedOnly] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [searchResult, setSearchResult] = useState<KnowledgeSearchResult | null>(null);

  // Keep scope consistent when novelId changes
  useEffect(() => {
    if (!novelId && scope === "novel") {
      setScope("global");
    } else if (novelId && scope === "global" && !selectedId && !creatingNew) {
      setScope("novel");
    }
  }, [novelId]);

  // 300ms debounce for keyword search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(keywordInput);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  const selectedDoc = useMemo(
    () => docs.find((d) => d.id === selectedId) ?? null,
    [docs, selectedId]
  );

  const populateDraftFromDoc = useCallback((doc: KnowledgeDoc) => {
    setSelectedId(doc.id);
    setCreatingNew(false);
    setDraftTitle(doc.title ?? "");
    setDraftCategory(
      (CATEGORIES.includes(doc.category as KnowledgeCategory)
        ? doc.category
        : "world_doc") as KnowledgeCategory
    );
    setDraftTags(serializeTags(doc.tags));
    setDraftSourceUrl(doc.source_url ?? "");
    setDraftPinned(Boolean(doc.pinned));
    setDraftContent(doc.content ?? "");
    setDraftRevision(doc.revision);
    setSaveError(null);
    setValidationError(null);
  }, []);

  const startNewDoc = useCallback(
    (prefill?: { title?: string; content?: string; category?: KnowledgeCategory }) => {
      setSelectedId(null);
      setCreatingNew(true);
      setEditorTab("edit");
      setDraftTitle(prefill?.title ?? "");
      setDraftCategory(prefill?.category ?? (categoryFilter !== "all" ? categoryFilter : "world_doc"));
      setDraftTags("");
      setDraftSourceUrl("");
      setDraftPinned(false);
      setDraftContent(prefill?.content ?? "");
      setDraftRevision(null);
      setSaveError(null);
      setValidationError(null);
    },
    [categoryFilter]
  );

  const loadDocs = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const targetNovelId = scope === "novel" ? novelId || null : null;
      const items = await api.content.listKnowledgeDocs({
        novelId: targetNovelId,
        scope: targetNovelId ? "novel" : undefined,
        category: categoryFilter !== "all" ? categoryFilter : undefined,
        pinned: pinnedFilter === "all" ? undefined : pinnedFilter === "true",
        q: debouncedKeyword.trim() || undefined,
        limit: 50,
      });
      if (seq !== fetchSeqRef.current) return;
      setDocs(items);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setLoadError(err);
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [api, scope, novelId, categoryFilter, pinnedFilter, debouncedKeyword]);

  useEffect(() => {
    void loadDocs();
  }, [loadDocs, syncVersions.knowledge, syncVersions.all]);

  const isDirty = useMemo(() => {
    if (creatingNew) {
      return Boolean(
        draftTitle.trim() ||
          draftContent.trim() ||
          draftTags.trim() ||
          draftSourceUrl.trim() ||
          draftPinned
      );
    }
    if (!selectedDoc) return false;
    return (
      draftTitle !== (selectedDoc.title ?? "") ||
      draftCategory !== selectedDoc.category ||
      draftTags !== serializeTags(selectedDoc.tags) ||
      draftSourceUrl !== (selectedDoc.source_url ?? "") ||
      draftPinned !== Boolean(selectedDoc.pinned) ||
      draftContent !== (selectedDoc.content ?? "")
    );
  }, [
    creatingNew,
    selectedDoc,
    draftTitle,
    draftCategory,
    draftTags,
    draftSourceUrl,
    draftPinned,
    draftContent,
  ]);

  const handleImportTextFile = async (file: File) => {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".txt") && !lower.endsWith(".md") && !file.type.startsWith("text/")) {
      toast.warning(t("knowledge.importFile"));
      return;
    }
    try {
      const text = await file.text();
      const baseTitle = file.name.replace(/\.(txt|md)$/i, "").trim().slice(0, 200);
      startNewDoc({
        title: baseTitle || file.name,
        content: text.slice(0, 200000),
      });
    } catch (err) {
      setSaveError(err);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      void handleImportTextFile(file);
    }
  };

  const handleEditorDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverEditor(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleImportTextFile(file);
    }
  };

  const handleSaveDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const cleanTitle = draftTitle.trim();
    const cleanSourceUrl = draftSourceUrl.trim();
    const parsedTags = parseTagList(draftTags);

    if ([...cleanTitle].length < 1 || [...cleanTitle].length > 200) {
      setValidationError(t("knowledge.docTitle"));
      return;
    }
    if ([...draftContent].length > 200000 || [...cleanSourceUrl].length > 2000) {
      setValidationError(t("home.create.validation"));
      return;
    }
    if (parsedTags.some((tag) => [...tag].length < 1 || [...tag].length > 40)) {
      setValidationError(t("knowledge.docTags"));
      return;
    }

    setValidationError(null);
    setSaveError(null);
    setSaving(true);
    try {
      let saved: KnowledgeDoc;
      if (creatingNew || !selectedDoc) {
        const input: CreateKnowledgeDocInput = {
          novel_id: scope === "novel" ? novelId ?? null : null,
          category: draftCategory,
          title: cleanTitle,
          content: draftContent,
          source_url: cleanSourceUrl,
          tags: parsedTags,
          pinned: draftPinned,
        };
        saved = await api.content.createKnowledgeDoc(
          scope === "novel" ? novelId ?? null : null,
          input
        );
      } else {
        const input: UpdateKnowledgeDocInput = {
          expected_revision: draftRevision ?? selectedDoc.revision,
          category: draftCategory,
          title: cleanTitle,
          content: draftContent,
          source_url: cleanSourceUrl,
          tags: parsedTags,
          pinned: draftPinned,
        };
        saved = await api.content.updateKnowledgeDoc(selectedDoc.id, input);
      }

      setDocs((prev) => {
        const exists = prev.some((d) => d.id === saved.id);
        if (exists) {
          return prev.map((d) => (d.id === saved.id ? saved : d));
        }
        return [saved, ...prev];
      });
      populateDraftFromDoc(saved);
      toast.success(t("knowledge.saveDoc"));
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshSelectedDoc = async () => {
    if (!selectedDoc) return;
    try {
      const latest = await api.content.getKnowledgeDoc(selectedDoc.id);
      setDocs((prev) => prev.map((d) => (d.id === latest.id ? latest : d)));
      setDraftRevision(latest.revision);
      setSaveError(null);
    } catch (err) {
      setSaveError(err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!selectedDoc || deleting) return;
    setDeleting(true);
    setSaveError(null);
    try {
      await api.content.deleteKnowledgeDoc(
        selectedDoc.id,
        draftRevision ?? selectedDoc.revision
      );
      setDocs((prev) => prev.filter((d) => d.id !== selectedDoc.id));
      setSelectedId(null);
      setCreatingNew(false);
      setDeleteDialogOpen(false);
      toast.success(t("knowledge.deleteDoc"));
    } catch (err) {
      setSaveError(err);
      setDeleteDialogOpen(false);
    } finally {
      setDeleting(false);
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
        novel_id: scope === "novel" ? novelId ?? null : null,
        query: q,
        category: categoryFilter !== "all" ? categoryFilter : undefined,
        pinned_only: testPinnedOnly || (pinnedFilter === "true" ? true : undefined),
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
      populateDraftFromDoc(existing);
      setSearchDrawerOpen(false);
      return;
    }
    try {
      const loaded = await api.content.getKnowledgeDoc(docId);
      setDocs((prev) => (prev.some((d) => d.id === loaded.id) ? prev : [loaded, ...prev]));
      populateDraftFromDoc(loaded);
      setSearchDrawerOpen(false);
    } catch (err) {
      setSearchError(err);
    }
  };

  const showEditor = creatingNew || selectedDoc !== null;

  return (
    <div className="h-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      {/* Top Toolbar */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 sm:px-6 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl
              size="sm"
              ariaLabel="知识与灵感模块"
              value={sectionTab}
              onChange={(nextTab) => setSectionTab(nextTab)}
              options={[
                { value: "docs", label: t("knowledge.title"), icon: <Database className="w-3.5 h-3.5" /> },
                { value: "inspiration", label: "灵感拆书", icon: <Sparkles className="w-3.5 h-3.5" /> },
              ]}
            />
            {sectionTab === "docs" && (
              <>
            <SegmentedControl
              size="sm"
              ariaLabel={t("knowledge.title")}
              value={scope}
              onChange={(nextScope) => {
                setScope(nextScope);
                setSelectedId(null);
                setCreatingNew(false);
              }}
              options={[
                {
                  value: "novel",
                  label: t("knowledge.scope.novel"),
                  icon: <BookOpen className="w-3.5 h-3.5" />,
                  disabled: !novelId,
                },
                {
                  value: "global",
                  label: t("knowledge.scope.global"),
                  icon: <Globe className="w-3.5 h-3.5" />,
                },
              ]}
            />

            <SegmentedControl
              size="sm"
              ariaLabel={t("knowledge.docPinned")}
              value={pinnedFilter}
              onChange={(next) => setPinnedFilter(next)}
              options={[
                { value: "all", label: t("knowledge.pinned.all") },
                { value: "true", label: t("knowledge.pinned.true"), icon: <Pin className="w-3 h-3" /> },
                { value: "false", label: t("knowledge.pinned.false") },
              ]}
            />
              </>
            )}
          </div>

          {sectionTab === "docs" && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              className="hidden"
              onChange={handleFileInputChange}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<FileUp className="w-3.5 h-3.5" />}
              onClick={() => fileInputRef.current?.click()}
            >
              {t("knowledge.importFile")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Search className="w-3.5 h-3.5" />}
              onClick={() => setSearchDrawerOpen(true)}
            >
              {t("knowledge.testSearchBtn")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={() => startNewDoc()}
            >
              {t("knowledge.newDoc")}
            </Button>
          </div>
          )}
        </div>

        {/* Keyword search + Category pills */}
        {sectionTab === "docs" && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search
              className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
              onCompositionStart={ime.handleCompositionStart}
              onCompositionEnd={(e) => {
                ime.handleCompositionEnd(e);
              }}
              onKeyDown={(e) => {
                if (ime.shouldBlockKeyAction(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  setDebouncedKeyword(keywordInput);
                } else if (e.key === "Escape" && keywordInput) {
                  setKeywordInput("");
                  setDebouncedKeyword("");
                }
              }}
              placeholder={t("knowledge.searchPh")}
              aria-label={t("knowledge.searchPh")}
              className="w-full h-9 pl-9 pr-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-control)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)] transition-colors"
            />
            {keywordInput && (
              <button
                type="button"
                onClick={() => {
                  setKeywordInput("");
                  setDebouncedKeyword("");
                }}
                aria-label={t("ui.clearAll")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            role="tablist"
            aria-label={t("knowledge.title")}
            className="flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] p-1"
          >
            {(["all", ...CATEGORIES] as CategoryFilter[]).map((cat) => {
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategoryFilter(cat)}
                  className={cn(
                    "px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-[var(--bg-surface)] text-[var(--action-primary)] font-semibold shadow-xs border border-[var(--border-decorative)]/70"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent"
                  )}
                >
                  {t(`knowledge.category.${cat}`)}
                </button>
              );
            })}
          </div>
        </div>
        )}
      </div>

      {sectionTab === "inspiration" ? (
        <InspirationPanel novelId={novelId} />
      ) : (
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] overflow-hidden">
        {/* Left Document List */}
        <aside className="min-h-0 flex flex-col border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] bg-[var(--bg-paper)] overflow-hidden">
          <div className="shrink-0 flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
            <span className="tabular-nums font-medium">
              {docs.length} {t("home.nav.knowledge")}
            </span>
            <button
              type="button"
              onClick={() => void loadDocs()}
              disabled={loading}
              aria-label={t("common.retry")}
              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {loadError != null && (
              <ErrorPresenter
                error={loadError}
                variant="inline"
                onRetry={() => void loadDocs()}
              />
            )}

            {loading && docs.length === 0 ? (
              <div className="space-y-2.5" role="status" aria-label={t("common.loading")}>
                <SkeletonCard lines={2} />
                <SkeletonCard lines={2} />
                <SkeletonCard lines={2} />
              </div>
            ) : docs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-surface)] px-4 py-8 text-center space-y-3">
                <FileText className="w-7 h-7 mx-auto text-[var(--text-muted)]" aria-hidden="true" />
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  {t("knowledge.empty")}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Plus className="w-3.5 h-3.5" />}
                    onClick={() => startNewDoc()}
                  >
                    {t("knowledge.newDoc")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    icon={<FileUp className="w-3.5 h-3.5" />}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {t("knowledge.importFile")}
                  </Button>
                </div>
              </div>
            ) : (
              docs.map((doc) => {
                const isSelected = !creatingNew && doc.id === selectedId;
                const snippet = makeSnippet(doc.content);
                const docTags = (doc.tags ?? []).slice(0, 3);
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => populateDraftFromDoc(doc)}
                    className={cn(
                      "w-full text-left rounded-xl border p-3.5 transition-all cursor-pointer space-y-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                      isSelected
                        ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 shadow-xs"
                        : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]/50"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)] line-clamp-1">
                        {doc.title}
                      </h3>
                      {doc.pinned && (
                        <span className="inline-flex items-center gap-1 shrink-0 rounded-full border border-[var(--accent-gold)]/50 bg-[var(--accent-gold-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-gold-text)]">
                          <Pin className="w-2.5 h-2.5" aria-hidden="true" />
                          {t("knowledge.badgePinned")}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant="default">
                        {t(`knowledge.category.${doc.category}`)}
                      </Badge>
                      <Badge size="sm" variant="secondary">
                        <Database className="w-2.5 h-2.5" aria-hidden="true" />
                        {t("knowledge.badgeHybrid")}
                      </Badge>
                    </div>

                    {snippet && (
                      <p className="text-xs leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                        {snippet}
                      </p>
                    )}

                    {docTags.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {docTags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Editor / Preview + Drag-Drop Import */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverEditor(true);
          }}
          onDragLeave={() => setDragOverEditor(false)}
          onDrop={handleEditorDrop}
          className={cn(
            "min-h-0 flex flex-col bg-[var(--bg-canvas)] overflow-y-auto relative transition-colors",
            dragOverEditor && "bg-[var(--action-primary)]/5"
          )}
        >
          {dragOverEditor && (
            <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[var(--action-primary)] bg-[var(--bg-surface)]/90 backdrop-blur-xs">
              <Upload className="w-8 h-8 text-[var(--action-primary)]" aria-hidden="true" />
              <p className="text-sm font-semibold text-[var(--action-primary)]">
                {t("knowledge.importFile")}
              </p>
            </div>
          )}

          {!showEditor ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="max-w-md space-y-4 rounded-2xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-surface)] p-8">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-[var(--action-primary)]">
                  <Sparkles className="w-5 h-5" aria-hidden="true" />
                </div>
                <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                  {t("knowledge.selectHint")}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Plus className="w-3.5 h-3.5" />}
                    onClick={() => startNewDoc()}
                  >
                    {t("knowledge.newDoc")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    icon={<FileUp className="w-3.5 h-3.5" />}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {t("knowledge.importFile")}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSaveDoc} className="flex-1 flex flex-col p-4 sm:p-6 space-y-4 max-w-4xl w-full mx-auto">
              {/* Editor Header */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3 border-b border-[var(--border-subtle)]">
                <div className="flex items-center gap-2">
                  <SegmentedControl
                    size="sm"
                    value={editorTab}
                    onChange={setEditorTab}
                    options={[
                      { value: "edit", label: t("common.edit") || "Edit", icon: <Edit3 className="w-3.5 h-3.5" /> },
                      { value: "preview", label: "Markdown", icon: <Eye className="w-3.5 h-3.5" /> },
                    ]}
                  />
                  {isDirty && (
                    <Badge size="sm" variant="warning">
                      {t("editor.unsaved") || "Unsaved"}
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {!creatingNew && selectedDoc && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={saving || deleting}
                      onClick={() => setDeleteDialogOpen(true)}
                      className="text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                    >
                      {t("knowledge.deleteDoc")}
                    </Button>
                  )}
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    loading={saving}
                    disabled={deleting}
                  >
                    {t("knowledge.saveDoc")}
                  </Button>
                </div>
              </div>

              {validationError && (
                <p
                  role="alert"
                  className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 px-3 py-2 text-xs font-medium text-[var(--status-danger)]"
                >
                  {validationError}
                </p>
              )}

              {saveError != null && (
                <ErrorPresenter
                  error={saveError}
                  variant="inline"
                  onRetry={() => void handleRefreshSelectedDoc()}
                  onResolveConflict={() => void handleRefreshSelectedDoc()}
                />
              )}

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="kb-doc-title" className="block text-xs font-medium text-[var(--text-primary)]">
                    {t("knowledge.docTitle")}
                  </label>
                  <Input
                    id="kb-doc-title"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    maxLength={200}
                    required
                    disabled={saving}
                    placeholder={t("knowledge.docTitle")}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="kb-doc-category" className="block text-xs font-medium text-[var(--text-primary)]">
                    {t("home.create.category")}
                  </label>
                  <select
                    id="kb-doc-category"
                    value={draftCategory}
                    onChange={(e) => setDraftCategory(e.target.value as KnowledgeCategory)}
                    disabled={saving}
                    className="w-full h-10 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)]"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {t(`knowledge.category.${cat}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="kb-doc-tags" className="block text-xs font-medium text-[var(--text-primary)]">
                    {t("knowledge.docTags")}
                  </label>
                  <Input
                    id="kb-doc-tags"
                    value={draftTags}
                    onChange={(e) => setDraftTags(e.target.value)}
                    disabled={saving}
                    placeholder={t("home.tagsPh")}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="kb-doc-source" className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                    <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)]" aria-hidden="true" />
                    <span>{t("knowledge.docSourceUrl")}</span>
                  </label>
                  <Input
                    id="kb-doc-source"
                    type="url"
                    value={draftSourceUrl}
                    onChange={(e) => setDraftSourceUrl(e.target.value)}
                    maxLength={2000}
                    disabled={saving}
                    placeholder="https://..."
                  />
                </div>

                <div className="flex items-end">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draftPinned}
                    disabled={saving}
                    onClick={() => setDraftPinned((prev) => !prev)}
                    className={cn(
                      "w-full h-10 px-3 rounded-lg border flex items-center justify-between gap-2 text-xs font-medium transition-colors cursor-pointer",
                      draftPinned
                        ? "border-[var(--accent-gold)] bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)]"
                        : "border-[var(--border-decorative)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                    )}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{t("knowledge.docPinned")}</span>
                    </span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors",
                        draftPinned ? "bg-[var(--action-primary)] justify-end" : "bg-[var(--border-decorative)] justify-start"
                      )}
                    >
                      <span className="h-4 w-4 rounded-full bg-[var(--bg-surface)] shadow-xs" />
                    </span>
                  </button>
                </div>
              </div>

              {/* Content Editor or Markdown Preview */}
              <div className="flex-1 flex flex-col space-y-1.5 min-h-[280px]">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <label htmlFor="kb-doc-content" className="font-medium text-[var(--text-primary)]">
                    {t("knowledge.docContent")}
                  </label>
                  <span className="tabular-nums font-mono text-[11px]">
                    {draftContent.length.toLocaleString()} / 200,000
                  </span>
                </div>

                {editorTab === "edit" ? (
                  <Textarea
                    id="kb-doc-content"
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    disabled={saving}
                    rows={14}
                    maxLength={200000}
                    className="flex-1 min-h-[280px] font-mono text-xs leading-relaxed"
                    placeholder={t("knowledge.docContent")}
                  />
                ) : (
                  <div className="flex-1 min-h-[280px] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-4 overflow-y-auto">
                    {draftContent.trim() ? (
                      renderMarkdownPreview(draftContent)
                    ) : (
                      <p className="text-xs text-[var(--text-muted)]">{t("knowledge.empty")}</p>
                    )}
                  </div>
                )}
              </div>
            </form>
          )}
        </section>
      </div>
      )}

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        onConfirm={() => void handleConfirmDelete()}
        variant="danger"
        loading={deleting}
        title={t("knowledge.deleteDoc")}
        description={selectedDoc?.title}
        confirmText={t("knowledge.deleteDoc")}
        cancelText={t("home.cancel")}
      />

      {/* Retrieval Hit Test Drawer */}
      <Drawer
        open={searchDrawerOpen}
        onClose={() => setSearchDrawerOpen(false)}
        size="lg"
        title={t("knowledge.testSearchBtn")}
        subtitle={scope === "novel" ? t("knowledge.scope.novel") : t("knowledge.scope.global")}
      >
        <div className="space-y-4">
          <form onSubmit={handleRunSearchTest} className="space-y-3">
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

            <div className="flex items-center justify-between gap-2 text-xs">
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
