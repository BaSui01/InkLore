import React from 'react';
import { History, Maximize2, Minimize2, Settings, SquarePen, X } from 'lucide-react';
import type { AgentRunSummary, CatalogDefinition } from '@inklore/contracts';
import { useTranslation } from '@inklore/i18n';
import { AgentAvatarIcon, Button, cn } from '@inklore/ui';
import type { WorkbenchSettingsTab } from './WorkbenchSettingsModal';
import { taskKindLabel } from './agentWorkbenchHelpers';

const NON_TERMINAL_RUN_STATUSES = new Set([
  'queued',
  'pending',
  'ready',
  'running',
  'retry_wait',
  'waiting_approval',
  'waiting_clarification',
  'cancelling',
]);

export interface AgentWorkbenchHeaderProps {
  definition?: CatalogDefinition | null;
  isDesktop: boolean;
  isFullWidth?: boolean;
  onToggleFullWidth?: () => void;
  isRunActive: boolean;
  canStartNewSession: boolean;
  onStartNewSession: () => void;
  historyToggleRef: React.RefObject<HTMLButtonElement | null>;
  historyPopoverRef: React.RefObject<HTMLDivElement | null>;
  historyMenuOpen: boolean;
  onToggleHistoryMenu: () => void;
  history: AgentRunSummary[];
  historyChecked: boolean;
  activeRunId?: string;
  concurrentRuns?: AgentRunSummary[];
  onSelectHistoryRun: (runId: string) => void;
  onOpenSettings: (tab: WorkbenchSettingsTab) => void;
  onAttemptClose: () => void;
  sessionTabs?: React.ReactNode;
  topologyTrigger?: React.ReactNode;
}

