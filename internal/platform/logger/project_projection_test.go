package logger

import (
	"context"
	"log/slog"
	"testing"
	"time"
)

func TestProjectRecord_ExpandedAllowlistedEvents(t *testing.T) {
	tenantID := "11111111-1111-4111-8111-111111111111"
	ctx := WithVerifiedTenant(context.Background(), tenantID)

	rec := slog.NewRecord(time.Now().UTC(), slog.LevelError, "llm_breaker_tripped", 0)
	rec.AddAttrs(
		slog.String("domain", "llm"),
		slog.String("operation", "llm.chat_completion"),
		slog.String("error_code", "llm.upstream_failed"),
		slog.String("request_id", "22222222-2222-4222-8222-222222222222"),
		slog.String("trace_id", "0123456789abcdef0123456789abcdef"),
		slog.Int64("status", 502),
		slog.Int64("duration_ms", 1234),
		slog.String("secret", "must-not-appear"),
	)
	row := projectRecord(ctx, rec, nil)
	if row.TenantID == nil || *row.TenantID != tenantID {
		t.Fatalf("expected verified tenant_id, got %+v", row)
	}
	if row.Event != "llm_breaker_tripped" || row.Domain != "llm" || row.Operation != "llm.chat_completion" || row.ErrorCode != "llm.upstream_failed" {
		t.Fatalf("unexpected projected row: %+v", row)
	}
	if row.Level != "ERROR" || row.Status == nil || *row.Status != 502 {
		t.Fatalf("unexpected status/level: %+v", row)
	}

	// Free-form log messages must still be ignored by DB projection.
	unlisted := slog.NewRecord(time.Now().UTC(), slog.LevelInfo, "user_prompt_dump", 0)
	if row2 := projectRecord(ctx, unlisted, nil); row2.Event != "" {
		t.Fatalf("expected unlisted message to be dropped, got %+v", row2)
	}
}
