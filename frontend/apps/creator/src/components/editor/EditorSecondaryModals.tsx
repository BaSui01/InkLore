import React from "react";
import { History } from "lucide-react";
import { Badge, Button, ConfirmDialog, DiffView, ErrorPresenter, Input, Modal } from "@inklore/ui";
import type { RecoverySnapshot } from "@inklore/recovery";
import { useTranslation } from "@inklore/i18n";
import type { Chapter, ChapterDiff, ChapterVersionSummary, LlmModel } from "@inklore/contracts";
import type { ApiSDK } from "@inklore/transport";
import { CreatorAgentSettingsModal } from "../CreatorAgentSettingsModal";
import { ComplianceReviewModal } from "../../routes/ComplianceReviewModal";
import { ConflictResolutionModal } from "../../routes/ConflictResolutionModal";
import { ConfirmChapterModal } from "../../routes/ConfirmChapterModal";
import { ExportNovelDialog } from "../../routes/ExportNovelDialog";
import { formatRecoveryHHMM } from "./editorRouteUtils";

export interface EditorSecondaryModalsProps {
  api: ApiSDK;
  effectiveNovelId: string;
  activeChapter: Chapter | null;
  currentRevision: number;
  bodyText: string;
  availableModels: LlmModel[];

  createChapterModalOpen: boolean;
  creatingChapter: boolean;
  newChapterTitle: string;
  createChapterError: unknown;
  onChangeNewChapterTitle: (title: string) => void;
  onCloseCreateChapter: () => void;
  onCreateChapter: () => void | Promise<void>;

  conflictModalOpen: boolean;
  onCloseConflictModal: () => void;
  onUseServer: React.ComponentProps<typeof ConflictResolutionModal>["onUseServer"];
  onOverwriteWithLocal: React.ComponentProps<typeof ConflictResolutionModal>["onOverwriteWithLocal"];

  recoveryDraft: {
    snapshot: RecoverySnapshot;
    serverBody: string;
    serverRevision: number;
  } | null;
  recoveryDiffOpen: boolean;
  clearingRecovery: boolean;
  onCloseRecoveryDiff: () => void;
  onDismissRecoveryDraft: () => void | Promise<void>;
  onRestoreRecoveryDraft: () => void;

  confirmModalOpen: boolean;
  onCloseConfirmModal: () => void;
  onChapterConfirmSuccess: React.ComponentProps<typeof ConfirmChapterModal>["onSuccess"];

  diffModalOpen: boolean;
  diffLoading: boolean;
  diffError: unknown;
  diffPreview: {
    fromVersion: ChapterVersionSummary;
    toVersion: ChapterVersionSummary;
    diff: ChapterDiff;
    leftBody: string;
    rightBody: string;
  } | null;
  rollbackBlocked: boolean;
  onCloseDiffModal: () => void;
  onRetryDiff: () => void;
  onOpenRollbackConfirm: () => void;

  rollbackConfirmOpen: boolean;
  rollingBack: boolean;
  onCloseRollbackConfirm: () => void;
  onConfirmRollback: () => void | Promise<void>;

  agentModelSettingsOpen: boolean;
  onCloseAgentModelSettings: () => void;

  exportOpen: boolean;
  onCloseExport: () => void;

  complianceModalOpen: boolean;
  onCloseComplianceModal: () => void;
  onAdoptComplianceSuggestion: React.ComponentProps<typeof ComplianceReviewModal>["onAdoptSuggestion"];
}

