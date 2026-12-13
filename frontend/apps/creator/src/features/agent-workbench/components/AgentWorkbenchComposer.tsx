import React from 'react';
import { AlertTriangle, ArrowUp, AtSign, ImagePlus, Square, X } from 'lucide-react';
import type {
  AgentApprovalMode,
  CatalogDefinition,
  CatalogTaskPolicy,
  CatalogWorkflow,
  CreatorWorkspacePreferences,
} from '@inklore/contracts';
import { useTranslation } from '@inklore/i18n';
import { AgentAvatarIcon, cn, useImeComposition } from '@inklore/ui';
import { HomeApprovalModeDropdown } from '../../../components/home/HomeComposerDropdowns';
import type {
  ModelCapabilitySpec,
  ServiceTier,
  ThinkingEffort,
  WorkbenchImageAttachment,
} from '../types';
import type { OrchestrationSelectionMode } from '../utils/orchestrationCatalog';
import type { WorkbenchPrefs } from '../store/useWorkbenchPrefs';
import { resolveAgentSpecialty } from '../utils/agentMeta';
import { THINK_LABELS, TIER_LABELS } from '../utils/modelSpecs';
import { ModelCapabilityCascade } from './ModelCapabilityCascade';
import { RunTelemetryStrip } from './RunTelemetryStrip';
import { WorkbenchOrchestratorDropdown } from './WorkbenchOrchestratorDropdown';
import type { WorkbenchSettingsTab } from './WorkbenchSettingsModal';
import { NOVEL_TASK_KINDS } from './agentWorkbenchHelpers';

export interface AgentWorkbenchComposerProps {
  isDesktop: boolean;
  isWideContainer: boolean;
  onSubmit: React.FormEventHandler<HTMLFormElement>;
  ime: ReturnType<typeof useImeComposition>;
  mentionMenuOpen: boolean;
  setMentionMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isRunActive: boolean;
  mentionQuery: string;
  setMentionQuery: (query: string) => void;
  filteredMentionCandidates: CatalogDefinition[];
  mentionCandidates: CatalogDefinition[];
  mentionActiveIdx: number;
  setMentionActiveIdx: React.Dispatch<React.SetStateAction<number>>;
  selectMentionCandidate: (item: CatalogDefinition) => void;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  appendImageFiles: (files: File[]) => Promise<void>;
  initialSelection?: { text: string; startOffset: number; endOffset: number } | null;
  attachedImages: WorkbenchImageAttachment[];
  setAttachedImages: React.Dispatch<React.SetStateAction<WorkbenchImageAttachment[]>>;
  visionMismatch: boolean;
  imageGateNotice: string | null;
  setImageGateNotice: (notice: string | null) => void;
  mentionedDefinition: CatalogDefinition | null;
  mentionedDefinitionId: string | null;
  setMentionedDefinitionId: (id: string | null) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  creating: boolean;
  uncertain: boolean;
  instruction: string;
  setInstruction: (value: string) => void;
  setDraftTouched: (touched: boolean) => void;
  definitions: CatalogDefinition[];
  workflows: CatalogWorkflow[];
  orchestrationMode: OrchestrationSelectionMode;
  setOrchestrationMode: (mode: OrchestrationSelectionMode) => void;
  definitionId: string;
  setDefinitionId: (id: string) => void;
  setWorkflowId: (id: string) => void;
  autoOrchestrator?: CatalogDefinition;
  effectiveWorkflowId: string;
  modelSpecs: ModelCapabilitySpec[];
  decisionModels: ModelCapabilitySpec[];
  prefs: WorkbenchPrefs;
  updatePrefs: (patch: Partial<WorkbenchPrefs>) => void;
  selectedModel: ModelCapabilitySpec | null;
  hasChapterResource: boolean;
  setSelectorTouched: (touched: boolean) => void;
  activeApprovalMode: AgentApprovalMode;
  setApprovalMode: (mode: AgentApprovalMode) => void;
  effectiveWorkspacePrefs: CreatorWorkspacePreferences;
  onOpenSettings: (tab: WorkbenchSettingsTab) => void;
  activeModelId: string;
  activeThinking: ThinkingEffort;
  activeTier: ServiceTier;
  selectionInvalid: boolean;
  modelsLoaded?: boolean;
  effectiveModelDefId: string;
  supportsVision: boolean;
  offline: boolean;
  cancelling: boolean;
  onCancelRun: () => Promise<void>;
  noModelsAvailable: boolean;
  modelMissing: boolean;
  taskKind: string;
  policy: CatalogTaskPolicy | undefined;
  novelId: string;
  novelRevision: number | null;
  chapterId: string;
  chapterRevision: number | null;
  activeChapterTitle?: string;
  chapterTextLength?: number;
  characters?: Array<{ id: string; name: string }>;
  openCluesCount?: number;
  pinnedCharacterNames?: string[];
  onTogglePinCharacter?: (name: string) => void;
  onClearSelection?: () => void;
  hasRun: boolean;
  telemetryStripProps: Omit<React.ComponentProps<typeof RunTelemetryStrip>, 'placement'> | null;
}

