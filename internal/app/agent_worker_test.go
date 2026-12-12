package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	pe "InkLore/internal/platform/errors"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestDescribeWorkerErrorSanitizesAndUnwrapsJoin(t *testing.T) {
	t.Parallel()

	pgErr := &pgconn.PgError{
		Code:           "23514",
		TableName:      "agent_run_questions",
		ConstraintName: "agent_run_questions_source_hash_check",
		Message:        "sensitive row details should not leak",
		Detail:         "secret token or body",
	}
	appErr := pe.Contract(409, "agent.version_conflict", nil)
	joined := errors.Join(pgErr, appErr, context.DeadlineExceeded)

	got := describeWorkerError(joined)
	if !strings.Contains(got, "pg_code=23514 table=agent_run_questions constraint=agent_run_questions_source_hash_check") {
		t.Fatalf("expected sanitized PgError summary, got %q", got)
	}
	if !strings.Contains(got, "code=agent.version_conflict(409)") {
		t.Fatalf("expected AppError summary, got %q", got)
	}
	if !strings.Contains(got, "context.DeadlineExceeded") {
		t.Fatalf("expected DeadlineExceeded summary, got %q", got)
	}
	if strings.Contains(got, "sensitive") || strings.Contains(got, "secret") {
		t.Fatalf("expected raw DB message/detail to be stripped, got %q", got)
	}
}