export function EditorSecondaryModals({
  api,
  effectiveNovelId,
  activeChapter,
  currentRevision,
  bodyText,
  availableModels,
  createChapterModalOpen,
  creatingChapter,
  newChapterTitle,
  createChapterError,
  onChangeNewChapterTitle,
  onCloseCreateChapter,
  onCreateChapter,
  conflictModalOpen,
  onCloseConflictModal,
  onUseServer,
  onOverwriteWithLocal,
  recoveryDraft,
  recoveryDiffOpen,
  clearingRecovery,
  onCloseRecoveryDiff,
  onDismissRecoveryDraft,
  onRestoreRecoveryDraft,
  confirmModalOpen,
  onCloseConfirmModal,
  onChapterConfirmSuccess,
  diffModalOpen,
  diffLoading,
  diffError,
  diffPreview,
  rollbackBlocked,
  onCloseDiffModal,
  onRetryDiff,
  onOpenRollbackConfirm,
  rollbackConfirmOpen,
  rollingBack,
  onCloseRollbackConfirm,
  onConfirmRollback,
  agentModelSettingsOpen,
  onCloseAgentModelSettings,
  exportOpen,
  onCloseExport,
  complianceModalOpen,
  onCloseComplianceModal,
  onAdoptComplianceSuggestion,
}: EditorSecondaryModalsProps) {
  const { t } = useTranslation();

  return (
    <>
      {/* Create Chapter Modal */}
      <Modal
        open={createChapterModalOpen}
        onClose={() => {
          if (!creatingChapter) onCloseCreateChapter();
        }}
        dirty={Boolean(newChapterTitle.trim())}
        title="在数据库中创建新章节"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button
              variant="ghost"
              disabled={creatingChapter}
              onClick={onCloseCreateChapter}
            >
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingChapter}
              disabled={!newChapterTitle.trim()}
              onClick={() => void onCreateChapter()}
            >
              确认创建
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {createChapterError != null && (
            <ErrorPresenter
              error={createChapterError}
              variant="inline"
              context={{ operationLabel: "新建章节" }}
            />
          )}
          <label
            htmlFor="editor-new-chapter-title"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            章节标题
          </label>
          <Input
            id="editor-new-chapter-title"
            value={newChapterTitle}
            onChange={(e) => onChangeNewChapterTitle(e.target.value)}
            onPressEnter={() => {
              if (!creatingChapter && newChapterTitle.trim()) {
                void onCreateChapter();
              }
            }}
            placeholder="例如：第1章 诸神审判，我以魔血染青天"
          />
        </div>
      </Modal>

      {/* 409 版本冲突解决弹窗 */}
      {activeChapter && (
        <ConflictResolutionModal
          open={conflictModalOpen}
          chapterId={activeChapter.id}
          localBody={bodyText}
          onClose={onCloseConflictModal}
          onUseServer={onUseServer}
          onOverwriteWithLocal={onOverwriteWithLocal}
        />
      )}

      {/* 离线草稿对比与恢复弹窗 */}
      {activeChapter && recoveryDraft && (
        <Modal
          open={recoveryDiffOpen}
          onClose={onCloseRecoveryDiff}
          maxWidth="4xl"
          title={
            <div className="flex flex-wrap items-center gap-2">
              <span>离线草稿对比与恢复</span>
              <Badge size="sm" variant="warning" className="font-mono tabular-nums">
                保存于 {formatRecoveryHHMM(recoveryDraft.snapshot.saved_at)}
              </Badge>
            </div>
          }
          footer={
            <div className="flex flex-wrap items-center justify-between w-full gap-2">
              <Button variant="ghost" onClick={onCloseRecoveryDiff}>
                取消
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  loading={clearingRecovery}
                  onClick={() => void onDismissRecoveryDraft()}
                >
                  忽略并清理
                </Button>
                <Button variant="primary" onClick={onRestoreRecoveryDraft}>
                  恢复本地草稿
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              请核对服务端当前版本与本地离线备份的差异。点击「恢复本地草稿」将把本地内容载入编辑器（需手动或自动保存同步至云端）。
            </p>
            <DiffView
              left={{
                resourceId: activeChapter.id,
                revision: recoveryDraft.serverRevision,
                contentHash: "",
                text: recoveryDraft.serverBody,
                status: "loaded",
              }}
              right={{
                resourceId: activeChapter.id,
                revision: recoveryDraft.snapshot.base_revision,
                contentHash: recoveryDraft.snapshot.base_hash,
                text: recoveryDraft.snapshot.draft,
                status: "loaded",
              }}
              leftLabel="服务端当前正文"
              rightLabel={`本地离线草稿 (${formatRecoveryHHMM(recoveryDraft.snapshot.saved_at)})`}
              readOnly
            />
          </div>
        </Modal>
      )}

      {/* 章节正式确认与事实入账弹窗 */}
      {activeChapter && (
        <ConfirmChapterModal
          open={confirmModalOpen}
          novelId={effectiveNovelId}
          chapter={activeChapter}
          onClose={onCloseConfirmModal}
          onSuccess={onChapterConfirmSuccess}
        />
      )}

      {/* 章节版本差异对比弹窗 */}
      {activeChapter && (
        <Modal
          open={diffModalOpen}
          onClose={onCloseDiffModal}
          maxWidth="4xl"
          title={
            <div className="flex flex-wrap items-center gap-2">
              <span>{t("editor.diffModalTitle")}</span>
              {diffPreview ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                    rev.{diffPreview.fromVersion.chapter_revision} · {diffPreview.fromVersion.source}
                  </Badge>
                  <span className="text-[var(--text-muted)]">-&gt;</span>
                  <Badge
                    size="sm"
                    variant={diffPreview.toVersion.source === "agent" ? "info" : "default"}
                    className="font-mono tabular-nums"
                  >
                    rev.{diffPreview.toVersion.chapter_revision} · {diffPreview.toVersion.source}
                  </Badge>
                </div>
              ) : null}
            </div>
          }
          footer={
            <div className="flex w-full items-center justify-between gap-2">
              <Button variant="ghost" onClick={onCloseDiffModal}>
                {t("common.close")}
              </Button>
              <Button
                variant="outline"
                icon={<History className="w-3.5 h-3.5" />}
                disabled={rollbackBlocked}
                onClick={onOpenRollbackConfirm}
              >
                {t("editor.rollbackPrevBtn")}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            {diffLoading && (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]" role="status">
                {t("common.loading")}
              </div>
            )}
            {diffError != null && (
              <ErrorPresenter
                error={diffError}
                variant="inline"
                onRetry={onRetryDiff}
              />
            )}
            {!diffLoading && diffPreview && (
              <DiffView
                left={{
                  resourceId: activeChapter.id,
                  revision: diffPreview.fromVersion.chapter_revision,
                  contentHash: diffPreview.fromVersion.content_hash,
                  text: diffPreview.leftBody,
                  status: "loaded",
                }}
                right={{
                  resourceId: activeChapter.id,
                  revision: diffPreview.toVersion.chapter_revision,
                  contentHash: diffPreview.toVersion.content_hash,
                  text: diffPreview.rightBody,
                  status: "loaded",
                }}
                leftLabel={`rev.${diffPreview.fromVersion.chapter_revision} (${diffPreview.fromVersion.source})`}
                rightLabel={`rev.${diffPreview.toVersion.chapter_revision} (${diffPreview.toVersion.source})`}
                readOnly
              />
            )}
          </div>
        </Modal>
      )}

      {/* 回滚上一版确认弹窗 */}
      <ConfirmDialog
        open={rollbackConfirmOpen}
        onClose={() => {
          if (!rollingBack) onCloseRollbackConfirm();
        }}
        onConfirm={onConfirmRollback}
        variant="warning"
        loading={rollingBack}
        title={t("editor.rollbackPrevBtn")}
        description={t("editor.rollbackConfirm")}
        confirmText={t("editor.rollbackPrevBtn")}
        cancelText={t("common.cancel")}
      />

      <CreatorAgentSettingsModal
        open={agentModelSettingsOpen}
        onClose={onCloseAgentModelSettings}
        models={availableModels}
        novelId={effectiveNovelId || undefined}
      />

      {/* Compliance review suggestions require the author to apply them. */}
      {effectiveNovelId ? (
        <ExportNovelDialog
          key={effectiveNovelId}
          open={exportOpen}
          novelId={effectiveNovelId}
          onClose={onCloseExport}
        />
      ) : null}
      <ComplianceReviewModal
        open={complianceModalOpen}
        onClose={onCloseComplianceModal}
        api={api}
        novelId={effectiveNovelId}
        chapterId={activeChapter?.id || ""}
        chapterRevision={currentRevision || 1}
        chapterTitle={activeChapter?.title || ""}
        bodyText={bodyText}
        onAdoptSuggestion={onAdoptComplianceSuggestion}
      />
    </>
  );
}
