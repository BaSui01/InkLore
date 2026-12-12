package timeutil

import (
	"testing"
	"time"
)

func TestTimeutilConversionsAndFormatting(t *testing.T) {
	t.Parallel()

	utcInstant := time.Date(2026, 5, 1, 20, 30, 0, 0, time.UTC)
	_, offset := utcInstant.In(BeijingLocation()).Zone()
	if offset != 8*3600 {
		t.Fatalf("expected Beijing offset 28800s, got %d", offset)
	}

	bj := InBeijing(utcInstant)
	if bj.Unix() != utcInstant.Unix() || bj.Hour() != 4 || bj.Day() != 2 {
		t.Fatalf("unexpected InBeijing conversion: %v", bj)
	}
	if !InBeijing(time.Time{}).IsZero() {
		t.Fatalf("zero time must remain zero")
	}

	if got := FormatAPI(utcInstant); got != "2026-05-01T20:30:00Z" {
		t.Fatalf("FormatAPI = %q", got)
	}
	if got := FormatDB(utcInstant); got != "2026-05-01T20:30:00Z" {
		t.Fatalf("FormatDB = %q", got)
	}
	if got := FormatAPI(time.Time{}); got != "" {
		t.Fatalf("zero FormatAPI must be empty, got %q", got)
	}
	if got := FormatSQLite(utcInstant.In(BeijingLocation())); got != "2026-05-01 20:30:00" {
		t.Fatalf("FormatSQLite must format UTC, got %q", got)
	}

	if FromDBPtr(nil) != nil {
		t.Fatalf("FromDBPtr(nil) must return nil")
	}
	ptr := FromDBPtr(&utcInstant)
	if ptr == nil || !ptr.Equal(utcInstant) {
		t.Fatalf("FromDBPtr mismatch: %v", ptr)
	}

	parsedRFC, err := ParseDBText("2026-05-01T20:30:00+02:00")
	if err != nil || parsedRFC.UTC().Hour() != 18 {
		t.Fatalf("ParseDBText RFC3339 offset failed: %v, %v", parsedRFC, err)
	}

	parsedWall, err := ParseDBText("2026-05-01 08:30:00")
	if err != nil || parsedWall.UTC().Day() != 1 || parsedWall.UTC().Hour() != 0 || parsedWall.UTC().Minute() != 30 {
		t.Fatalf("ParseDBText Beijing wall-clock failed: %v, %v", parsedWall.UTC(), err)
	}

	if _, err := ParseDBText("not-a-timestamp"); err == nil {
		t.Fatalf("expected error on invalid timestamp text")
	}
}
