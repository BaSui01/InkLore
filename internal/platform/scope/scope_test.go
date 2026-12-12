package scope

import (
	"context"
	"errors"
	"strings"
	"testing"

	apperrors "InkLore/internal/platform/errors"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
)

func TestValidIDAndScopeEarlyGuards(t *testing.T) {
	t.Parallel()

	v4 := uuid.NewString()
	if !ValidID(v4) {
		t.Fatalf("expected valid UUIDv4 %q to pass", v4)
	}
	for _, bad := range []string{
		"",
		strings.ToUpper(v4),
		"00000000-0000-1000-8000-000000000000", // v1, not v4
		"not-a-uuid",
	} {
		if ValidID(bad) {
			t.Fatalf("expected %q to fail ValidID", bad)
		}
	}

	auth := New(&uow.Manager{})
	validP := Principal{
		TenantID:  uuid.NewString(),
		ActorID:   uuid.NewString(),
		SessionID: uuid.NewString(),
		Audience:  "creator",
	}
	validR := Resource{Kind: "novel", ID: uuid.NewString()}

	// Invalid principal fields must fail immediately with 401 auth.unauthenticated.
	for name, mut := range map[string]func(*Principal){
		"bad_tenant":  func(p *Principal) { p.TenantID = "bad" },
		"bad_actor":   func(p *Principal) { p.ActorID = "bad" },
		"bad_session": func(p *Principal) { p.SessionID = "" },
	} {
		p := validP
		mut(&p)
		_, err := auth.Assert(context.Background(), p, validR, Read)
		var appErr *apperrors.AppError
		if !errors.As(err, &appErr) || appErr.HTTPStatus != 401 || appErr.Code != "auth.unauthenticated" {
			t.Fatalf("%s: expected 401 auth.unauthenticated, got %v", name, err)
		}
	}

	// Invalid resource kind/id or action must fail immediately with 400 platform.validation_failed.
	for name, tc := range map[string]struct {
		res Resource
		act Action
	}{
		"bad_res_id":   {Resource{Kind: "novel", ID: "bad"}, Read},
		"bad_res_kind": {Resource{Kind: "Novel-1", ID: validR.ID}, Read},
		"empty_kind":   {Resource{Kind: "", ID: validR.ID}, Read},
		"bad_action":   {validR, Action("delete")},
	} {
		_, err := auth.AssertTrashOwner(context.Background(), validP, tc.res, tc.act)
		var appErr *apperrors.AppError
		if !errors.As(err, &appErr) || appErr.HTTPStatus != 400 || appErr.Code != "platform.validation_failed" {
			t.Fatalf("%s: expected 400 platform.validation_failed, got %v", name, err)
		}
	}
}
