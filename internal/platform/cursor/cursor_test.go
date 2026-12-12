package cursor

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	platformerr "InkLore/internal/platform/errors"
)

func TestCursorCodecRoundtripAndGuards(t *testing.T) {
	t.Parallel()

	if _, err := New(make([]byte, 31)); err == nil {
		t.Fatalf("expected error for <32 byte secret")
	}

	secret := []byte("0123456789abcdef0123456789abcdef")
	codec, err := New(secret)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	fixedNow := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	codec.now = func() time.Time { return fixedNow }

	binding1 := Binding{
		TenantID:           "t-1",
		ActorID:            "u-1",
		Audience:           "creator",
		Operation:          "list_novels",
		PermissionRevision: 3,
		Filters:            json.RawMessage(`{"b":1,"a":"x"}`),
		Sort:               "updated_at:desc",
	}
	type pageKey struct {
		ID  string `json:"id"`
		Seq int    `json:"seq"`
	}

	tok, err := codec.Encode(binding1, pageKey{ID: "n-42", Seq: 9})
	if err != nil {
		t.Fatalf("Encode: %v", err)
	}

	// Semantically identical Filters with different key order must decode cleanly.
	bindingSame := binding1
	bindingSame.Filters = json.RawMessage(`{"a":"x","b":1}`)
	var out pageKey
	if err := codec.Decode(tok, bindingSame, &out); err != nil {
		t.Fatalf("Decode with reordered canonical filters failed: %v", err)
	}
	if out.ID != "n-42" || out.Seq != 9 {
		t.Fatalf("unexpected decoded key: %#v", out)
	}

	assertInvalid := func(name string, fn func() error) {
		t.Helper()
		err := fn()
		var appErr *platformerr.AppError
		if !errors.As(err, &appErr) || appErr.HTTPStatus != 400 || appErr.Code != "platform.cursor_invalid" {
			t.Fatalf("%s: expected 400 platform.cursor_invalid, got %v", name, err)
		}
	}

	assertInvalid("empty", func() error { return codec.Decode("", binding1, &out) })
	assertInvalid("oversized", func() error { return codec.Decode(strings.Repeat("a", 2049), binding1, &out) })
	assertInvalid("no_dot", func() error { return codec.Decode("abc", binding1, &out) })
	assertInvalid("tampered_sig", func() error { return codec.Decode(tok+"x", binding1, &out) })

	otherSecretCodec, _ := New([]byte("fedcba9876543210fedcba9876543210"))
	otherSecretCodec.now = codec.now
	assertInvalid("wrong_secret", func() error { return otherSecretCodec.Decode(tok, binding1, &out) })

	for name, mut := range map[string]func(*Binding){
		"tenant":   func(b *Binding) { b.TenantID = "t-2" },
		"actor":    func(b *Binding) { b.ActorID = "u-2" },
		"audience": func(b *Binding) { b.Audience = "admin" },
		"op":       func(b *Binding) { b.Operation = "other" },
		"perm_rev": func(b *Binding) { b.PermissionRevision = 4 },
		"filters":  func(b *Binding) { b.Filters = json.RawMessage(`{"a":"y"}`) },
		"sort":     func(b *Binding) { b.Sort = "created_at:asc" },
	} {
		bCopy := binding1
		mut(&bCopy)
		assertInvalid("mismatch_"+name, func() error { return codec.Decode(tok, bCopy, &out) })
	}

	codec.now = func() time.Time { return fixedNow.Add(86400 * time.Second) }
	assertInvalid("expired", func() error { return codec.Decode(tok, binding1, &out) })

	codec.now = func() time.Time { return fixedNow.Add(-time.Second) }
	assertInvalid("future_issued_clock_skew", func() error { return codec.Decode(tok, binding1, &out) })
}
