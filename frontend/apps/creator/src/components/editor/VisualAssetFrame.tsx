import React, { useEffect, useRef, useState } from "react";
import {
  BookImage,
  GalleryHorizontalEnd,
  Image as ImageIcon,
  Loader2,
  Trash2,
  UploadCloud,
  Wand2,
} from "lucide-react";
import { Button, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import type { MediaAsset } from "@inklore/contracts";

export interface VisualAssetFrameProps {
  novelId: string;
  fileId: string | null | undefined;
  title: string;
  generateLabel: string;
  emptyLabel: string;
  buildDefaultPrompt: () => string;
  mediaAssets?: MediaAsset[];
  disabled?: boolean;
  compact?: boolean;
  roundedFull?: boolean;
  onBoundFileId: (nextFileId: string | null, promptUsed?: string) => Promise<void> | void;
  onMediaGenerated?: () => void;
}

export function VisualAssetFrame({
  novelId,
  fileId,
  title,
  generateLabel,
  emptyLabel,
  buildDefaultPrompt,
  mediaAssets = [],
  disabled = false,
  compact = false,
  roundedFull = false,
  onBoundFileId,
  onMediaGenerated,
}: VisualAssetFrameProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [imgFailed, setImgFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [savingBind, setSavingBind] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [fileId]);

  const busy = disabled || generating || uploading || savingBind;
  const imageUrl = fileId ? `/v1/platform/files/${encodeURIComponent(fileId)}/download` : "";

  const handleGenerate = async () => {
    if (busy || !novelId) return;
    setGenerating(true);
    try {
      const models = await api.llm.listModels({ limit: 100 });
      const imageModel = (models || []).find(
        (m) => m.model_type === "image" && m.enabled !== false && m.status !== "offline"
      );
      if (!imageModel) {
        toast.warning("尚未在管理端启用生图模型，可点击「上传图片」使用本地图片或前往管理端配置生图渠道");
        return;
      }
      const prompt = buildDefaultPrompt().trim() || title;
      const res = await api.llm.generateImage(
        {
          model_id: imageModel.id,
          prompt,
          aspect_ratio: "3:4",
          n: 1,
          task_key: "novel_image",
        },
        crypto.randomUUID()
      );
      const generatedFileId = res?.images?.[0]?.file_id;
      if (!generatedFileId) {
        toast.error("生图模型未返回有效图片文件");
        return;
      }
      await onBoundFileId(generatedFileId, prompt);
      setImgFailed(false);
      onMediaGenerated?.();
      toast.success("已生成并绑定图片");
    } catch (err) {
      reportSafeDiagnostic("creator.visual_asset_generate_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setGenerating(false);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || busy || !novelId) return;
    setUploading(true);
    try {
      const uploaded = await api.content.uploadFile(file, "avatar", novelId);
      await onBoundFileId(uploaded.id);
      setImgFailed(false);
      toast.success("图片已上传并绑定");
    } catch (err) {
      reportSafeDiagnostic("creator.visual_asset_upload_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setUploading(false);
    }
  };

  const handleSelectExisting = async (selectedFileId: string) => {
    if (busy) return;
    setSavingBind(true);
    try {
      await onBoundFileId(selectedFileId);
      setImgFailed(false);
      setPickerOpen(false);
      toast.success("已从素材库绑定图片");
    } catch (err) {
      reportSafeDiagnostic("creator.visual_asset_pick_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingBind(false);
    }
  };

  const handleRemove = async () => {
    if (busy || !fileId) return;
    setSavingBind(true);
    try {
      await onBoundFileId(null);
      toast.info("已移除当前图片绑定");
    } catch (err) {
      reportSafeDiagnostic("creator.visual_asset_remove_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingBind(false);
    }
  };

  if (compact) {
    return (
      <div className="space-y-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={(e) => void handleUploadFile(e)}
          className="hidden"
        />
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "relative w-[76px] h-[76px] shrink-0 overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-paper)]/75 flex items-center justify-center",
              roundedFull ? "rounded-full" : "rounded-xl"
            )}
          >
            {fileId && !imgFailed ? (
              <img
                src={imageUrl}
                alt={title}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <div className="p-2 text-center text-[var(--text-muted)]">
                <ImageIcon className="w-5 h-5 mx-auto opacity-55" />
                <span className="mt-0.5 block text-[10px] leading-tight">{emptyLabel}</span>
              </div>
            )}
            {(generating || uploading || savingBind) && (
              <div className="absolute inset-0 bg-[var(--bg-paper)]/75 backdrop-blur-xs flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--action-primary)]" />
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              loading={generating}
              icon={<Wand2 className="w-3 h-3 text-[var(--action-primary)]" />}
              onClick={() => void handleGenerate()}
              className="w-full h-7 px-2 text-[11px] justify-center"
            >
              {generateLabel}
            </Button>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                loading={uploading}
                icon={<UploadCloud className="w-3 h-3" />}
                onClick={() => fileInputRef.current?.click()}
                className="flex-1 h-7 px-1.5 text-[11px] border border-[var(--border-subtle)]"
              >
                上传
              </Button>
              {mediaAssets.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant={pickerOpen ? "secondary" : "ghost"}
                  disabled={busy}
                  icon={<GalleryHorizontalEnd className="w-3 h-3" />}
                  onClick={() => setPickerOpen((prev) => !prev)}
                  title="从本书视觉素材库选择"
                  className="h-7 px-2 text-[11px] border border-[var(--border-subtle)]"
                >
                  图库
                </Button>
              )}
              {fileId && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label="移除图片"
                  title="移除图片"
                  onClick={() => void handleRemove()}
                  className="h-7 w-7 p-0 text-[var(--text-muted)] hover:text-[var(--status-danger)] border border-[var(--border-subtle)]"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              )}
            </div>
          </div>
        </div>

        {pickerOpen && mediaAssets.length > 0 && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-1.5 grid grid-cols-4 gap-1 max-h-28 overflow-y-auto">
            {mediaAssets.map((asset) => {
              const active = fileId === asset.file_id;
              return (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => void handleSelectExisting(asset.file_id)}
                  title={asset.caption || asset.kind}
                  className={cn(
                    "aspect-square rounded overflow-hidden border transition-all cursor-pointer",
                    active
                      ? "border-[var(--action-primary)] ring-1 ring-[var(--action-primary)]"
                      : "border-[var(--border-subtle)] hover:border-[var(--action-primary)]/60"
                  )}
                >
                  <img
                    src={`/v1/platform/files/${encodeURIComponent(asset.file_id)}/download`}
                    alt={asset.caption || asset.kind}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="shrink-0 flex flex-col gap-2 w-36 sm:w-44">
      <div className="relative aspect-[3/4] w-full rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-gradient-to-br from-[var(--bg-surface)] via-[var(--bg-paper)] to-[var(--bg-subtle)]/75 shadow-sm flex items-center justify-center group">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-2 w-px bg-[var(--border-subtle)]/80"
        />
        {fileId && !imgFailed ? (
          <img
            src={imageUrl}
            alt={title}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <div className="p-3.5 text-center space-y-2 text-[var(--text-muted)]">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/85 text-[var(--action-primary)]/80 shadow-xs">
              <BookImage className="w-5 h-5" />
            </div>
            <p className="text-[11px] font-medium leading-snug">{emptyLabel}</p>
          </div>
        )}
        {(generating || uploading || savingBind) && (
          <div className="absolute inset-0 bg-[var(--bg-paper)]/75 backdrop-blur-xs flex flex-col items-center justify-center gap-1.5 text-xs text-[var(--text-primary)]">
            <Loader2 className="w-5 h-5 animate-spin text-[var(--action-primary)]" />
            <span>{generating ? "AI 生成中..." : uploading ? "上传中..." : "保存中..."}</span>
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={(e) => void handleUploadFile(e)}
        className="hidden"
      />

      <div className="grid grid-cols-1 gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          loading={generating}
          icon={<Wand2 className="w-3 h-3 text-[var(--action-primary)]" />}
          onClick={() => void handleGenerate()}
          className="h-7 px-2 text-[11px] justify-center"
        >
          {generateLabel}
        </Button>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            loading={uploading}
            icon={<UploadCloud className="w-3 h-3" />}
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 h-7 px-1.5 text-[11px] border border-[var(--border-subtle)]"
          >
            上传
          </Button>
          {mediaAssets.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant={pickerOpen ? "secondary" : "ghost"}
              disabled={busy}
              icon={<GalleryHorizontalEnd className="w-3 h-3" />}
              onClick={() => setPickerOpen((prev) => !prev)}
              title="从本书视觉素材库选择"
              className="h-7 px-2 text-[11px] border border-[var(--border-subtle)]"
            >
              图库
            </Button>
          )}
          {fileId && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label="移除图片"
              title="移除图片"
              onClick={() => void handleRemove()}
              className="h-7 w-7 p-0 text-[var(--text-muted)] hover:text-[var(--status-danger)] border border-[var(--border-subtle)]"
            >
              <Trash2 className="w-3 h-3" />
            </Button>
          )}
        </div>
      </div>

      {pickerOpen && mediaAssets.length > 0 && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 grid grid-cols-3 gap-1 max-h-32 overflow-y-auto">
          {mediaAssets.map((asset) => {
            const active = fileId === asset.file_id;
            if (compact) {
    return (
      <div className="space-y-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={(e) => void handleUploadFile(e)}
          className="hidden"
        />
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "relative w-[76px] h-[76px] shrink-0 overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-paper)]/75 flex items-center justify-center",
              roundedFull ? "rounded-full" : "rounded-xl"
            )}
          >
            {fileId && !imgFailed ? (
              <img
                src={imageUrl}
                alt={title}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <div className="p-2 text-center text-[var(--text-muted)]">
                <ImageIcon className="w-5 h-5 mx-auto opacity-55" />
                <span className="mt-0.5 block text-[10px] leading-tight">{emptyLabel}</span>
              </div>
            )}
            {(generating || uploading || savingBind) && (
              <div className="absolute inset-0 bg-[var(--bg-paper)]/75 backdrop-blur-xs flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--action-primary)]" />
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              loading={generating}
              icon={<Wand2 className="w-3 h-3 text-[var(--action-primary)]" />}
              onClick={() => void handleGenerate()}
              className="w-full h-7 px-2 text-[11px] justify-center"
            >
              {generateLabel}
            </Button>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                loading={uploading}
                icon={<UploadCloud className="w-3 h-3" />}
                onClick={() => fileInputRef.current?.click()}
                className="flex-1 h-7 px-1.5 text-[11px] border border-[var(--border-subtle)]"
              >
                上传
              </Button>
              {mediaAssets.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant={pickerOpen ? "secondary" : "ghost"}
                  disabled={busy}
                  icon={<GalleryHorizontalEnd className="w-3 h-3" />}
                  onClick={() => setPickerOpen((prev) => !prev)}
                  title="从本书视觉素材库选择"
                  className="h-7 px-2 text-[11px] border border-[var(--border-subtle)]"
                >
                  图库
                </Button>
              )}
              {fileId && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label="移除图片"
                  title="移除图片"
                  onClick={() => void handleRemove()}
                  className="h-7 w-7 p-0 text-[var(--text-muted)] hover:text-[var(--status-danger)] border border-[var(--border-subtle)]"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              )}
            </div>
          </div>
        </div>

        {pickerOpen && mediaAssets.length > 0 && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-1.5 grid grid-cols-4 gap-1 max-h-28 overflow-y-auto">
            {mediaAssets.map((asset) => {
              const active = fileId === asset.file_id;
              return (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => void handleSelectExisting(asset.file_id)}
                  title={asset.caption || asset.kind}
                  className={cn(
                    "aspect-square rounded overflow-hidden border transition-all cursor-pointer",
                    active
                      ? "border-[var(--action-primary)] ring-1 ring-[var(--action-primary)]"
                      : "border-[var(--border-subtle)] hover:border-[var(--action-primary)]/60"
                  )}
                >
                  <img
                    src={`/v1/platform/files/${encodeURIComponent(asset.file_id)}/download`}
                    alt={asset.caption || asset.kind}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
              <button
                key={asset.id}
                type="button"
                onClick={() => void handleSelectExisting(asset.file_id)}
                title={asset.caption || asset.kind}
                className={cn(
                  "aspect-square rounded overflow-hidden border transition-all cursor-pointer",
                  active
                    ? "border-[var(--action-primary)] ring-1 ring-[var(--action-primary)]"
                    : "border-[var(--border-subtle)] hover:border-[var(--action-primary)]/60"
                )}
              >
                <img
                  src={`/v1/platform/files/${encodeURIComponent(asset.file_id)}/download`}
                  alt={asset.caption || asset.kind}
                  className="w-full h-full object-cover"
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
