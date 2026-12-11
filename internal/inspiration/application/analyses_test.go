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

type stubInspUoW struct{}

func (stubInspUoW) Within(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}
func (stubInspUoW) WithinReadSnapshot(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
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
	resp GenerationResponse
	err  error
}

func (g stubInspGen) Generate(context.Context, GenerationRequest) (GenerationResponse, error) {
	if g.err != nil {
		return GenerationResponse{}, g.err
	}
	return g.resp, nil
}

type stubInspRepo struct {
	d.Repository
	asset        d.Asset
	segments     []d.Segment
	analysis     d.Analysis
	pending      []d.Analysis
	failedCalled bool
	failCode     string
	completed    bool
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
func (r *stubInspRepo) ClaimAnalysis(_ context.Context, _, id, runID, execKey string, fence int64, _ int64) (d.Analysis, error) {
	r.analysis.ID = id
	r.analysis.State = d.AnalysisStateRunning
	r.analysis.RunID = &runID
	r.analysis.ExecutionKey = &execKey
	r.analysis.ExecutionFence = fence
	return r.analysis, nil
}
func (r *stubInspRepo) FailAnalysis(_ context.Context, _, _ string, _ int64, code string, _, _ int) error {
	r.failedCalled = true
	r.failCode = code
	r.analysis.State = d.AnalysisStateFailed
	return nil
}
func (r *stubInspRepo) CompleteAnalysisWithReport(_ context.Context, _, _ string, _ int64, _ d.Report, _, _ int) error {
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
		svc, err := NewService(Options{
			Repository: repo,
			UoW:        stubInspUoW{},
			Generation: stubInspGen{resp: GenerationResponse{Summary: "ideas ready", UsedTokens: 100, CallsUsed: 1}},
		})
		if err != nil {
			t.Fatalf("NewService: %v", err)
		}
		count, err := svc.ProcessPendingAnalyses(context.Background(), 5)
		if err != nil || count != 1 || !repo.completed {
			t.Fatalf("expected 1 processed completed analysis, got count=%d completed=%v err=%v", count, repo.completed, err)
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
}
