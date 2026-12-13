package infrastructure

import (
	"context"
	"log/slog"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/jackc/pgx/v5"
)

// Notifications are hints. The worker confirms cancellation against committed
// state before interrupting an in-flight request.
func (a *JobsAdapter) WatchRunJobCancellation(lease *d.RunJobLease) (<-chan struct{}, func()) {
	key := lease.TenantID + ":" + lease.JobID
	ch := make(chan struct{}, 1)
	a.cancellations.Store(key, ch)
	return ch, func() { a.cancellations.CompareAndDelete(key, ch) }
}

func (a *JobsAdapter) RunJobCancelled(ctx context.Context, lease *d.RunJobLease) (bool, error) {
	db, err := a.manager.DB(ctx)
	if err != nil {
		return false, err
	}
	var cancelled bool
	err = db.Raw(`SELECT EXISTS (SELECT 1 FROM platform_jobs
		WHERE tenant_id=? AND id=? AND resource_id=? AND domain='agent' AND job_kind='run'
		AND state='cancelled')`, lease.TenantID, lease.JobID, lease.RunID).Scan(&cancelled).Error
	return cancelled, err
}

// Each worker process owns one session for LISTEN, outside the transaction pool.
// A reconnect always rechecks active jobs to cover the gap.
func (a *JobsAdapter) ListenForCancellations(ctx context.Context, dsn string) {
	for ctx.Err() == nil {
		a.listenForCancellations(ctx, dsn)
		if ctx.Err() != nil {
			return
		}
		slog.WarnContext(ctx, "agent cancellation listener disconnected, reconnecting")
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

func (a *JobsAdapter) listenForCancellations(ctx context.Context, dsn string) {
	setup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	conn, err := pgx.Connect(setup, dsn)
	if err != nil {
		return
	}
	defer func() {
		closeCtx, stop := context.WithTimeout(context.Background(), time.Second)
		defer stop()
		if err := conn.Close(closeCtx); err != nil {
			slog.Warn("agent cancellation listener close failed")
		}
	}()
	if _, err = conn.Exec(setup, "LISTEN inklore_agent_cancel"); err != nil {
		return
	}
	cancel()
	signal := func(value any) {
		select {
		case value.(chan struct{}) <- struct{}{}:
		default:
		}
	}
	a.cancellations.Range(func(_, value any) bool { signal(value); return true })
	for ctx.Err() == nil {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			return
		}
		if value, ok := a.cancellations.Load(notification.Payload); ok {
			signal(value)
		}
	}
}
