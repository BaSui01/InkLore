package uow

import (
	"context"
	"errors"
	"testing"

	"gorm.io/gorm"
)

func TestManagerAndContextBoundaries(t *testing.T) {
	t.Parallel()

	if _, err := New(nil); err == nil {
		t.Fatalf("expected error for nil *gorm.DB")
	}
	stubDB := &gorm.DB{Config: &gorm.Config{}}
	stubDB.Statement = &gorm.Statement{DB: stubDB}
	if _, err := New(stubDB); err == nil {
		t.Fatalf("expected error for non-postgres *gorm.DB")
	}

	if InTransaction(nil) {
		t.Fatalf("InTransaction(nil) must be false")
	}
	if InTransaction(context.Background()) {
		t.Fatalf("InTransaction(Background) must be false")
	}

	m := &Manager{db: stubDB}
	other := &Manager{db: stubDB}

	if _, err := m.DB(nil); err == nil {
		t.Fatalf("DB(nil) must fail")
	}
	if _, err := m.Require(context.Background()); !errors.Is(err, ErrTransactionRequired) {
		t.Fatalf("expected ErrTransactionRequired, got %v", err)
	}

	foreignCtx := context.WithValue(context.Background(), contextKey{}, &transaction{owner: other, db: stubDB})
	if _, err := m.DB(foreignCtx); !errors.Is(err, ErrForeignTransaction) {
		t.Fatalf("expected ErrForeignTransaction, got %v", err)
	}

	closedCtx := context.WithValue(context.Background(), contextKey{}, &transaction{owner: m, db: stubDB, closed: true})
	if InTransaction(closedCtx) {
		t.Fatalf("closed tx must report InTransaction=false")
	}
	if _, err := m.DB(closedCtx); !errors.Is(err, ErrClosedTransaction) {
		t.Fatalf("expected ErrClosedTransaction, got %v", err)
	}

	if err := m.Within(nil, func(context.Context) error { return nil }); err == nil {
		t.Fatalf("Within(nil, ...) must fail")
	}
	if err := m.Within(context.Background(), nil); err == nil {
		t.Fatalf("Within(ctx, nil) must fail")
	}

	if err := m.Recoverable(context.Background(), func(context.Context) error { return nil }); !errors.Is(err, ErrTransactionRequired) {
		t.Fatalf("Recoverable outside tx expected ErrTransactionRequired, got %v", err)
	}

	activeCtx := context.WithValue(context.Background(), contextKey{}, &transaction{owner: m, db: stubDB})
	if err := m.Recoverable(activeCtx, nil); err == nil {
		t.Fatalf("Recoverable with nil callback must fail")
	}

	poisonedCtx := context.WithValue(context.Background(), contextKey{}, &transaction{owner: m, db: stubDB, cause: errors.New("boom")})
	if err := m.Recoverable(poisonedCtx, func(context.Context) error { return nil }); !errors.Is(err, ErrRollbackOnly) {
		t.Fatalf("Recoverable on poisoned tx expected ErrRollbackOnly, got %v", err)
	}

	sentinel := errors.New("db commit lost")
	ce := &CommitError{Cause: sentinel}
	if ce.Error() == "" || !errors.Is(ce, sentinel) {
		t.Fatalf("CommitError unwrap/message mismatch: %v", ce)
	}
}