export function AgentWorkbenchComposer({
  isDesktop,
  isWideContainer,
  onSubmit,
  ime,
  mentionMenuOpen,
  setMentionMenuOpen,
  isRunActive,
  mentionQuery,
  setMentionQuery,
  filteredMentionCandidates,
  mentionCandidates,
  mentionActiveIdx,
  setMentionActiveIdx,
  selectMentionCandidate,
  imageInputRef,
  appendImageFiles,
  initialSelection,
  attachedImages,
  setAttachedImages,
  visionMismatch,
  imageGateNotice,
  setImageGateNotice,
  mentionedDefinition,
  mentionedDefinitionId,
  setMentionedDefinitionId,
  textareaRef,
  creating,
  uncertain,
  instruction,
  setInstruction,
  setDraftTouched,
  definitions,
  workflows,
  orchestrationMode,
  setOrchestrationMode,
  definitionId,
  setDefinitionId,
  setWorkflowId,
  autoOrchestrator,
  effectiveWorkflowId,
  modelSpecs,
  decisionModels,
  prefs,
  updatePrefs,
  selectedModel,
  hasChapterResource,
  setSelectorTouched,
  activeApprovalMode,
  setApprovalMode,
  effectiveWorkspacePrefs,
  onOpenSettings,
  activeModelId,
  activeThinking,
  activeTier,
  selectionInvalid,
  modelsLoaded,
  effectiveModelDefId,
  supportsVision,
  offline,
  cancelling,
  onCancelRun,
  noModelsAvailable,
  modelMissing,
  taskKind,
  policy,
  novelId,
  novelRevision,
  chapterId,
  chapterRevision,
  activeChapterTitle,
  chapterTextLength = 0,
  characters = [],
  openCluesCount = 0,
  pinnedCharacterNames = [],
  onTogglePinCharacter,
  onClearSelection,
  hasRun,
  telemetryStripProps,
}: AgentWorkbenchComposerProps) {
  const { t } = useTranslation();

  return (
    <div
      className={cn(
        'shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 sm:px-3.5 sm:py-2.5',
        !isDesktop && 'pb-[max(0.625rem,env(safe-area-inset-bottom))]'
      )}
    >
      <form
        onSubmit={onSubmit}
        className={cn(
          'relative flex w-full flex-col rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] shadow-[0_4px_18px_-8px_rgba(20,25,21,0.10)] transition-colors focus-within:border-[var(--action-primary)] focus-within:ring-2 focus-within:ring-[var(--focus-ring)]/20',
          isWideContainer && 'mx-auto max-w-[820px]'
        )}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && ime.shouldBlockKeyAction(event)) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {mentionMenuOpen && !isRunActive ? (
          <div
            role='listbox'
            aria-label='点名专职子代理'
            className='absolute bottom-full left-0 right-0 z-40 mb-1.5 overflow-hidden rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 shadow-lg backdrop-blur-md'
          >
            <div className='flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-[10.5px] font-semibold text-[var(--text-muted)]'>
              <span>点名专职子代理（仅本次生效，发送后自动回到编排）</span>
              {mentionQuery ? (
                <span className='font-mono text-[var(--action-primary)]'>@{mentionQuery}</span>
              ) : null}
            </div>
            {filteredMentionCandidates.length > 0 ? (
              <div className='max-h-52 overflow-y-auto p-1'>
                {filteredMentionCandidates.map((item, idx) => {
                  const active = idx === mentionActiveIdx;
                  return (
                    <button
                      key={item.id}
                      type='button'
                      role='option'
                      aria-selected={active}
                      onMouseEnter={() => setMentionActiveIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectMentionCandidate(item);
                      }}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer',
                        active
                          ? 'bg-[var(--action-primary)]/10 text-[var(--text-primary)]'
                          : 'hover:bg-[var(--bg-subtle)]/65 text-[var(--text-primary)]'
                      )}
                    >
                      <AgentAvatarIcon
                        definitionKey={item.definition_key}
                        taskKinds={item.task_kinds}
                        role={item.node_role}
                        size={20}
                        animated={false}
                      />
                      <span className='min-w-0 flex-1'>
                        <span className='block truncate text-[12px] font-semibold'>
                          {item.title}
                        </span>
                        <span className='block truncate text-[10.5px] text-[var(--text-muted)]'>
                          {resolveAgentSpecialty(item)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className='px-3 py-3 text-center text-[11px] text-[var(--text-muted)]'>
                未找到匹配的子代理
              </div>
            )}
          </div>
        ) : null}
        <input
          ref={imageInputRef}
          type='file'
          accept='image/png,image/jpeg,image/webp,image/gif'
          multiple
          className='hidden'
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (files.length > 0) void appendImageFiles(files);
          }}
        />
        <div className='px-3 pt-2 pb-1'>
          {/* Real-time Context Assembly & 12,000-char Compiler Budget Chips */}
          {(() => {
            const instructionLen = Array.from(instruction).length;
            const selectionLen = initialSelection ? Array.from(initialSelection.text).length : 0;
            const activeLoadChars = (initialSelection ? selectionLen : chapterTextLength) + instructionLen;
            const budgetCap = 12000;
            const budgetPct = Math.min(100, Math.round((activeLoadChars / budgetCap) * 100));
            const overBudget = activeLoadChars > budgetCap;
            const hasContextChips =
              Boolean(initialSelection) ||
              (Boolean(chapterId) && chapterTextLength > 0) ||
              characters.length > 0 ||
              openCluesCount > 0;
            if (!hasContextChips && instructionLen === 0) return null;

            return (
              <div className='mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]'>
                <div className='flex flex-wrap items-center gap-1'>
                  {initialSelection ? (
                    <span className='inline-flex items-center gap-1 rounded-md border border-[var(--action-primary)]/30 bg-[var(--action-primary)]/10 px-1.5 py-0.5 font-medium text-[var(--action-primary)]'>
                      <span>{t('agentWorkbench.contextSelectionChip', selectionLen.toLocaleString())}</span>
                      <span className='font-mono text-[10px] opacity-75 tabular-nums'>
                        {initialSelection.startOffset}–{initialSelection.endOffset}
                      </span>
                      {onClearSelection && !isRunActive ? (
                        <button
                          type='button'
                          aria-label={t('common.close')}
                          onClick={onClearSelection}
                          className='rounded hover:bg-[var(--action-primary)]/15 p-0.5 cursor-pointer'
                        >
                          <X size={10} aria-hidden='true' />
                        </button>
                      ) : null}
                    </span>
                  ) : chapterId && chapterTextLength > 0 ? (
                    <span
                      className='inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-secondary)]'
                      title={activeChapterTitle || undefined}
                    >
                      <span className='max-w-[140px] truncate'>
                        {activeChapterTitle ? `《${activeChapterTitle}》` : ''} · {chapterTextLength.toLocaleString()} 字
                      </span>
                    </span>
                  ) : null}

                  {characters.slice(0, 4).map((ch) => {
                    const pinned = pinnedCharacterNames.includes(ch.name);
                    return (
                      <button
                        key={ch.id}
                        type='button'
                        disabled={isRunActive || !onTogglePinCharacter}
                        onClick={() => onTogglePinCharacter?.(ch.name)}
                        title={t('agentWorkbench.contextPinChar')}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors',
                          pinned
                            ? 'border-[var(--action-primary)]/45 bg-[var(--action-primary)]/12 font-semibold text-[var(--action-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 text-[var(--text-muted)] hover:border-[var(--action-primary)]/35 hover:text-[var(--text-primary)]',
                          !isRunActive && onTogglePinCharacter ? 'cursor-pointer' : 'cursor-default'
                        )}
                      >
                        <span>@{ch.name}</span>
                      </button>
                    );
                  })}

                  {characters.length > 4 ? (
                    <span className='rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-1.5 py-0.5 text-[var(--text-muted)] tabular-nums'>
                      {t('agentWorkbench.contextCharsChip', characters.length)}
                    </span>
                  ) : null}

                  {openCluesCount > 0 ? (
                    <span className='rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-1.5 py-0.5 text-[var(--text-muted)] tabular-nums'>
                      {t('agentWorkbench.contextCluesChip', openCluesCount)}
                    </span>
                  ) : null}
                </div>

                {activeLoadChars > 0 ? (
                  <span
                    title={overBudget ? t('agentWorkbench.contextOverBudgetHint') : undefined}
                    className={cn(
                      'inline-flex items-center gap-1.5 font-mono text-[10px] tabular-nums',
                      overBudget ? 'font-semibold text-[var(--status-warning)]' : 'text-[var(--text-muted)]'
                    )}
                  >
                    <span className='inline-block h-1.5 w-10 overflow-hidden rounded-full bg-[var(--bg-subtle)]'>
                      <span
                        className={cn(
                          'block h-full rounded-full transition-[width] duration-200',
                          overBudget ? 'bg-[var(--status-warning)]' : 'bg-[var(--action-primary)]/75'
                        )}
                        style={{ width: `${budgetPct}%` }}
                      />
                    </span>
                    <span>{t('agentWorkbench.contextBudgetMeter', activeLoadChars.toLocaleString())}</span>
                  </span>
                ) : null}
              </div>
            );
          })()}
          {attachedImages.length > 0 ? (
            <div className='mb-2 flex flex-wrap gap-1.5'>
              {attachedImages.map((img) => (
                <div
                  key={img.id}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-1.5 py-1 text-[11px]',
                    visionMismatch
                      ? 'border-[var(--status-danger)]/50 bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-primary)]'
                  )}
                >
                  <img src={img.dataUrl} alt={img.name} loading='lazy' decoding='async' className='h-6 w-6 rounded object-cover' />
                  <span className='max-w-[110px] truncate'>{img.name}</span>
                  <button
                    type='button'
                    aria-label={t('agentWorkbench.removeImage', img.name)}
                    onClick={() => setAttachedImages((prev) => prev.filter((item) => item.id !== img.id))}
                    className='rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  >
                    <X size={11} aria-hidden='true' />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {visionMismatch ? (
            <div
              role='alert'
              className='mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-danger)]'
            >
              <span className='flex items-center gap-1.5'>
                <AlertTriangle size={12} className='shrink-0' aria-hidden='true' />
                <span>{t('agentWorkbench.visionMismatchWarning')}</span>
              </span>
              <button
                type='button'
                onClick={() => setAttachedImages([])}
                className='rounded border border-[var(--status-danger)]/40 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-danger)] hover:opacity-90'
              >
                {t('agentWorkbench.removeAllImages')}
              </button>
            </div>
          ) : null}
          {imageGateNotice && !visionMismatch ? (
            <div
              role='status'
              className='mb-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]'
            >
              <span>{imageGateNotice}</span>
              <button
                type='button'
                aria-label={t('common.close')}
                onClick={() => setImageGateNotice(null)}
                className='rounded p-0.5 hover:opacity-80'
              >
                <X size={11} aria-hidden='true' />
              </button>
            </div>
          ) : null}
          {mentionedDefinition ? (
            <div className='mb-1.5 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/75 pb-1.5 text-[11px]'>
              <span className='inline-flex min-w-0 items-center gap-1.5 text-[var(--action-primary)]'>
                <AgentAvatarIcon
                  definitionKey={mentionedDefinition.definition_key}
                  taskKinds={mentionedDefinition.task_kinds}
                  role={mentionedDefinition.node_role}
                  size={15}
                  animated={false}
                />
                <span className='truncate font-semibold'>@{mentionedDefinition.title}</span>
                <span className='shrink-0 text-[10px] text-[var(--text-muted)]'>
                  · 仅本次生效
                </span>
              </span>
              <button
                type='button'
                onClick={() => setMentionedDefinitionId(null)}
                aria-label='取消本次子代理点名'
                className='rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer'
              >
                <X size={11} aria-hidden='true' />
              </button>
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            id='agent-wb-instruction'
            aria-label={t('agentWorkbench.instruction')}
            rows={1}
            maxLength={16000}
            disabled={creating || uncertain || isRunActive}
            placeholder='输入创作指令，敲 @ 点名子代理，Enter 发送…'
            value={instruction}
            onChange={(e) => {
              const val = e.target.value;
              setInstruction(val);
              setDraftTouched(true);
              const caret = e.target.selectionStart ?? val.length;
              const match = val.slice(0, caret).match(/(?:^|\s)@([^\s@]{0,24})$/);
              if (match && mentionCandidates.length > 0) {
                setMentionMenuOpen(true);
                setMentionQuery(match[1] ?? '');
                setMentionActiveIdx(0);
              } else {
                setMentionMenuOpen(false);
                setMentionQuery('');
              }
            }}
            onPaste={(e) => {
              const itemFiles = Array.from(e.clipboardData?.items ?? [])
                .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
                .map((item) => item.getAsFile())
                .filter((f): f is File => Boolean(f));
              const directFiles = Array.from(e.clipboardData?.files ?? []).filter((f) =>
                f.type.startsWith('image/')
              );
              const images = itemFiles.length > 0 ? itemFiles : directFiles;
              if (images.length === 0) return;
              e.preventDefault();
              void appendImageFiles(images);
            }}
            onKeyDown={(e) => {
              if (mentionMenuOpen) {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMentionMenuOpen(false);
                  return;
                }
                if (filteredMentionCandidates.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionActiveIdx((i) => (i + 1) % filteredMentionCandidates.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionActiveIdx(
                      (i) => (i - 1 + filteredMentionCandidates.length) % filteredMentionCandidates.length
                    );
                    return;
                  }
                  if (
                    (e.key === 'Enter' || e.key === 'Tab') &&
                    !e.nativeEvent.isComposing &&
                    !ime.isComposingRef.current
                  ) {
                    e.preventDefault();
                    const picked =
                      filteredMentionCandidates[mentionActiveIdx] ?? filteredMentionCandidates[0];
                    if (picked) selectMentionCandidate(picked);
                    return;
                  }
                }
              }
              if (e.key === 'Backspace' && instruction === '' && mentionedDefinitionId) {
                e.preventDefault();
                setMentionedDefinitionId(null);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !ime.isComposingRef.current) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            onCompositionStart={ime.handleCompositionStart}
            onCompositionEnd={ime.handleCompositionEnd}
            className='inklore-field-sizing min-h-[44px] max-h-[168px] overflow-y-auto w-full resize-none border-none bg-transparent text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none'
          />
        </div>

        <div className='flex flex-wrap items-center justify-between gap-1 sm:gap-1.5 border-t border-[var(--border-subtle)] px-2 sm:px-2.5 py-2'>
          <div className='flex min-w-0 flex-wrap items-center gap-1 sm:gap-1.5'>
            <WorkbenchOrchestratorDropdown
              definitions={definitions}
              workflows={workflows}
              mode={orchestrationMode}
              definitionId={
                orchestrationMode === 'auto'
                  ? (autoOrchestrator?.id ?? definitionId)
                  : definitionId || (autoOrchestrator?.id ?? '')
              }
              workflowId={effectiveWorkflowId}
              models={modelSpecs}
              defaultModel={modelSpecs.find((m) => m.id === prefs.modelId) ?? selectedModel ?? null}
              agentModelPrefs={prefs.agentModelPrefs}
              hasChapterResource={hasChapterResource}
              preferredPlacement='up'
              disabled={creating || uncertain || isRunActive}
              onSelectAutoMode={() => {
                setOrchestrationMode('auto');
                setWorkflowId('');
                if (autoOrchestrator) setDefinitionId(autoOrchestrator.id);
                setSelectorTouched(true);
                setDraftTouched(true);
              }}
              onSelectDefinition={(id) => {
                setOrchestrationMode('manual');
                setWorkflowId('');
                setDefinitionId(id);
                setSelectorTouched(true);
                setDraftTouched(true);
              }}
              onSelectWorkflow={(id) => {
                if (!id) {
                  setOrchestrationMode('auto');
                  setWorkflowId('');
                } else {
                  setOrchestrationMode('workflow');
                  setWorkflowId(id);
                }
                setSelectorTouched(true);
                setDraftTouched(true);
              }}
            />
            <HomeApprovalModeDropdown
              approvalMode={activeApprovalMode}
              onSelectApprovalMode={(mode) => {
                setApprovalMode(mode);
                setSelectorTouched(true);
                const nextUrl = new URL(window.location.href);
                nextUrl.searchParams.set('approvalMode', mode);
                window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
              }}
              disabled={creating || uncertain || isRunActive}
              preferredPlacement='up'
              activeReviewerModel={(() => {
                const reviewerId = effectiveWorkspacePrefs.decision_model_id ?? '';
                if (!reviewerId) return null;
                const dm = decisionModels.find((m) => m.id === reviewerId);
                if (dm) {
                  return {
                    label: dm.label,
                    provider: dm.provider,
                    upstreamName: dm.upstreamName,
                    isDecision: true,
                  };
                }
                const lm = modelSpecs.find((m) => m.id === reviewerId);
                return lm
                  ? {
                      label: lm.label,
                      provider: lm.provider,
                      upstreamName: lm.upstreamName,
                      isDecision: false,
                    }
                  : null;
              })()}
              hasPlatformDecisionModel={decisionModels.length > 0}
              onOpenReviewerSettings={() => onOpenSettings('agent')}
            />
            <ModelCapabilityCascade
              models={modelSpecs}
              selectedModelId={activeModelId}
              selectedThinking={activeThinking}
              selectedTier={activeTier}
              thinkTitle='思考强度'
              tierTitle='响应速度'
              thinkLabels={THINK_LABELS}
              tierLabels={TIER_LABELS}
              selectionInvalid={selectionInvalid}
              loading={modelsLoaded === false}
              disabled={creating || uncertain || isRunActive}
              preferredPlacement='up'
              onSelect={(next) => {
                const targetDefId = effectiveModelDefId;
                if (
                  (orchestrationMode === 'manual' && targetDefId) ||
                  (targetDefId && prefs.agentModelPrefs?.[targetDefId])
                ) {
                  updatePrefs({
                    agentModelPrefs: {
                      ...prefs.agentModelPrefs,
                      [targetDefId]: {
                        modelId: next.modelId,
                        thinkingEffort: next.thinkingEffort,
                        serviceTier: next.serviceTier,
                      },
                    },
                  });
                } else {
                  updatePrefs(next);
                }
              }}
            />
          </div>

          <div className='flex shrink-0 items-center gap-1.5'>
            {mentionCandidates.length > 0 ? (
              <button
                type='button'
                disabled={creating || uncertain || isRunActive}
                onClick={() => {
                  setMentionMenuOpen((v) => !v);
                  setMentionQuery('');
                  setMentionActiveIdx(0);
                  window.requestAnimationFrame(() => textareaRef.current?.focus());
                }}
                aria-label='点名专职子代理（仅本次生效）'
                title='点名专职子代理（仅本次生效）'
                className={cn(
                  'inline-flex h-7 w-7 items-center justify-center rounded-lg border text-[11px] font-semibold transition-colors',
                  mentionedDefinition || mentionMenuOpen
                    ? 'border-[var(--action-primary)]/45 bg-[var(--action-primary)]/10 text-[var(--action-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]',
                  (creating || uncertain || isRunActive) && 'cursor-not-allowed opacity-50'
                )}
              >
                <AtSign size={13} aria-hidden='true' />
              </button>
            ) : null}
            <button
              type='button'
              disabled={!supportsVision || offline || creating || uncertain || isRunActive}
              onClick={() => imageInputRef.current?.click()}
              aria-label={
                !selectedModel
                  ? t('agentWorkbench.attachImageNoModel')
                  : !selectedModel.supportsVision
                    ? t('agentWorkbench.attachImageNoVision', selectedModel.label)
                    : t('agentWorkbench.attachImage')
              }
              title={
                !selectedModel
                  ? t('agentWorkbench.attachImageNoModel')
                  : !selectedModel.supportsVision
                    ? t('agentWorkbench.attachImageNoVision', selectedModel.label)
                    : t('agentWorkbench.attachImageTip')
              }
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-lg border text-[11px] font-semibold transition-colors',
                supportsVision
                  ? 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-surface)]'
                  : 'cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-muted)] opacity-50'
              )}
            >
              <ImagePlus size={13} aria-hidden='true' />
            </button>
            {isRunActive ? (
              <button
                type='button'
                disabled={cancelling || offline}
                onClick={() => void onCancelRun()}
                aria-label={t('agentWorkbench.cancelRun')}
                className='grid h-7 w-7 place-items-center rounded-lg bg-[var(--status-danger)] text-white hover:opacity-90 disabled:opacity-50'
              >
                <Square size={11} />
              </button>
            ) : (
              <button
                type='submit'
                disabled={
                  offline ||
                  creating ||
                  (!uncertain &&
                    (!selectedModel ||
                      selectionInvalid ||
                      noModelsAvailable ||
                      modelMissing ||
                      visionMismatch ||
                      !taskKind ||
                      !policy ||
                      !instruction.trim() ||
                      (NOVEL_TASK_KINDS.includes(taskKind as (typeof NOVEL_TASK_KINDS)[number])
                        ? Boolean(novelId) && novelRevision === null
                        : !chapterId || chapterRevision === null)))
                }
                aria-label={uncertain ? t('agentQuestion.retryCreate') : t('agentWorkbench.createRun')}
                className='grid h-7 w-7 place-items-center rounded-lg bg-[var(--action-primary)] text-[var(--action-on-primary)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40'
              >
                <ArrowUp size={13} />
              </button>
            )}
          </div>
        </div>
        {hasRun && telemetryStripProps ? (
          <RunTelemetryStrip placement='composer-footer' {...telemetryStripProps} />
        ) : null}
      </form>
    </div>
  );
}
