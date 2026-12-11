import React from 'react';
import { History, Maximize2, Minimize2, Settings, SquarePen, X } from 'lucide-react';
import type { AgentRunSummary, CatalogDefinition } from '@inklore/contracts';
import { useTranslation } from '@inklore/i18n';
import { AgentAvatarIcon, Button, cn } from '@inklore/ui';
import type { WorkbenchSettingsTab } from './WorkbenchSettingsModal';
import { taskKindLabel } from './agentWorkbenchHelpers';

export interface AgentWorkbenchHeaderProps {
  definition?: CatalogDefinition | null;
  isDesktop: boolean;
  isFullWidth?: boolean;
  onToggleFullWidth?: () => void;
  isRunActive: boolean;
  activeRunStatus: string | null;
  isReconnecting: boolean;
  hasActiveSubagent: boolean;
  hasActiveTools: boolean;
  hasTextBuffer: boolean;
  leadNodePhase?: string;
  canStartNewSession: boolean;
  onStartNewSession: () => void;
  historyToggleRef: React.RefObject<HTMLButtonElement | null>;
  historyPopoverRef: React.RefObject<HTMLDivElement | null>;
  historyMenuOpen: boolean;
  onToggleHistoryMenu: () => void;
  history: AgentRunSummary[];
  historyChecked: boolean;
  activeRunId?: string;
  onSelectHistoryRun: (runId: string) => void;
  onOpenSettings: (tab: WorkbenchSettingsTab) => void;
  onAttemptClose: () => void;
}

export function AgentWorkbenchHeader({
  definition,
  isDesktop,
  isFullWidth,
  onToggleFullWidth,
  isRunActive,
  activeRunStatus,
  isReconnecting,
  hasActiveSubagent,
  hasActiveTools,
  hasTextBuffer,
  leadNodePhase,
  canStartNewSession,
  onStartNewSession,
  historyToggleRef,
  historyPopoverRef,
  historyMenuOpen,
  onToggleHistoryMenu,
  history,
  historyChecked,
  activeRunId,
  onSelectHistoryRun,
  onOpenSettings,
  onAttemptClose,
}: AgentWorkbenchHeaderProps) {
  const { t } = useTranslation();

  return (
    <header
      className={cn(
        'relative flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 sm:px-4',
        isDesktop ? 'h-10' : 'h-11'
      )}
    >
      <div className='flex min-w-0 items-center gap-2'>
        <AgentAvatarIcon
          definitionKey={definition?.definition_key ?? 'chief_orchestrator'}
          taskKinds={definition?.task_kinds}
          size={18}
          animated={isRunActive}
        />
        <h2 id='agent-workbench-title' className='truncate text-xs font-bold text-[var(--text-primary)]'>
          {t('agentWorkbench.title')}
        </h2>
        {(() => {
          if (!activeRunStatus) return null;
          let badgeLabel = t(`agentState.${activeRunStatus}`);
          let badgeTone: 'primary' | 'warning' | 'danger' | 'neutral' = 'primary';
          let animateDot = isRunActive;

          if (isRunActive && isReconnecting) {
            badgeLabel = '重连事件流';
            badgeTone = 'warning';
          } else if (activeRunStatus === 'waiting_clarification') {
            badgeLabel = t('agentState.waiting_clarification');
            badgeTone = 'warning';
            animateDot = false;
          } else if (activeRunStatus === 'waiting_approval') {
            badgeLabel = t('agentState.waiting_approval');
            badgeTone = 'warning';
            animateDot = false;
          } else if (activeRunStatus === 'queued') {
            badgeLabel = t('agentState.queued');
            badgeTone = 'neutral';
          } else if (activeRunStatus === 'cancelling') {
            badgeLabel = t('agentState.cancelling');
            badgeTone = 'warning';
          } else if (isRunActive) {
            if (hasActiveSubagent) badgeLabel = '子代理执行中';
            else if (hasActiveTools) badgeLabel = '调用工具中';
            else if (hasTextBuffer) badgeLabel = '生成正文中';
            else if (leadNodePhase === 'observe') badgeLabel = '整理结果中';
            else badgeLabel = '思考中';
            badgeTone = 'primary';
          } else if (activeRunStatus === 'failed') {
            badgeLabel = t('agentState.failed');
            badgeTone = 'danger';
            animateDot = false;
          } else if (activeRunStatus === 'cancelled') {
            badgeLabel = t('agentState.cancelled');
            badgeTone = 'neutral';
            animateDot = false;
          } else {
            return null;
          }

          const toneClasses =
            badgeTone === 'danger'
              ? 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
              : badgeTone === 'warning'
                ? 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
                : badgeTone === 'neutral'
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  : 'bg-[var(--action-primary)]/10 text-[var(--action-primary)]';
          const dotClasses =
            badgeTone === 'danger'
              ? 'bg-[var(--status-danger)]'
              : badgeTone === 'warning'
                ? 'bg-[var(--status-warning)]'
                : badgeTone === 'neutral'
                  ? 'bg-[var(--text-muted)]'
                  : 'bg-[var(--action-primary)]';

          return (
            <span
              data-testid='workbench-run-status-pill'
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                toneClasses
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', dotClasses, animateDot && 'animate-pulse')} />
              <span>{badgeLabel}</span>
            </span>
          );
        })()}
      </div>
      <div className='flex items-center gap-0.5'>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          disabled={!canStartNewSession}
          onClick={onStartNewSession}
          aria-label='新建会话'
          title='新建空白会话'
        >
          <SquarePen size={14} />
        </Button>
        {isDesktop && onToggleFullWidth ? (
          <Button
            type='button'
            variant={isFullWidth ? 'secondary' : 'ghost'}
            size='icon'
            onClick={onToggleFullWidth}
            aria-label={isFullWidth ? '退出全页展开' : '全页展开工作台'}
            title={isFullWidth ? '退出全页展开' : '全页展开工作台'}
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
          aria-label='历史会话切换'
          title='切换历史会话'
        >
          <History size={14} />
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          onClick={() => onOpenSettings('layout')}
          aria-label='工作台设置'
          title='工作台设置与模型偏好'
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
          className='absolute right-3 top-11 z-40 w-76 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 p-2 shadow-xl backdrop-blur-md space-y-1.5'
        >
          <div className='flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)]'>
            <span>最近会话记录</span>
            <button
              type='button'
              disabled={isRunActive}
              onClick={onStartNewSession}
              className='inline-flex items-center gap-1 text-[var(--action-primary)] hover:underline disabled:opacity-45 cursor-pointer'
            >
              <SquarePen size={11} aria-hidden='true' />
              <span>新建会话</span>
            </button>
          </div>
          <div className='max-h-60 overflow-y-auto space-y-0.5'>
            {history.length === 0 ? (
              <p className='px-2 py-4 text-center text-[11px] text-[var(--text-muted)]'>
                {historyChecked ? '暂无历史运行会话' : '正在加载历史会话...'}
              </p>
            ) : (
              history.slice(0, 12).map((item) => {
                const isSuccess = item.status === 'succeeded' || item.status === 'completed';
                const isFailed = item.status === 'failed' || item.status === 'cancelled';
                const timeStr = (() => {
                  const ts = Date.parse(item.created_at);
                  if (!Number.isFinite(ts)) return '';
                  return new Date(ts).toLocaleString('zh-CN', {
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
                        <span className='block truncate font-medium'>{taskKindLabel(item.task_kind)}</span>
                        {timeStr ? (
                          <span className='block font-mono text-[10px] text-[var(--text-muted)]'>
                            {timeStr}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className='shrink-0 text-[10px] font-medium text-[var(--text-muted)]'>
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
