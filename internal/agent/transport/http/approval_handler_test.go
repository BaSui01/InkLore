package http

import (
	"encoding/json"
	"errors"
	"testing"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
)

func TestApprovalCommandOutcome(t *testing.T) {
	t.Parallel()

	t.Run("source changed commits cleanup and returns public 409", func(t *testing.T) {
		t.Parallel()
		outcome, err := approvalCommandOutcome(nil, d.ErrApprovalSourceChanged(map[string]any{"approval_id": "app-1"}))
		if err != nil {
			t.Fatalf("expected nil tx error, got %v", err)
		}
		if !outcome.Commit {
			t.Fatalf("expected Commit=true")
		}
		var appErr *pe.AppError
		if !errors.As(outcome.PublicError, &appErr) || appErr == nil {
			t.Fatalf("expected *pe.AppError PublicError, got %T (%v)", outcome.PublicError, outcome.PublicError)
		}
		if appErr.HTTPStatus != 409 || appErr.Code != "agent.approval_source_changed" {
			t.Fatalf("unexpected error %#v", appErr)
		}
	})

	t.Run("expired commits cleanup and returns public 409", func(t *testing.T) {
		t.Parallel()
		outcome, err := approvalCommandOutcome(nil, d.ErrApprovalExpired(map[string]any{"approval_id": "app-2"}))
		if err != nil {
			t.Fatalf("expected nil tx error, got %v", err)
		}
		if !outcome.Commit {
			t.Fatalf("expected Commit=true")
		}
		var appErr *pe.AppError
		if !errors.As(outcome.PublicError, &appErr) || appErr == nil {
			t.Fatalf("expected *pe.AppError PublicError, got %T (%v)", outcome.PublicError, outcome.PublicError)
		}
		if appErr.HTTPStatus != 409 || appErr.Code != "agent.approval_expired" {
			t.Fatalf("unexpected error %#v", appErr)
		}
	})

	t.Run("binding mismatch rolls back tx", func(t *testing.T) {
		t.Parallel()
		outcome, err := approvalCommandOutcome(nil, d.ErrApprovalBindingMismatch(map[string]any{"approval_id": "app-3"}))
		if err == nil {
			t.Fatalf("expected non-nil tx error")
		}
		if outcome.Commit || outcome.PublicError != nil {
			t.Fatalf("expected Commit=false and nil PublicError, got %#v", outcome)
		}
	})

	t.Run("success commits 200 JSON body", func(t *testing.T) {
		t.Parallel()
		outcome, err := approvalCommandOutcome(&d.ApprovalView{
			ID:         "app-4",
			ToolKey:    "novel_project",
			ToolTitle:  "小说与分卷管理",
			SideEffect: string(d.SideEffectTransactional),
		}, nil)
		if err != nil {
			t.Fatalf("expected nil err, got %v", err)
		}
		if !outcome.Commit || outcome.Result.Status != 200 {
			t.Fatalf("unexpected outcome %#v", outcome)
		}
		var decoded d.ApprovalView
		if err := json.Unmarshal(outcome.Result.Body, &decoded); err != nil {
			t.Fatalf("failed to unmarshal body: %v", err)
		}
		if decoded.ID != "app-4" {
			t.Fatalf("expected ID app-4, got %q", decoded.ID)
		}
		if decoded.ToolKey != "novel_project" || decoded.ToolTitle != "小说与分卷管理" || decoded.SideEffect != string(d.SideEffectTransactional) {
			t.Fatalf("expected tool metadata in decoded view, got %#v", decoded)
		}
	})
}
