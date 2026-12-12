package jobs

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"
)

type stubIdentityPort struct{}

func (stubIdentityPort) Authorize(_ context.Context, p identity.Principal, _ ...string) (identity.Principal, error) {
	return p, nil
}

type stubJobHandler struct{}

func (stubJobHandler) Execute(context.Context, Lease) error { return nil }
func (stubJobHandler) Recover(context.Context, Lease) error { return nil }

func TestJobsServiceAndWorkerValidation(t *testing.T) {
	t.Parallel()

	mgr := &uow.Manager{}
	if _, err := New(nil, Options{Identity: stubIdentityPort{}}); err == nil {
		t.Fatalf("expected error for nil uow manager")
	}
	if _, err := New(mgr, Options{Identity: nil}); err == nil {
		t.Fatalf("expected error for nil IdentityPort")
	}
	svc, err := New(mgr, Options{Identity: stubIdentityPort{}})
	if err != nil {
		t.Fatalf("New jobs service failed: %v", err)
	}

	for _, dom := range []string{"platform", "content", "outline", "worldview", "inspiration", "compliance", "agent", "llm"} {
		if !validDomain(dom) {
			t.Fatalf("validDomain(%q) = false", dom)
		}
	}
	for _, bad := range []string{"", "unknown", "CONTENT"} {
		if validDomain(bad) {
			t.Fatalf("validDomain(%q) = true", bad)
		}
	}
	for _, st := range []string{"succeeded", "failed", "cancelled"} {
		if !terminal(st) {
			t.Fatalf("terminal(%q) = false", st)
		}
	}
	if terminal("queued") || terminal("running") {
		t.Fatalf("queued/running must not be terminal")
	}

	traceCases := []struct {
		val  string
		want bool
	}{
		{"", true},
		{"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", true},
		{"00-00000000000000000000000000000000-00f067aa0ba902b7-01", false},
		{"00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01", false},
		{"01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", false},
		{"00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01", false},
		{"short", false},
	}
	for _, tc := range traceCases {
		if got := validTraceParent(tc.val); got != tc.want {
			t.Fatalf("validTraceParent(%q) = %v, want %v", tc.val, got, tc.want)
		}
	}

	validOpts := WorkerOptions{
		Domain:      "content",
		Concurrency: 2,
		Handlers:    map[string]Handler{"export_txt": stubJobHandler{}},
	}
	if _, err := NewWorker(nil, validOpts); err == nil {
		t.Fatalf("NewWorker nil service must fail")
	}
	for name, mut := range map[string]func(*WorkerOptions){
		"bad_domain":       func(o *WorkerOptions) { o.Domain = "bad" },
		"zero_concurrency": func(o *WorkerOptions) { o.Concurrency = 0 },
		"high_concurrency": func(o *WorkerOptions) { o.Concurrency = 65 },
		"empty_handlers":   func(o *WorkerOptions) { o.Handlers = nil },
		"nil_handler":      func(o *WorkerOptions) { o.Handlers = map[string]Handler{"export_txt": nil} },
		"bad_kind_name":    func(o *WorkerOptions) { o.Handlers = map[string]Handler{"BadKind": stubJobHandler{}} },
		"too_fast_poll":    func(o *WorkerOptions) { o.PollInterval = 10 * time.Millisecond },
		"too_slow_poll":    func(o *WorkerOptions) { o.PollInterval = 2 * time.Minute },
	} {
		o := validOpts
		o.Handlers = map[string]Handler{"export_txt": stubJobHandler{}}
		mut(&o)
		if _, err := NewWorker(svc, o); err == nil {
			t.Fatalf("NewWorker(%s) expected error", name)
		}
	}

	w, err := NewWorker(svc, validOpts)
	if err != nil {
		t.Fatalf("NewWorker valid failed: %v", err)
	}
	if w.opts.PollInterval != 250*time.Millisecond {
		t.Fatalf("expected default PollInterval 250ms, got %v", w.opts.PollInterval)
	}

	// Draining service lets Worker.Run exit cleanly without DB access.
	svc.SetDraining(true)
	if err := w.Run(context.Background()); err != nil {
		t.Fatalf("expected draining Worker.Run to return nil, got %v", err)
	}

	lease := Lease{epoch: 7, recovered: true, job: Job{ID: "job-1", JobKind: "export_txt"}}
	if lease.Epoch() != 7 || !lease.Recovered() || lease.Job().ID != "job-1" {
		t.Fatalf("unexpected lease accessors: %+v", lease)
	}

	// Enqueue requires active transaction first.
	if _, err := svc.Enqueue(context.Background(), EnqueueInput{Domain: "content", Kind: "export_txt"}); !errors.Is(err, uow.ErrTransactionRequired) {
		t.Fatalf("Enqueue outside tx expected ErrTransactionRequired, got %v", err)
	}

	var _ *pe.AppError
	_ = strings.TrimSpace("")
}
