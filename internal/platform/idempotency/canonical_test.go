package idempotency

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	apperrors "InkLore/internal/platform/errors"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
)

func TestCanonicalJSONEquivalenceAndGuards(t *testing.T) {
	t.Parallel()

	a, err := CanonicalJSON([]byte(`{"b":1.0,"a":{"z":0.00,"x":100},"big":9007199254740993}`))
	if err != nil {
		t.Fatalf("CanonicalJSON a: %v", err)
	}
	b, err := CanonicalJSON([]byte(`{"big":9007199254740993,"a":{"x":1e2,"z":-0.0},"b":1e0}`))
	if err != nil {
		t.Fatalf("CanonicalJSON b: %v", err)
	}
	if string(a) != string(b) {
		t.Fatalf("expected identical canonical JSON:\n%s\nvs\n%s", string(a), string(b))
	}
	if !strings.Contains(string(a), `"big":9007199254740993`) {
		t.Fatalf("large integer precision lost: %s", string(a))
	}

	for name, raw := range map[string][]byte{
		"duplicate_key": []byte(`{"a":1,"a":2}`),
		"trailing":      []byte(`{"a":1}{"b":2}`),
		"invalid_utf8":  {'"', 0xff, '"'},
	} {
		if _, err := CanonicalJSON(raw); err == nil {
			t.Fatalf("expected CanonicalJSON error for %s", name)
		}
	}
}

func TestCanonicalPathValidation(t *testing.T) {
	t.Parallel()

	if p, err := CanonicalPath("/v1/content/novels/123"); err != nil || p != "/v1/content/novels/123" {
		t.Fatalf("unexpected CanonicalPath result: %q, %v", p, err)
	}

	invalid := []string{
		"",
		"/" + strings.Repeat("a", 512),
		"v1/novels",
		"/v1/novels?a=1",
		"/v1/novels#frag",
		`/v1\novels`,
		"/v1/novels\x00",
		"/v1/novels/{id}",
		"/v1/novels/%2e%2e",
		"/v1/novels/../x",
		"/v1//novels",
	}
	for _, p := range invalid {
		if _, err := CanonicalPath(p); err == nil {
			t.Fatalf("expected error for non-canonical path %q", p)
		}
	}
}

func TestDigestDomainSeparation(t *testing.T) {
	t.Parallel()

	key := []byte("0123456789abcdef0123456789abcdef")
	d1 := digest(key, []byte("ab"), []byte("c"))
	d2 := digest(key, []byte("a"), []byte("bc"))
	if d1 == d2 || len(d1) != 64 {
		t.Fatalf("digest must enforce length-prefixed framing: %q vs %q", d1, d2)
	}
}

func TestExecutorEarlyGuards(t *testing.T) {
	t.Parallel()

	if _, err := New(nil, make([]byte, 32)); err == nil {
		t.Fatalf("expected error for nil uow manager")
	}
	if _, err := New(&uow.Manager{}, make([]byte, 31)); err == nil {
		t.Fatalf("expected error for short HMAC secret")
	}

	exec, err := New(&uow.Manager{}, []byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatalf("New executor: %v", err)
	}

	validReq := func() Request {
		return Request{
			TenantID:  uuid.NewString(),
			ActorID:   uuid.NewString(),
			Method:    "POST",
			Path:      "/v1/content/novels",
			Key:       uuid.NewString(),
			Body:      json.RawMessage(`{"title":"hello"}`),
			RequestID: uuid.NewString(),
			TraceID:   strings.Repeat("a", 32),
		}
	}
	noopAuth := func(context.Context) error { return nil }
	noopCmd := func(context.Context) (CommandOutcome, error) { return CommandOutcome{}, nil }

	var nilExec *Executor
	if _, err := nilExec.Execute(context.Background(), validReq(), noopAuth, noopCmd); err == nil {
		t.Fatalf("expected error for nil executor")
	}

	checkValidation := func(name string, req Request) {
		t.Helper()
		_, err := exec.Execute(context.Background(), req, noopAuth, noopCmd)
		var appErr *apperrors.AppError
		if !errors.As(err, &appErr) || appErr.HTTPStatus != 400 || appErr.Code != "platform.validation_failed" {
			t.Fatalf("%s: expected 400 platform.validation_failed, got %v", name, err)
		}
	}

	badMethod := validReq()
	badMethod.Method = "GET"
	checkValidation("GET_method", badMethod)

	badTrace := validReq()
	badTrace.TraceID = "short"
	checkValidation("bad_trace", badTrace)

	for _, exemptPath := range []string{"/v1/auth/login", "/v1/auth/refresh", "/v1/auth/logout", "/v1/auth/ws-ticket"} {
		r := validReq()
		r.Path = exemptPath
		checkValidation("exempt_"+exemptPath, r)
	}
}
