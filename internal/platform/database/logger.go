package database

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/metrics"

	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

const maxSQLMetricOps = 256

var sqlIdentPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

type sqlTelemetry struct {
	mu           sync.RWMutex
	registry     *metrics.Registry
	slowOpsSeen  map[string]struct{}
	errorOpsSeen map[string]struct{}
	slowThreshMs atomic.Int64
}

var telemetry = &sqlTelemetry{
	slowOpsSeen:  make(map[string]struct{}),
	errorOpsSeen: make(map[string]struct{}),
}

// BindMetrics attaches PostgreSQL query counters and connection pool gauges to registry.
func BindMetrics(registry *metrics.Registry, db *gorm.DB) {
	if registry == nil {
		return
	}
	telemetry.mu.Lock()
	telemetry.registry = registry
	telemetry.mu.Unlock()

	registry.AddCounter("inklore_db_queries_total", nil, 0)
	registry.RegisterCollector(func(reg *metrics.Registry) {
		reg.SetGauge("inklore_db_slow_threshold_ms", nil, float64(telemetry.slowThreshMs.Load()))
		if db == nil {
			return
		}
		stats, err := Stats(db)
		if err != nil {
			return
		}
		reg.SetGauge("inklore_db_pool_open_connections", nil, float64(stats.OpenConnections))
		reg.SetGauge("inklore_db_pool_in_use", nil, float64(stats.InUse))
		reg.SetGauge("inklore_db_pool_idle", nil, float64(stats.Idle))
		reg.SetGauge("inklore_db_pool_wait_count", nil, float64(stats.WaitCount))
		reg.SetGauge("inklore_db_pool_wait_duration_ms", nil, float64(stats.WaitDuration.Milliseconds()))
	})
}

func (t *sqlTelemetry) recordQuery() {
	t.mu.RLock()
	reg := t.registry
	t.mu.RUnlock()
	if reg != nil {
		reg.AddCounter("inklore_db_queries_total", nil, 1)
	}
}

func (t *sqlTelemetry) recordSlow(op string) {
	t.mu.Lock()
	reg := t.registry
	labelOp := op
	if _, ok := t.slowOpsSeen[op]; !ok {
		if len(t.slowOpsSeen) >= maxSQLMetricOps {
			labelOp = "sql.other"
		} else {
			t.slowOpsSeen[op] = struct{}{}
		}
	}
	t.mu.Unlock()
	if reg != nil {
		reg.AddCounter("inklore_db_slow_queries_total", map[string]string{"operation": labelOp}, 1)
	}
}

func (t *sqlTelemetry) recordError(op string) {
	t.mu.Lock()
	reg := t.registry
	labelOp := op
	if _, ok := t.errorOpsSeen[op]; !ok {
		if len(t.errorOpsSeen) >= maxSQLMetricOps {
			labelOp = "sql.other"
		} else {
			t.errorOpsSeen[op] = struct{}{}
		}
	}
	t.mu.Unlock()
	if reg != nil {
		reg.AddCounter("inklore_db_query_errors_total", map[string]string{"operation": labelOp}, 1)
	}
}

type safeSQLLogger struct {
	level gormlogger.LogLevel
	slow  time.Duration
}

func (l safeSQLLogger) LogMode(level gormlogger.LogLevel) gormlogger.Interface {
	l.level = level
	return l
}

func (l safeSQLLogger) Info(context.Context, string, ...interface{}) {}

func (l safeSQLLogger) Warn(context.Context, string, ...interface{}) {}

func (l safeSQLLogger) Error(ctx context.Context, _ string, _ ...interface{}) {
	if l.level >= gormlogger.Error {
		tc := logger.ExtractTraceContext(ctx)
		logger.FromContext(ctx).ErrorContext(ctx, "database_query_failed",
			"domain", "platform",
			"operation", "sql.error",
			"error_code", "platform.dependency_unavailable",
			"trace_id", tc.TraceID,
			"request_id", tc.RequestID,
		)
	}
}

