package application

import (
	"context"
	"testing"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"
)

type stubNovelGuideRepo struct {
	d.NovelGuideRepository
	completeInTx bool
	failInTx     bool
}

func (r *stubNovelGuideRepo) CompleteNovelGuideCommand(ctx context.Context, _, _, _, _, _ string, _ []byte) error {
	r.completeInTx = uow.InTransaction(ctx)
	return nil
}

func (r *stubNovelGuideRepo) FailNovelGuideCommand(ctx context.Context, _, _, _, _, _, _ string) error {
	r.failInTx = uow.InTransaction(ctx)
	return nil
}

func TestNovelGuideCommandsRunWithinTransaction(t *testing.T) {
	mgr := newTestUoWManager(t)
	repo := &stubNovelGuideRepo{}
	svc := &NovelGuideService{repo: repo, manager: mgr}
	p := identity.Principal{TenantID: "tenant-1", UserID: "user-1"}

	if err := svc.CompleteCommand(context.Background(), p, "session-1", "key-1", []byte(`{"ok":true}`)); err != nil {
		t.Fatalf("CompleteCommand failed: %v", err)
	}
	if !repo.completeInTx {
		t.Fatal("expected CompleteNovelGuideCommand to execute inside a UoW transaction")
	}

	if err := svc.FailCommand(context.Background(), p, "session-1", "key-2", "agent.novel_guide_failed"); err != nil {
		t.Fatalf("FailCommand failed: %v", err)
	}
	if !repo.failInTx {
		t.Fatal("expected FailNovelGuideCommand to execute inside a UoW transaction")
	}
}
