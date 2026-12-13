package database

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"InkLore/internal/platform/metrics"

	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

func TestExtractSafeSQLOperation(t *testing.T) {
	cases := []struct {
		name      string
		rawSQL    string
		wantOp    string
		wantTable string
	}{
		{
			name:      "select with sensitive literals",
			rawSQL:    `SELECT id, password_hash FROM "public"."platform_users" WHERE email = 'secret@example.com' AND note = 'super secret prose'`,
			wantOp:    "sql.select.platform_users",
			wantTable: "platform_users",
		},
		{
			name:      "insert with values",
			rawSQL:    `INSERT INTO "content_novels" (id, title) VALUES ('uuid-1', 'My Secret Novel')`,
			wantOp:    "sql.insert.content_novels",
			wantTable: "content_novels",
		},
		{
			name:      "update with quoted table",
			rawSQL:    `UPDATE "content_chapters" SET body='private chapter text' WHERE id='123'`,
			wantOp:    "sql.update.content_chapters",
			wantTable: "content_chapters",
		},
		{
			name:      "delete from table",
			rawSQL:    `DELETE FROM inspiration_cards WHERE id = 'abc'`,
			wantOp:    "sql.delete.inspiration_cards",
			wantTable: "inspiration_cards",
		},
		{
			name:      "with cte and comment",
			rawSQL:    `/* trace */ WITH recent AS (SELECT id FROM platform_audit_events) SELECT * FROM recent`,
			wantOp:    "sql.with.platform_audit_events",
			wantTable: "platform_audit_events",
		},
		{
			name:      "empty or unknown statement",
			rawSQL:    `PRAGMA secret='abc'`,
			wantOp:    "sql.query",
			wantTable: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			op, table := extractSafeSQLOperation(tc.rawSQL)
			if op != tc.wantOp || table != tc.wantTable {
				t.Fatalf("got (%q, %q), want (%q, %q)", op, table, tc.wantOp, tc.wantTable)
			}
			if strings.Contains(op, "secret") || strings.Contains(op, "private") || strings.Contains(op, "@") {
				t.Fatalf("sanitized operation leaked literal: %q", op)
			}
		})
	}
}

func TestSafeSQLLoggerTraceMetrics(t *testing.T) {
	reg := metrics.NewRegistry()
	telemetry.mu.Lock()
	prevReg := telemetry.registry
	telemetry.slowOpsSeen = make(map[string]struct{})
	telemetry.errorOpsSeen = make(map[string]struct{})
	telemetry.mu.Unlock()
	t.Cleanup(func() {
		telemetry.mu.Lock()
		telemetry.registry = prevReg
		telemetry.slowOpsSeen = make(map[string]struct{})
		telemetry.errorOpsSeen = make(map[string]struct{})
		telemetry.mu.Unlock()
	})

	BindMetrics(reg, nil)
	l := safeSQLLogger{level: gormlogger.Warn, slow: 10 * time.Millisecond}
	ctx := context.Background()

	// Fast query: total=1, no slow, no error.
	l.Trace(ctx, time.Now(), func() (string, int64) {
		return "SELECT * FROM content_novels WHERE id = '1'", 1
	}, nil)

	// Slow query: total=2, slow=1.
	l.Trace(ctx, time.Now().Add(-50*time.Millisecond), func() (string, int64) {
		return "SELECT * FROM content_novels WHERE title = 'secret'", 5
	}, nil)

	// RecordNotFound must NOT be counted as DB error.
	l.Trace(ctx, time.Now(), func() (string, int64) {
		return "SELECT * FROM content_chapters WHERE id = 'missing'", 0
	}, gorm.ErrRecordNotFound)

	// Real DB error: total=4, errors=1.
	l.Trace(ctx, time.Now(), func() (string, int64) {
		return "UPDATE content_chapters SET body = 'secret'", 0
	}, errors.New("connection reset"))

	// Self-recursion guard: platform_project_logs slow query still increments metrics without recursing.
	l.Trace(ctx, time.Now().Add(-50*time.Millisecond), func() (string, int64) {
		return "INSERT INTO platform_project_logs (id) VALUES ('1')", 1
	}, nil)

	out := string(reg.Gather())
	for _, want := range []string{
		"inklore_db_queries_total 5",
		`inklore_db_slow_queries_total{operation="sql.select.content_novels"} 1`,
		`inklore_db_slow_queries_total{operation="sql.insert.platform_project_logs"} 1`,
		`inklore_db_query_errors_total{operation="sql.update.content_chapters"} 1`,
		"inklore_db_slow_threshold_ms 10",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("expected metric line %q in output:\n%s", want, out)
		}
	}
	if strings.Contains(out, "content_chapters\"} 1\n") && strings.Contains(out, "sql.select.content_chapters") {
		t.Fatalf("ErrRecordNotFound should not emit error counter:\n%s", out)
	}
}