export function AgentWorkbenchHeader({
  definition,
  isDesktop,
  isFullWidth,
  onToggleFullWidth,
  isRunActive,
  canStartNewSession,
  onStartNewSession,
  historyToggleRef,
  historyPopoverRef,
  historyMenuOpen,
  onToggleHistoryMenu,
  history,
  historyChecked,
  activeRunId,
  concurrentRuns = [],
  onSelectHistoryRun,
  onOpenSettings,
  onAttemptClose,
  sessionTabs,
  topologyTrigger,
}: AgentWorkbenchHeaderProps) {
  const { t, locale } = useTranslation();

  const activeRuns = concurrentRuns.filter((r) => NON_TERMINAL_RUN_STATUSES.has(r.status));
  const archivedRuns = history.filter((r) => !NON_TERMINAL_RUN_STATUSES.has(r.status));

  return (
    <header
      className={cn(
        'relative flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-3.5',
        isDesktop ? 'h-10' : 'h-11'
      )}
    >
      <h2 id='agent-workbench-title' className='sr-only'>
        {t('agentWorkbench.title')}
      </h2>
      {sessionTabs ? (
        <div className='flex min-w-0 flex-1 items-center gap-1.5'>
          {sessionTabs}
          {topologyTrigger}
        </div>
      ) : (
        <div className='flex min-w-0 items-center gap-2'>
          <AgentAvatarIcon
            definitionKey={definition?.definition_key ?? 'chief_orchestrator'}
            taskKinds={definition?.task_kinds}
            size={16}
            animated={isRunActive}
          />
          <span className='truncate text-xs font-semibold text-[var(--text-primary)]'>
            {definition?.title || t('agentWorkbench.title')}
          </span>
        </div>
      )}

      <div className='flex shrink-0 items-center gap-1'>
        {activeRuns.length > 0 ? (
          <button
            type='button'
            onClick={onToggleHistoryMenu}
            title={t('agentWorkbench.concurrentSection', activeRuns.length)}
            className='inline-flex h-7 items-center gap-1 rounded-full border border-[var(--action-primary)]/30 bg-[var(--action-primary)]/10 px-2 text-[11px] font-semibold text-[var(--action-primary)] tabular-nums transition-colors hover:bg-[var(--action-primary)]/16 cursor-pointer'
          >
            <span className='h-1.5 w-1.5 rounded-full bg-[var(--action-primary)] animate-pulse' />
            <span>{t('agentWorkbench.concurrentActive', activeRuns.length)}</span>
          </button>
        ) : null}

        <Button
          type='button'
          variant='ghost'
          size='icon'
          disabled={!canStartNewSession}
          onClick={onStartNewSession}
          aria-label={t('agentWorkbench.newSession')}
          title={t('agentWorkbench.newSessionTip')}
        >
          <SquarePen size={14} />
        </Button>
        {isDesktop && onToggleFullWidth ? (
          <Button
            type='button'
            variant={isFullWidth ? 'secondary' : 'ghost'}
            size='icon'
            onClick={onToggleFullWidth}
            aria-label={isFullWidth ? t('agentWorkbench.exitFull') : t('agentWorkbench.expandFull')}
            title={isFullWidth ? t('agentWorkbench.exitFull') : t('agentWorkbench.expandFull')}
          >
            {isFullWidth ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </Button>
        ) : null}
        <Button
          ref={historyToggleRef}
          type='button'
          variant={historyMenuOpen ? 'secondary' : 'ghost'}
          size='icon'
          onClick={onToggleHistoryMenu}
          aria-label={t('agentWorkbench.historySwitch')}
          title={t('agentWorkbench.historySwitchTip')}
        >
          <History size={14} />
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          onClick={() => onOpenSettings('layout')}
          aria-label={t('agentWorkbench.settingsTip')}
          title={t('agentWorkbench.settingsTip')}
        >
          <Settings size={14} />
        </Button>
        <Button type='button' variant='ghost' size='icon' onClick={onAttemptClose} aria-label={t('common.close')}>
          <X size={14} />
        </Button>
      </div>

      {historyMenuOpen ? (
        <div
          ref={historyPopoverRef}
          className='absolute right-3 top-11 z-40 w-80 max-w-[calc(100vw-24px)] rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 p-2 shadow-xl backdrop-blur-md space-y-2'
        >
          <div className='flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)]'>
            <span>{t('agentWorkbench.historyRecent')}</span>
            <button
              type='button'
              disabled={isRunActive}
              onClick={onStartNewSession}
              className='inline-flex items-center gap-1 text-[var(--action-primary)] hover:underline disabled:opacity-45 cursor-pointer'
            >
              <SquarePen size={11} aria-hidden='true' />
              <span>{t('agentWorkbench.newSession')}</span>
            </button>
          </div>

          {activeRuns.length > 0 ? (
            <div className='space-y-1 border-b border-[var(--border-subtle)]/75 pb-2'>
              <div className='px-2 text-[10.5px] font-semibold text-[var(--action-primary)]'>
                {t('agentWorkbench.concurrentSection', activeRuns.length)}
              </div>
              {activeRuns.map((item) => (
                <button
                  key={item.id}
                  type='button'
                  onClick={() => onSelectHistoryRun(item.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer',
                    activeRunId === item.id
                      ? 'bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold'
                      : 'hover:bg-[var(--bg-subtle)]/75 text-[var(--text-primary)]'
                  )}
                >
                  <span className='flex min-w-0 items-center gap-2'>
                    <span className='h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--action-primary)] animate-pulse' />
                    <span className='truncate font-medium'>{taskKindLabel(item.task_kind, t)}</span>
                  </span>
                  <span className='shrink-0 text-[10.5px] font-medium text-[var(--text-muted)]'>
                    {t(`agentState.${item.status}`)}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          <div className='max-h-60 overflow-y-auto space-y-0.5'>
            {archivedRuns.length === 0 && activeRuns.length === 0 ? (
              <p className='px-2 py-4 text-center text-[11px] text-[var(--text-muted)]'>
                {historyChecked ? t('agentWorkbench.historyEmpty') : t('agentWorkbench.historyLoading')}
              </p>
            ) : (
              archivedRuns.slice(0, 12).map((item) => {
                const isSuccess = item.status === 'succeeded' || item.status === 'completed';
                const isFailed = item.status === 'failed' || item.status === 'cancelled';
                const timeStr = (() => {
                  const ts = Date.parse(item.created_at);
                  if (!Number.isFinite(ts)) return '';
                  return new Date(ts).toLocaleString(locale === 'en-US' ? 'en-US' : 'zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                })();
                return (
                  <button
                    key={item.id}
                    type='button'
                    onClick={() => onSelectHistoryRun(item.id)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11.5px] transition-colors cursor-pointer',
                      activeRunId === item.id
                        ? 'bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold'
                        : 'hover:bg-[var(--bg-subtle)]/75 text-[var(--text-primary)]'
                    )}
                  >
                    <span className='flex min-w-0 items-center gap-2'>
                      <span
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          isSuccess
                            ? 'bg-[var(--status-success)]'
                            : isFailed
                              ? 'bg-[var(--status-danger)]'
                              : 'bg-[var(--status-warning)] animate-pulse'
                        )}
                      />
                      <span className='min-w-0'>
                        <span className='block truncate font-medium'>{taskKindLabel(item.task_kind, t)}</span>
                        {timeStr ? (
                          <span className='block font-mono text-[10.5px] text-[var(--text-muted)]'>
                            {timeStr}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className='shrink-0 text-[10.5px] font-medium text-[var(--text-muted)]'>
                      {t(`agentState.${item.status}`)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </header>
  );
}
