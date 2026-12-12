import React, { useEffect, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  FileCode2,
  Image as ImageIcon,
  Pin,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { AuthenticatedImage, Badge, Button, Input, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type { KnowledgeCategory, KnowledgeDoc, MediaAsset } from "@inklore/contracts";
import { RichMarkdownEditor } from "./RichMarkdownEditor";

export interface DocsDetailPanelProps {
  mode: "knowledge_doc" | "media_asset";
  doc?: KnowledgeDoc | null;
  media?: MediaAsset | null;
  activeChapterTitle?: string;
  onBackToEditor?: () => void;
  onDocUpdated: (updated: KnowledgeDoc) => void;
}

const DOC_CATEGORIES: Array<{ value: KnowledgeCategory; label: string }> = [
  { value: "world_doc", label: "世界设定集" },
  { value: "style_bible", label: "文风圣经" },
  { value: "research", label: "考据资料" },
  { value: "glossary", label: "术语表" },
  { value: "web_note", label: "网页摘录" },
];

function categoryLabel(cat: string): string {
  switch (cat) {
    case "style_bible":
      return "文风圣经";
    case "research":
      return "考据资料";
    case "world_doc":
      return "世界设定集";
    case "glossary":
      return "术语表";
    case "web_note":
      return "网页摘录";
    default:
      return cat;
  }
}

function mediaKindLabel(kind: string): string {
  switch (kind) {
    case "cover":
      return "作品封面";
    case "character_portrait":
      return "角色立绘";
    case "scene_art":
      return "场景概念图";
    case "illustration":
      return "剧情插图";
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

export function DocsDetailPanel({
  mode,
  doc,
  media,
  onDocUpdated,
}: DocsDetailPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [togglingPin, setTogglingPin] = useState(false);

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("world_doc");
  const [pinned, setPinned] = useState(false);
  const [tagsRaw, setTagsRaw] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");

  useEffect(() => {
    setSettingsOpen(false);
    if (mode === "knowledge_doc" && doc) {
      setTitle(doc.title);
      setCategory(doc.category || "world_doc");
      setPinned(Boolean(doc.pinned));
      setTagsRaw((doc.tags || []).join(", "));
      setSourceUrl(doc.source_url || "");
    }
  }, [mode, doc?.id, doc?.revision]);

  const handleSaveMeta = async () => {
    if (!doc || !title.trim()) return;
    setSavingMeta(true);
    try {
      const updated = await api.content.updateKnowledgeDoc(doc.id, {
        expected_revision: doc.revision,
        category,
        title: title.trim(),
        content: doc.content,
        source_url: sourceUrl.trim(),
        tags: parseTags(tagsRaw),
        pinned,
      });
      onDocUpdated(updated);
      setSettingsOpen(false);
      toast.success(`已更新文档属性：${updated.title}`);
    } catch (err) {
      reportSafeDiagnostic("creator.docs_panel_update_meta_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleTogglePin = async () => {
    if (!doc) return;
    setTogglingPin(true);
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
      onDocUpdated(updated);
      toast.success(updated.pinned ? "已置顶常驻上下文" : "已取消常驻置顶");
    } catch (err) {
      reportSafeDiagnostic("creator.docs_panel_toggle_pin_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setTogglingPin(false);
    }
  };

  const mediaUrl = media
    ? `/v1/platform/files/${encodeURIComponent(media.file_id)}/download`
    : "";

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden">
      {/* Header Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/45 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {mode === "knowledge_doc" ? (
              <FileCode2 className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            ) : (
              <ImageIcon className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
            )}
            <h2 className="truncate text-base font-bold text-[var(--text-primary)]">
              {mode === "knowledge_doc"
                ? doc?.title || "知识库文档"
                : media?.caption || (media ? mediaKindLabel(media.kind) : "视觉素材")}
            </h2>
            {mode === "knowledge_doc" && doc && (
              <>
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
              </>
            )}
            {mode === "media_asset" && media && (
              <Badge size="sm" variant="secondary">
                {mediaKindLabel(media.kind)}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {mode === "knowledge_doc" && doc && (
            <>
              <Button
                type="button"
                size="sm"
                variant={doc.pinned ? "secondary" : "ghost"}
                loading={togglingPin}
                icon={<Pin className="w-3.5 h-3.5" />}
                onClick={() => void handleTogglePin()}
              >
                {doc.pinned ? "已置顶" : "置顶注入"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={settingsOpen ? "secondary" : "outline"}
                icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                onClick={() => setSettingsOpen((prev) => !prev)}
              >
                属性设置
              </Button>
            </>
          )}
          {mode === "media_asset" && media && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Download className="w-3.5 h-3.5" />}
              onClick={() => {
                void getApiSDK()
                  .files.downloadBlob(media.file_id)
                  .then((result) => {
                    const objectUrl = URL.createObjectURL(result.blob);
                    const anchor = document.createElement("a");
                    anchor.href = objectUrl;
                    anchor.download = result.filename || `${media.file_id}.bin`;
                    document.body.appendChild(anchor);
                    anchor.click();
                    anchor.remove();
                    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                  })
                  .catch((err) => {
                    reportSafeDiagnostic("creator.docs_panel_download_media_failed", err);
                    toast.error(safeErrorText(err, t));
                  });
              }}
            >
              下载原图
            </Button>
          )}
        </div>
      </div>

      {/* Main Content */}
      {mode === "knowledge_doc" && doc && (
        <div className="flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden select-text">
          {settingsOpen && (
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-5 sm:px-7 py-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">文档标题 *</label>
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">文档分类</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                  >
                    {DOC_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">标签（逗号分隔）</label>
                  <Input value={tagsRaw} onChange={(e) => setTagsRaw(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">参考来源链接</label>
                  <Input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pinned}
                    onChange={(e) => setPinned(e.target.checked)}
                  />
                  <span>置顶常驻上下文（智能体创作时优先注入）</span>
                </label>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<X className="w-3.5 h-3.5" />}
                    disabled={savingMeta}
                    onClick={() => setSettingsOpen(false)}
                  >
                    收起
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    icon={<Check className="w-3.5 h-3.5" />}
                    loading={savingMeta}
                    disabled={!title.trim()}
                    onClick={() => void handleSaveMeta()}
                  >
                    保存属性
                  </Button>
                </div>
              </div>
            </div>
          )}

          {((doc.tags?.length || 0) > 0 || doc.source_url) && (
            <div className="shrink-0 flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)]/60 px-5 sm:px-7 py-2 bg-[var(--bg-surface)]/25">
              {(doc.tags || []).map((tag) => (
                <Badge key={tag} size="sm" variant="outline">
                  {tag}
                </Badge>
              ))}
              {doc.source_url && (
                <a
                  href={doc.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-[var(--action-primary)] hover:underline"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>{doc.source_url}</span>
                </a>
              )}
            </div>
          )}

          <RichMarkdownEditor
            fullBleed
            label="文档正文"
            headerExtra={
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {doc.content.length.toLocaleString()} 字
              </span>
            }
            value={doc.content}
            minRows={16}
            onSave={async (nextContent) => {
              if (!nextContent.trim()) {
                toast.warning("文档正文不能为空");
                throw new Error("empty doc content");
              }
              try {
                const updated = await api.content.updateKnowledgeDoc(doc.id, {
                  expected_revision: doc.revision,
                  category: doc.category,
                  title: doc.title,
                  content: nextContent,
                  source_url: doc.source_url,
                  tags: doc.tags,
                  pinned: doc.pinned,
                });
                onDocUpdated(updated);
              } catch (err) {
                reportSafeDiagnostic("creator.docs_panel_inline_save_failed", err);
                toast.error(safeErrorText(err, t));
                throw err;
              }
            }}
          />
        </div>
      )}

      {mode === "media_asset" && media && (
        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-6 space-y-5 select-text w-full">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-4 flex items-center justify-center w-full">
            <AuthenticatedImage
              src={mediaUrl}
              alt={media.caption || media.kind}
              loading="lazy"
              decoding="async"
              className="max-h-[68vh] w-auto max-w-full rounded-lg object-contain"
            />
          </div>
          {(media.caption || media.prompt) && (
            <div className="w-full space-y-3">
              {media.caption && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-4 space-y-1">
                  <div className="text-[11px] font-semibold text-[var(--text-muted)]">图片说明</div>
                  <p className="text-sm text-[var(--text-primary)] leading-relaxed">{media.caption}</p>
                </div>
              )}
              {media.prompt && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-4 space-y-1">
                  <div className="text-[11px] font-semibold text-[var(--text-muted)]">生成提示词</div>
                  <p className="text-xs font-mono text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">
                    {media.prompt}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
