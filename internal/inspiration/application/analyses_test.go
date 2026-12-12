package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"testing"
	"time"

	d "InkLore/internal/inspiration/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"

	"github.com/google/uuid"
)

type inspTxKey struct{}

type stubInspUoW struct{}

func (stubInspUoW) Within(ctx context.Context, fn func(context.Context) error) error {
	return fn(context.WithValue(ctx, inspTxKey{}, true))
}
func (stubInspUoW) WithinReadSnapshot(ctx context.Context, fn func(context.Context) error) error {
	return fn(context.WithValue(ctx, inspTxKey{}, true))
}
func inInspTx(ctx context.Context) bool {
	v, _ := ctx.Value(inspTxKey{}).(bool)
	return v
}

type stubInspFiles struct {
	data []byte
	err  error
}

func (f stubInspFiles) ReadAuthorized(context.Context, identity.Principal, string) ([]byte, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.data, nil
}
func (stubInspFiles) StoreText(context.Context, identity.Principal, string, string, string) (string, error) {
	return uuid.NewString(), nil
}
func (stubInspFiles) InUse(context.Context, string, string) (bool, error) { return false, nil }

type stubInspGen struct {
	resp       GenerationResponse
	err        error
	calledInTx *bool
}

func (g stubInspGen) Generate(ctx context.Context, _ GenerationRequest) (GenerationResponse, error) {
	if g.calledInTx != nil {
		*g.calledInTx = inInspTx(ctx)
	}
	if g.err != nil {
		return GenerationResponse{}, g.err
	}
	return g.resp, nil
}

type stubInspRepo struct {
	d.Repository
	asset         d.Asset
	segments      []d.Segment
	analysis      d.Analysis
	pending       []d.Analysis
	failedCalled  bool
	failCode      string
	completed     bool
	claimInTx     bool
	failInTx      bool
	completeInTx  bool
	getAnalysisTx bool
}

func (r *stubInspRepo) GetAnalysis(ctx context.Context, _, _ string) (d.Analysis, error) {
	r.getAnalysisTx = inInspTx(ctx)
	return r.analysis, nil
}
func (r *stubInspRepo) GetAsset(context.Context, string, string, bool) (d.Asset, error) {
	return r.asset, nil
}
func (r *stubInspRepo) GetSegments(context.Context, string, string, int, int) ([]d.Segment, bool, error) {
	return r.segments, false, nil
}
func (r *stubInspRepo) ListPendingAnalyses(context.Context, int) ([]d.Analysis, error) {
	return r.pending, nil
}
func (r *stubInspRepo) ClaimAnalysis(ctx context.Context, _, id, runID, execKey string, fence int64, _ int64) (d.Analysis, error) {
	r.claimInTx = inInspTx(ctx)
	r.analysis.ID = id
	r.analysis.State = d.AnalysisStateRunning
	r.analysis.RunID = &runID
	r.analysis.ExecutionKey = &execKey
	r.analysis.ExecutionFence = fence
	return r.analysis, nil
}
func (r *stubInspRepo) FailAnalysis(ctx context.Context, _, _ string, _ int64, code string, _, _ int) error {
	r.failInTx = inInspTx(ctx)
	r.failedCalled = true
	r.failCode = code
	r.analysis.State = d.AnalysisStateFailed
	return nil
}
func (r *stubInspRepo) CompleteAnalysisWithReport(ctx context.Context, _, _ string, _ int64, _ d.Report, _, _ int) error {
	r.completeInTx = inInspTx(ctx)
	r.completed = true
	r.analysis.State = d.AnalysisStateSucceeded
	return nil
}

