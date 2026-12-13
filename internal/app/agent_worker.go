package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	pe "InkLore/internal/platform/errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

// startAgentWorker starts only after routes, dependencies, and runtime validation succeeded.
// The process owns one worker; its context is independent of HTTP request lifetimes.
func (a *App) startAgentWorker() {
	if a.agentScheduler == nil && a.domains.Budget == nil && a.domains.Outbox == nil && a.domains.Inspiration == nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	a.workerCancel, a.workerDone = cancel, done
	go func() {
		defer close(done)
		if a.domains.Budget != nil {
			recovered := make(chan struct{})
			go func() { defer close(recovered); a.recoverLLMReservations(ctx) }()
			defer func() { cancel(); <-recovered }()
		}
		if a.agentScheduler != nil {
			if a.listenAgentCancellations != nil {
				listenerDone := make(chan struct{})
				go func() { defer close(listenerDone); a.listenAgentCancellations(ctx) }()
				defer func() { cancel(); <-listenerDone }()
			}
			recoveredUsage := make(chan struct{})
			go func() { defer close(recoveredUsage); a.recoverAgentUsageReceipts(ctx) }()
			defer func() { cancel(); <-recoveredUsage }()
		}
		if a.domains.Outbox != nil {
			outboxDone := make(chan struct{})
			go func() {
				defer close(outboxDone)
				_ = a.domains.Outbox.Run(ctx, func(code string) {
					if ctx.Err() == nil {
						log.Printf("outbox dispatch failed: %s", code)
					}
				})
			}()
			defer func() { cancel(); <-outboxDone }()
		}
		if a.domains.Inspiration != nil {
			inspDone := make(chan struct{})
			go func() { defer close(inspDone); a.processInspirationAnalyses(ctx) }()
			defer func() { cancel(); <-inspDone }()
		}
		workerID := uuid.NewString()
		backoff := time.Second
		for ctx.Err() == nil {
			var claimed bool
			var err error
			if a.agentScheduler != nil {
				claimed, err = a.agentScheduler.ClaimAndExecute(ctx, workerID)
			}
			if ctx.Err() != nil {
				return
			}
			wait := time.Second
			if err != nil {
				// Do not include raw database/upstream errors (which can carry SQL or secrets).
				log.Printf("agent worker cycle failed: %s", describeWorkerError(err))
				wait = backoff
				if backoff < 30*time.Second {
					backoff *= 2
				}
			} else {
				backoff = time.Second
				if claimed {
					wait = 250 * time.Millisecond
				}
			}
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
	}()
	if a.activateAgentTools != nil {
		a.activateAgentTools()
	}
}

// describeWorkerError produces a sanitized summary of worker failures without leaking SQL, tokens, or user content.
func describeWorkerError(err error) string {
	if err == nil {
		return "none"
	}
	var parts []string
	var visit func(error)
	visit = func(cur error) {
		if cur == nil {
			return
		}
		if multi, ok := cur.(interface{ Unwrap() []error }); ok {
			for _, sub := range multi.Unwrap() {
				visit(sub)
			}
			return
		}
		var appErr *pe.AppError
		if errors.As(cur, &appErr) && appErr != nil {
			parts = append(parts, fmt.Sprintf("code=%s(%d)", appErr.Code, appErr.HTTPStatus))
			return
		}
		var pgErr *pgconn.PgError
		if errors.As(cur, &pgErr) && pgErr != nil {
			parts = append(parts, fmt.Sprintf("pg_code=%s table=%s constraint=%s", pgErr.Code, pgErr.TableName, pgErr.ConstraintName))
			return
		}
		if errors.Is(cur, context.DeadlineExceeded) {
			parts = append(parts, "context.DeadlineExceeded")
			return
		}
		if errors.Is(cur, context.Canceled) {
			parts = append(parts, "context.Canceled")
			return
		}
		parts = append(parts, fmt.Sprintf("%T", cur))
	}
	visit(err)
	if len(parts) == 0 {
		return fmt.Sprintf("%T", err)
	}
	return strings.Join(parts, "; ")
}

// Reservation recovery has its own bounded loop so a slow model request
// cannot delay crash settlement or permit resending an unknown dispatch.
func (a *App) recoverLLMReservations(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		cycle, cancel := context.WithTimeout(ctx, 10*time.Second)
		_, err := a.domains.Budget.RecoverReservations(cycle, 100)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Printf("llm reservation recovery failed: %s", describeWorkerError(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Receipt reconciliation is independent of the job lease and terminal Run
// status. It never repeats a model call; a duplicate receipt is idempotent.
func (a *App) recoverAgentUsageReceipts(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	var cursor string
	for ctx.Err() == nil {
		cycle, cancel := context.WithTimeout(ctx, 12*time.Second)
		next, _, err := a.agentScheduler.ReconcileSettledUsage(cycle, cursor, 100)
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("agent receipt recovery failed: %s", describeWorkerError(err))
			}
		} else {
			cursor = next
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *App) processInspirationAnalyses(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		cycle, cancel := context.WithTimeout(ctx, 2*time.Minute)
		processed, err := a.domains.Inspiration.ProcessPendingAnalyses(cycle, 5)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Printf("inspiration analysis worker cycle failed: %s", describeWorkerError(err))
		}
		if processed > 0 && ctx.Err() == nil {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
