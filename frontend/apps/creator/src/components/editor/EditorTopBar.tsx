import React from "react";
import {
  ArrowLeft,
  BookOpen,
  CloudUpload,
  Download,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
} from "lucide-react";
import { Button, ErrorPresenter } from "@inklore/ui";
import { isApiError } from "@inklore/contracts";
import { useTranslation } from "@inklore/i18n";

export interface EditorTopBarProps {
  novelTitle?: string;
  hasNovel: boolean;
  zenMode: boolean;
  isChapterLoaded: boolean;
  bodyLoading: boolean;
  saveStatus: "saved" | "saving" | "unsaved";
  sidebarOpen: boolean;
  workbenchOpen: boolean;
  loadError: unknown;
  bodyLoadError: unknown;
  saveError: unknown;
  switchBlocked: boolean;
  hasUnsavedDraft: boolean;
  saveIntentActive: boolean;
  onBackClick: () => void;
  onToggleSidebar: () => void;
  onToggleZenMode: () => void;
  onOpenExport: () => void;
  onToggleWorkbench: () => void;
  onRetryLoadNovel: () => void;
  onRetryLoadBody: () => void;
  onRetrySave: () => void;
  onDownloadDraft: () => void;
}

export function EditorTopBar({
  novelTitle,
  hasNovel,
  zenMode,
  isChapterLoaded,
  bodyLoading,
  saveStatus,
  sidebarOpen,
  workbenchOpen,
  loadError,
  bodyLoadError,
  saveError,
  switchBlocked,
  hasUnsavedDraft,
  saveIntentActive,
  onBackClick,
  onToggleSidebar,
  onToggleZenMode,
  onOpenExport,
  onToggleWorkbench,
  onRetryLoadNovel,
  onRetryLoadBody,
  onRetrySave,
  onDownloadDraft,
}: EditorTopBarProps) {
  const { t } = useTranslation();

  const saveRetryable =
    saveIntentActive &&
    (!isApiError(saveError) ||
      saveError.httpStatus >= 500 ||
      saveError.code === "platform.operation_in_progress");

  return (
    <>
      {/* 1. Top Bar */}
      <header className="min-h-[48px] border-b border-[var(--border-decorative)] px-2.5 sm:px-4 py-1.5 flex items-center justify-between gap-2 text-xs shrink-0 bg-[var(--bg-surface)]/92 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onBackClick}
            aria-label={t("editor.backHomeTitle")}
            title={t("editor.backHomeTitle")}
            className="h-8 w-8 shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </Button>

          {!zenMode && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onToggleSidebar}
              aria-label={sidebarOpen ? t("editor.sidebarCollapse") : t("editor.sidebarExpand")}
              title={sidebarOpen ? t("editor.sidebarCollapse") : t("editor.sidebarExpand")}
              className="hidden md:inline-flex h-8 w-8 shrink-0"
            >
              <PanelLeft className="w-4 h-4" />
            </Button>
          )}

          <div className="hidden md:block h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

          <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] font-medium min-w-0 max-w-[160px] sm:max-w-[240px]">
            <BookOpen className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
            <span className="truncate text-[var(--text-primary)]">
              {novelTitle || t("editor.untitledNovel")}
            </span>
          </div>
        </div>

        {/* Right Section */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5 text-[var(--text-secondary)]">
          <Button
            type="button"
            variant={zenMode ? "primary" : "ghost"}
            size="sm"
            onClick={onToggleZenMode}
            title={t("editor.zenTitle")}
            icon={zenMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            className="hidden md:inline-flex h-7 px-2 text-xs"
          >
            {zenMode ? t("editor.zenExit") : t("editor.zenEnter")}
          </Button>
          {/* Save Status (only shown while loading, saving, or unsaved) */}
          {(!isChapterLoaded || saveStatus !== "saved") && (
            <div className="flex items-center gap-1.5 text-xs font-medium tabular-nums">
              {!isChapterLoaded ? (
                <span className="hidden sm:inline text-[var(--text-muted)]" role="status">
                  {bodyLoading ? t("editor.bodyLoading") : t("editor.bodyUnavailable")}
                </span>
              ) : saveStatus === "saving" ? (
                <span className="inline-flex items-center gap-1 text-[var(--status-warning)]">
                  <CloudUpload className="w-3.5 h-3.5 animate-pulse" />
                  <span className="hidden sm:inline">{t("common.saving")}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[var(--status-warning)]" role="status">
                  <span className="h-2 w-2 rounded-full bg-[var(--status-warning)]" aria-hidden="true" />
                  <span className="hidden sm:inline">{t("editor.unsaved")}</span>
                </span>
              )}
            </div>
          )}

          <div className="hidden sm:block h-4 w-px bg-[var(--border-subtle)]" />

          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!hasNovel || saveStatus === "saving"}
            disabledReason={
              !hasNovel
                ? t("editor.loadingNovel")
                : saveStatus === "saving"
                  ? t("editor.savingDraftWait")
                  : undefined
            }
            onClick={onOpenExport}
            icon={<Download className="h-3.5 w-3.5" />}
            className="hidden sm:inline-flex"
          >
            {t("export.title")}
          </Button>

          <Button
            type="button"
            variant={workbenchOpen && !zenMode ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={workbenchOpen && !zenMode}
            aria-label="切换右侧 Agent 栏"
            title={workbenchOpen && !zenMode ? "收起右侧 Agent 栏" : "展开右侧 Agent 栏"}
            onClick={onToggleWorkbench}
            icon={<PanelRight className="h-3.5 w-3.5" />}
            className="hidden md:inline-flex h-7 px-2 text-xs"
          >
            Agent 栏
          </Button>
        </div>
      </header>

      {/* Error / Status Banner Region */}
      {(loadError != null || bodyLoadError != null || saveError != null || switchBlocked) && (
        <div
          className="max-h-[38vh] overflow-y-auto border-b border-[var(--border-decorative)] bg-[var(--bg-surface)] px-4 py-2.5 space-y-2"
          role="region"
          aria-label={t("common.details")}
        >
          {loadError != null && (
            <ErrorPresenter
              error={loadError}
              variant="inline"
              context={{ operationLabel: t("editor.loadFailed") }}
              onRetry={onRetryLoadNovel}
            />
          )}
          {bodyLoadError != null && (
            <ErrorPresenter
              error={bodyLoadError}
              variant="inline"
              context={{ operationLabel: t("editor.bodyUnavailable") }}
              onRetry={onRetryLoadBody}
            />
          )}
          {saveError != null && (
            <>
              <ErrorPresenter
                error={saveError}
                variant="inline"
                context={{ operationLabel: t("editor.saveFailed"), hasDraft: true }}
                onRetry={saveRetryable ? onRetrySave : undefined}
              />
              {(!isApiError(saveError) ||
                saveError.httpStatus >= 500 ||
                saveError.code === "platform.operation_in_progress") && (
                <p className="text-xs font-medium text-[var(--status-warning)]">
                  {t("editor.saveUnknown")}
                </p>
              )}
            </>
          )}
          {switchBlocked && (
            <p role="alert" className="text-xs font-medium text-[var(--status-warning)]">
              {t("editor.switchBlocked")}
            </p>
          )}
          {hasUnsavedDraft && (
            <Button variant="outline" size="sm" onClick={onDownloadDraft}>
              {t("editor.downloadDraft")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