func TestInspirationExecuteAnalysisAndSegments_NoSilentFallback(t *testing.T) {
	tenantID := uuid.NewString()
	userID := uuid.NewString()
	assetID := uuid.NewString()
	analysisID := uuid.NewString()
	rev := int64(1)
	sourceText := "夜幕降临，古塔灯火通明。"
	sum := sha256.Sum256([]byte(sourceText))
	realHash := hex.EncodeToString(sum[:])

	p := scope.Principal{TenantID: tenantID, ActorID: userID, Audience: "creator"}

	t.Run("rejects evidence when content_hash mismatches stored asset hash instead of self-comparing", func(t *testing.T) {
		repo := &stubInspRepo{
			asset: d.Asset{
				ID:          assetID,
				TenantID:    tenantID,
				OwnerUserID: userID,
				FileID:      uuid.NewString(),
				Revision:    1,
				ContentHash: realHash,
				State:       d.AssetStateReady,
			},
			segments: []d.Segment{{ID: uuid.NewString(), AssetID: assetID, Seq: 1, StartOffset: 0, EndOffset: len([]rune(sourceText))}},
			analysis: d.Analysis{
				ID:            analysisID,
				TenantID:      tenantID,
				OwnerUserID:   userID,
				AssetID:       &assetID,
				AssetRevision: &rev,
				Kind:          d.AnalysisKindDeconstruction,
				State:         d.AnalysisStatePending,
				Revision:      1,
				Budget:        d.Budget{TotalTokens: 10000, MaxOutputTokens: 2000, MaxCalls: 3},
			},
		}
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
			Files:      stubInspFiles{data: []byte(sourceText)},
			Generation: stubInspGen{
				resp: GenerationResponse{
					Summary: "ok",
					Findings: []d.Finding{{
						Dimension:   d.FindingDimensionOpeningHook,
						Observation: "hook",
						Evidence: []d.Evidence{{
							AssetID:       assetID,
							AssetRevision: 1,
							StartOffset:   0,
							EndOffset:     4,
							Excerpt:       "夜幕降临",
							ContentHash:   "forged-or-stale-hash",
						}},
					}},
				},
			},
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		_, err = svc.ExecuteAnalysis(context.Background(), p, analysisID, uuid.NewString(), uuid.NewString(), 1, 1)
		if err == nil {
			t.Fatal("expected invalid evidence error on mismatched asset content hash")
		}
		if !repo.failedCalled || repo.failCode != "inspiration.invalid_evidence" {
			t.Fatalf("expected FailAnalysis(inspiration.invalid_evidence), got called=%v code=%q", repo.failedCalled, repo.failCode)
		}
	})

	t.Run("fails analysis when file read fails after ClaimAnalysis", func(t *testing.T) {
		repo := &stubInspRepo{
			asset: d.Asset{
				ID:          assetID,
				TenantID:    tenantID,
				OwnerUserID: userID,
				FileID:      uuid.NewString(),
				Revision:    1,
				ContentHash: realHash,
				State:       d.AssetStateReady,
			},
			analysis: d.Analysis{
				ID:            analysisID,
				TenantID:      tenantID,
				OwnerUserID:   userID,
				AssetID:       &assetID,
				AssetRevision: &rev,
				Kind:          d.AnalysisKindDeconstruction,
				State:         d.AnalysisStatePending,
				Revision:      1,
				Budget:        d.Budget{TotalTokens: 10000, MaxOutputTokens: 2000, MaxCalls: 3},
			},
		}
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
			Files:      stubInspFiles{err: errors.New("s3 read failed")},
			Generation: stubInspGen{},
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		if _, err := svc.ExecuteAnalysis(context.Background(), p, analysisID, uuid.NewString(), uuid.NewString(), 1, 1); err == nil {
			t.Fatal("expected file read error")
		}
		if !repo.failedCalled || repo.analysis.State != d.AnalysisStateFailed {
			t.Fatalf("expected claimed analysis transitioned to failed, got called=%v state=%s", repo.failedCalled, repo.analysis.State)
		}
	})

	t.Run("ProcessPendingAnalyses executes pending ideas analysis", func(t *testing.T) {
		repo := &stubInspRepo{
			pending: []d.Analysis{{
				ID:          analysisID,
				TenantID:    tenantID,
				OwnerUserID: userID,
				Kind:        d.AnalysisKindIdeas,
				Brief:       "生成三个东方奇幻开篇灵感",
				State:       d.AnalysisStatePending,
				Revision:    1,
				CreatedAt:   time.Now().UTC(),
				Budget:      d.Budget{TotalTokens: 10000, MaxOutputTokens: 2000, MaxCalls: 3},
			}},
		}
		genCalledInTx := false
		gen := stubInspGen{
			resp:       GenerationResponse{Summary: "ideas ready", UsedTokens: 100, CallsUsed: 1},
			calledInTx: &genCalledInTx,
		}
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
			Generation: gen,
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		count, err := svc.ProcessPendingAnalyses(context.Background(), 5)
		if err != nil || count != 1 || !repo.completed {
			t.Fatalf("expected 1 processed completed analysis, got count=%d completed=%v err=%v", count, repo.completed, err)
		}
		if !repo.claimInTx || !repo.completeInTx {
			t.Fatalf("expected ClaimAnalysis and CompleteAnalysisWithReport in tx, got claim=%v complete=%v", repo.claimInTx, repo.completeInTx)
		}
		if genCalledInTx {
			t.Fatal("expected Generation.Generate to run outside DB transaction")
		}
	})

	t.Run("FailExecution wraps GetAnalysis and FailAnalysis in UoW tx", func(t *testing.T) {
		repo := &stubInspRepo{
			analysis: d.Analysis{
				ID:          analysisID,
				TenantID:    tenantID,
				OwnerUserID: userID,
				State:       d.AnalysisStateRunning,
			},
		}
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		if err := svc.FailExecution(context.Background(), p, analysisID, "", 1, "inspiration.generation_failed", 10, 1); err != nil {
			t.Fatalf("FailExecution failed: %v", err)
		}
		if !repo.getAnalysisTx || !repo.failInTx || !repo.failedCalled {
			t.Fatalf("expected FailExecution repo calls in tx, got get=%v fail=%v called=%v", repo.getAnalysisTx, repo.failInTx, repo.failedCalled)
		}
	})

	t.Run("ListSegments returns error when file read fails", func(t *testing.T) {
		repo := &stubInspRepo{
			asset: d.Asset{
				ID:          assetID,
				TenantID:    tenantID,
				OwnerUserID: userID,
				FileID:      uuid.NewString(),
				State:       d.AssetStateReady,
			},
			segments: []d.Segment{{ID: uuid.NewString(), AssetID: assetID, Seq: 1, StartOffset: 0, EndOffset: 4}},
		}
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
			Files:      stubInspFiles{err: errors.New("storage unavailable")},
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		if _, err := svc.ListSegments(context.Background(), p, assetID, 20, ""); err == nil {
			t.Fatal("expected ListSegments to return storage error instead of empty segment text")
		}
	})

	t.Run("ExecuteAnalysis uses ReadOwnedSource when SessionID is empty", func(t *testing.T) {
		workerFileReadCalled := false
		authFileReadCalled := false
		workerFiles := &workerInspFiles{
			data: []byte("蒸汽钟楼"),
			onWorkerRead: func() {
				workerFileReadCalled = true
			},
			onAuthRead: func() {
				authFileReadCalled = true
			},
		}
		assetRev := int64(1)
		repo := &stubInspRepo{
			asset: d.Asset{
				ID:          assetID,
				TenantID:    tenantID,
				OwnerUserID: userID,
				FileID:      uuid.NewString(),
				Revision:    assetRev,
				ContentHash: "hash1",
				State:       d.AssetStateReady,
			},
			analysis: d.Analysis{
				ID:            analysisID,
				TenantID:      tenantID,
				OwnerUserID:   userID,
				AssetID:       &assetID,
				AssetRevision: &assetRev,
				Kind:          d.AnalysisKindDeconstruction,
				State:         d.AnalysisStatePending,
				Revision:      1,
			},
		}
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
			Files:      workerFiles,
			Generation: stubInspGen{resp: GenerationResponse{Summary: "ok", UsedTokens: 10, CallsUsed: 1}},
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		workerPrincipal := scope.Principal{TenantID: tenantID, ActorID: userID, Audience: "creator"}
		if _, err := svc.ExecuteAnalysis(context.Background(), workerPrincipal, analysisID, uuid.NewString(), uuid.NewString(), 1, 1); err != nil {
			t.Fatalf("ExecuteAnalysis with empty SessionID failed: %v", err)
		}
		if !workerFileReadCalled || authFileReadCalled {
			t.Fatalf("expected ReadOwnedSource without session, got worker=%v auth=%v", workerFileReadCalled, authFileReadCalled)
		}
	})
}

type workerInspFiles struct {
	data         []byte
	onWorkerRead func()
	onAuthRead   func()
}

func (f *workerInspFiles) ReadAuthorized(context.Context, identity.Principal, string) ([]byte, error) {
	if f.onAuthRead != nil {
		f.onAuthRead()
	}
	return f.data, nil
}
func (f *workerInspFiles) ReadOwnedSource(context.Context, string, string, string) ([]byte, error) {
	if f.onWorkerRead != nil {
		f.onWorkerRead()
	}
	return f.data, nil
}
func (f *workerInspFiles) StoreText(context.Context, identity.Principal, string, string, string) (string, error) {
	return uuid.NewString(), nil
}
func (f *workerInspFiles) InUse(context.Context, string, string) (bool, error) { return false, nil }