func (l safeSQLLogger) Trace(ctx context.Context, begin time.Time, fc func() (string, int64), err error) {
	elapsed := time.Since(begin)
	elapsedMs := elapsed.Milliseconds()
	if l.slow > 0 {
		telemetry.slowThreshMs.Store(l.slow.Milliseconds())
	}

	var rawSQL string
	var rows int64
	if fc != nil {
		rawSQL, rows = fc()
	}
	op, table := extractSafeSQLOperation(rawSQL)
	rawSQL = "" // Discard raw SQL immediately; never log literals or user text.

	telemetry.recordQuery()

	// Prevent self-recursion when persisting projected logs to platform_project_logs.
	if table == "platform_project_logs" {
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			telemetry.recordError(op)
		} else if l.slow > 0 && elapsed > l.slow {
			telemetry.recordSlow(op)
		}
		return
	}

	tc := logger.ExtractTraceContext(ctx)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) && l.level >= gormlogger.Error {
		telemetry.recordError(op)
		logger.FromContext(ctx).ErrorContext(ctx, "database_query_failed",
			"domain", "platform",
			"operation", op,
			"error_code", "platform.dependency_unavailable",
			"duration_ms", elapsedMs,
			"rows", rows,
			"trace_id", tc.TraceID,
			"request_id", tc.RequestID,
		)
		return
	}

	if l.slow > 0 && elapsed > l.slow && l.level >= gormlogger.Warn {
		telemetry.recordSlow(op)
		logger.FromContext(ctx).WarnContext(ctx, "database_slow_query",
			"domain", "platform",
			"operation", op,
			"error_code", "none",
			"duration_ms", elapsedMs,
			"rows", rows,
			"threshold_ms", l.slow.Milliseconds(),
			"trace_id", tc.TraceID,
			"request_id", tc.RequestID,
		)
	}
}

// extractSafeSQLOperation derives a sanitized machine token "sql.<verb>[.<table>]"
// without ever preserving literals, bind parameters, WHERE predicates, or prose.
func extractSafeSQLOperation(rawSQL string) (string, string) {
	tokens := tokenizeSQLPrefix(rawSQL, 24)
	if len(tokens) == 0 {
		return "sql.query", ""
	}
	verb := strings.ToLower(tokens[0])
	switch verb {
	case "select", "insert", "update", "delete", "with", "begin", "commit", "rollback":
	default:
		return "sql.query", ""
	}

	var table string
	switch verb {
	case "select", "delete":
		table = findTableAfterKeyword(tokens[1:], "from")
	case "insert":
		table = findTableAfterKeyword(tokens[1:], "into")
	case "update":
		table = cleanTableIdent(tokens[1:])
	case "with":
		for i := 1; i < len(tokens)-1; i++ {
			kw := strings.ToLower(tokens[i])
			if kw == "from" || kw == "into" {
				if t := cleanTableIdent(tokens[i+1:]); t != "" {
					table = t
					break
				}
			}
		}
	}

	if table != "" {
		return "sql." + verb + "." + table, table
	}
	return "sql." + verb, ""
}

func tokenizeSQLPrefix(rawSQL string, maxTokens int) []string {
	s := strings.TrimSpace(rawSQL)
	for strings.HasPrefix(s, "/*") {
		end := strings.Index(s, "*/")
		if end < 0 {
			break
		}
		s = strings.TrimSpace(s[end+2:])
	}
	var out []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			out = append(out, cur.String())
			cur.Reset()
		}
	}
	for i := 0; i < len(s) && len(out) < maxTokens; i++ {
		ch := s[i]
		if ch == '\'' {
			// Stop before scanning string literals to avoid touching user values.
			flush()
			break
		}
		switch ch {
		case ' ', '\t', '\r', '\n', '(', ')', ',', ';':
			flush()
		default:
			cur.WriteByte(ch)
		}
	}
	if len(out) < maxTokens {
		flush()
	}
	return out
}

func findTableAfterKeyword(tokens []string, keyword string) string {
	for i := 0; i < len(tokens)-1; i++ {
		if strings.EqualFold(tokens[i], keyword) {
			return cleanTableIdent(tokens[i+1:])
		}
	}
	return ""
}

func cleanTableIdent(tokens []string) string {
	if len(tokens) == 0 {
		return ""
	}
	ident := strings.ToLower(strings.TrimSpace(tokens[0]))
	if ident == "only" && len(tokens) > 1 {
		ident = strings.ToLower(strings.TrimSpace(tokens[1]))
	}
	if dot := strings.LastIndexByte(ident, '.'); dot >= 0 {
		ident = ident[dot+1:]
	}
	ident = strings.Trim(ident, "\"`[]")
	if sqlIdentPattern.MatchString(ident) {
		return ident
	}
	return ""
}
