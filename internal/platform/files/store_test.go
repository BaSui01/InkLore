package files

import (
	"context"
	"errors"
	"testing"

	pe "InkLore/internal/platform/errors"
)

func TestOpenOwnedPurposeRejectsInvalidInputs(t *testing.T) {
	svc := &Service{}
	validID := "11111111-1111-4111-8111-111111111111"

	cases := []struct {
		name    string
		tenant  string
		owner   string
		purpose string
		fileID  string
	}{
		{name: "invalid tenant", tenant: "bad", owner: validID, purpose: "inspiration_source", fileID: validID},
		{name: "invalid owner", tenant: validID, owner: "bad", purpose: "inspiration_source", fileID: validID},
		{name: "invalid file", tenant: validID, owner: validID, purpose: "inspiration_source", fileID: "bad"},
		{name: "empty purpose", tenant: validID, owner: validID, purpose: "  ", fileID: validID},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := svc.OpenOwnedPurpose(context.Background(), tc.tenant, tc.owner, tc.purpose, tc.fileID)
			var appErr *pe.AppError
			if !errors.As(err, &appErr) || appErr.HTTPStatus != 400 {
				t.Fatalf("expected 400 validation error, got %v", err)
			}
		})
	}
}
