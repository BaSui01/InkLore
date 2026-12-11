package infrastructure

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"InkLore/internal/platform/uow"
	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var (
	inspErrSQLOnce sync.Once
	inspErrSQLName = "insp_err_stub_pg"
)

type inspErrDriver struct{}

func (inspErrDriver) Open(string) (driver.Conn, error) { return inspErrConn{}, nil }

type inspErrConn struct{}

func (inspErrConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("db query failed") }
func (inspErrConn) Close() error                        { return nil }
func (inspErrConn) Begin() (driver.Tx, error)           { return inspErrTx{}, nil }
func (inspErrConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return inspErrTx{}, nil
}
func (inspErrConn) ExecContext(context.Context, string, []driver.NamedValue) (driver.Result, error) {
	return nil, errors.New("db exec failed")
}
func (inspErrConn) QueryContext(context.Context, string, []driver.NamedValue) (driver.Rows, error) {
	return nil, errors.New("db query failed")
}

type inspErrTx struct{}

func (inspErrTx) Commit() error   { return nil }
func (inspErrTx) Rollback() error { return nil }

func newErrUoWManager(t *testing.T) *uow.Manager {
	t.Helper()
	inspErrSQLOnce.Do(func() {
		sql.Register(inspErrSQLName, inspErrDriver{})
	})
	sqlDB, err := sql.Open(inspErrSQLName, "")
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	gormDB, err := gorm.Open(postgres.New(postgres.Config{
		Conn:                 sqlDB,
		PreferSimpleProtocol: true,
	}), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		t.Fatalf("gorm.Open: %v", err)
	}
	mgr, err := uow.New(gormDB)
	if err != nil {
		t.Fatalf("uow.New: %v", err)
	}
	return mgr
}

func TestRepositoryPropagatesDBErrorsInsteadOfSwallowing(t *testing.T) {
	mgr := newErrUoWManager(t)
	repo := NewRepository(mgr)
	ctx := context.Background()
	tenantID := uuid.NewString()
	userID := uuid.NewString()
	id := uuid.NewString()

	if _, err := repo.CheckAssetDuplicate(ctx, tenantID, userID, "abc"); err == nil || !strings.Contains(err.Error(), "db query failed") {
		t.Fatalf("expected CheckAssetDuplicate to propagate db error, got %v", err)
	}
	if _, err := repo.CheckCardDuplicate(ctx, tenantID, userID, nil, "fp", ""); err == nil || !strings.Contains(err.Error(), "db query failed") {
		t.Fatalf("expected CheckCardDuplicate to propagate db error, got %v", err)
	}
	if _, err := repo.GetAsset(ctx, tenantID, id, false); err == nil || !strings.Contains(err.Error(), "db query failed") {
		t.Fatalf("expected GetAsset to propagate db error instead of 404, got %v", err)
	}
	if _, err := repo.GetAnalysis(ctx, tenantID, id); err == nil || !strings.Contains(err.Error(), "db query failed") {
		t.Fatalf("expected GetAnalysis to propagate db error instead of 404, got %v", err)
	}
	if _, err := repo.GetCard(ctx, tenantID, id, false); err == nil || !strings.Contains(err.Error(), "db query failed") {
		t.Fatalf("expected GetCard to propagate db error instead of 404, got %v", err)
	}
	err := mgr.Within(ctx, func(tx context.Context) error {
		_, pErr := repo.PurgeSoftDeletedBatch(tx, 10, time.Now().UTC())
		return pErr
	})
	if err == nil || !strings.Contains(err.Error(), "db query failed") {
		t.Fatalf("expected PurgeSoftDeletedBatch to propagate db error, got %v", err)
	}
}
