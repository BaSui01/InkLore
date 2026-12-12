package outbox

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
)

func TestOutboxValidationConsumersAndGuards(t *testing.T) {
	t.Parallel()

	if _, err := New(nil, Options{}); err == nil {
		t.Fatalf("New(nil) must fail")
	}
	svc, err := New(&uow.Manager{}, Options{})
	if err != nil {
		t.Fatalf("New valid failed: %v", err)
	}

	for _, topic := range []string{"run.terminal", "job.terminal", "resource.changed", "budget.warning", "system.degraded"} {
		if !ValidTopic(topic) {
			t.Fatalf("ValidTopic(%q) = false", topic)
		}
	}
	if ValidTopic("") || ValidTopic("custom.topic") {
		t.Fatalf("invalid topic should fail ValidTopic")
	}

	validPayload := Payload{
		OwnerID:      uuid.NewString(),
		NovelID:      uuid.NewString(),
		ResourceKind: "chapter_version",
		Action:       "commit",
		Topic:        "resource.changed",
		RequestID:    uuid.NewString(),
		TraceID:      strings.Repeat("a", 32),
	}
	if !safePayload(validPayload) {
		t.Fatalf("expected valid payload to pass safePayload")
	}

	unsafePayloads := map[string]func(*Payload){
		"bad_owner":       func(p *Payload) { p.OwnerID = "bad" },
		"bad_novel":       func(p *Payload) { p.NovelID = "bad" },
		"bad_kind_chars":  func(p *Payload) { p.ResourceKind = "Chapter-1" },
		"long_kind":       func(p *Payload) { p.ResourceKind = strings.Repeat("a", 101) },
		"bad_action":      func(p *Payload) { p.Action = "Create!" },
		"long_action":     func(p *Payload) { p.Action = strings.Repeat("a", 41) },
		"bad_topic":       func(p *Payload) { p.Topic = "other.topic" },
		"bad_trace_len":   func(p *Payload) { p.TraceID = "abc" },
		"bad_trace_upper": func(p *Payload) { p.TraceID = strings.Repeat("A", 32) },
	}
	for name, mut := range unsafePayloads {
		p := validPayload
		mut(&p)
		if safePayload(p) {
			t.Fatalf("expected %s to fail safePayload", name)
		}
	}

	ev, err := decode(row{
		ID:                "ev-1",
		TenantID:          "t-1",
		Producer:          "content",
		EventType:         "chapter.updated",
		AggregateID:       "agg-1",
		AggregateRevision: 2,
		Payload:           `{"topic":"resource.changed","action":"update"}`,
		CreatedAt:         time.Now().UTC(),
	})
	if err != nil || ev.Payload.Topic != "resource.changed" {
		t.Fatalf("decode valid row failed: %v, %#v", err, ev)
	}
	if _, err := decode(row{Payload: `{"unknown_field":1}`}); err == nil {
		t.Fatalf("decode should reject unknown payload fields")
	}
	if _, err := decode(row{Payload: `{"topic":"bad.topic"}`}); err == nil {
		t.Fatalf("decode should reject unsafe topic")
	}

	noopApply := func(context.Context, Event) error { return nil }
	if err := svc.Register(Consumer{Name: "BadName", EventTypes: []string{"chapter.updated"}, Apply: noopApply}); err == nil {
		t.Fatalf("expected invalid consumer name error")
	}
	if err := svc.Register(Consumer{Name: "c_b", EventTypes: []string{"chapter.updated"}, Apply: noopApply}); err != nil {
		t.Fatalf("register c_b failed: %v", err)
	}
	if err := svc.Register(Consumer{Name: "c_a", EventTypes: []string{"chapter.updated"}, Apply: noopApply}); err != nil {
		t.Fatalf("register c_a failed: %v", err)
	}
	if err := svc.Register(Consumer{Name: "c_a", EventTypes: []string{"chapter.updated"}, Apply: noopApply}); err == nil {
		t.Fatalf("duplicate consumer registration must fail")
	}

	matched := svc.matching("chapter.updated")
	if len(matched) != 2 || matched[0].Name != "c_a" || matched[1].Name != "c_b" {
		t.Fatalf("expected sorted consumers [c_a, c_b], got %#v", matched)
	}

	if _, err := svc.Publish(context.Background(), PublishInput{}); !errors.Is(err, uow.ErrTransactionRequired) {
		t.Fatalf("Publish outside tx expected ErrTransactionRequired, got %v", err)
	}
	if err := svc.Consume(context.Background(), "missing", uuid.NewString()); err == nil {
		t.Fatalf("Consume unregistered consumer must fail")
	}
	if err := svc.Consume(context.Background(), "c_a", "not-a-uuid"); err == nil {
		t.Fatalf("Consume invalid event UUID must fail")
	}
}
