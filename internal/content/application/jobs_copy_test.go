package application

import (
	"context"
	"testing"
	"time"

	d "InkLore/internal/content/domain"
	"InkLore/internal/platform/cursor"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"github.com/google/uuid"
)

type stubContentRepo struct {
	Repository
	novel    d.Novel
	org      d.Organization
	chapters map[string]d.ChapterRecord
	inserted []d.Novel
	jobs     []JobRecord
}

func (r *stubContentRepo) Novel(context.Context, Owner, string, bool) (d.Novel, error) {
	return r.novel, nil
}
func (r *stubContentRepo) Organization(context.Context, Owner) (d.Organization, error) {
	return r.org, nil
}
func (r *stubContentRepo) Chapter(_ context.Context, _ Owner, id string, _ bool) (d.ChapterRecord, error) {
	return r.chapters[id], nil
}
func (r *stubContentRepo) CountRunningJobs(context.Context, string) (int64, error) { return 0, nil }
func (r *stubContentRepo) CountActorNonTerminalJobs(context.Context, string, string) (int64, error) {
	return 0, nil
}
func (r *stubContentRepo) InsertNovel(_ context.Context, _ Owner, n d.Novel) error {
	r.inserted = append(r.inserted, n)
	return nil
}
func (r *stubContentRepo) InsertVolume(context.Context, Owner, d.Volume) error         { return nil }
func (r *stubContentRepo) InsertChapter(context.Context, Owner, d.ChapterRecord) error { return nil }
func (r *stubContentRepo) InsertVersion(context.Context, Owner, d.Version) error       { return nil }
func (r *stubContentRepo) InsertJob(_ context.Context, _ Owner, j JobRecord) error {
	r.jobs = append(r.jobs, j)
	return nil
}

type stubContentUOW struct{}

func (stubContentUOW) Within(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

type stubContentIdentity struct{}

func (stubContentIdentity) Authenticate(context.Context, string, string) (identity.Principal, error) {
	return identity.Principal{}, nil
}
func (stubContentIdentity) Authorize(_ context.Context, p identity.Principal, _ ...string) (identity.Principal, error) {
	return p, nil
}

type stubContentScope struct{ novelID string }

func (s stubContentScope) Assert(context.Context, scope.Principal, scope.Resource, scope.Action) (scope.Scope, error) {
	return scope.Scope{NovelID: &s.novelID}, nil
}
func (s stubContentScope) AssertTrashOwner(context.Context, scope.Principal, scope.Resource, scope.Action) (scope.Scope, error) {
	return scope.Scope{NovelID: &s.novelID}, nil
}
func (stubContentScope) UpsertScope(context.Context, scope.Projection, int64) error { return nil }
func (stubContentScope) AppendRevision(context.Context, scope.Revision) error       { return nil }

type stubContentIdemp struct{}

func (stubContentIdemp) Execute(ctx context.Context, _ idempotency.Request, auth idempotency.Authorize, cmd idempotency.Command) (idempotency.Result, error) {
	if err := auth(ctx); err != nil {
		return idempotency.Result{}, err
	}
	out, err := cmd(ctx)
	if err != nil {
		return idempotency.Result{}, err
	}
	return out.Result, nil
}

type stubContentCursor struct{}

func (stubContentCursor) Encode(cursor.Binding, any) (string, error) { return "", nil }
func (stubContentCursor) Decode(string, cursor.Binding, any) error   { return nil }

type stubContentEvents struct{}

func (stubContentEvents) Record(context.Context, Event) error { return nil }

type stubContentWorld struct {
	ensured []string
}

func (w *stubContentWorld) EnsureWorld(_ context.Context, _ scope.Principal, novelID string) error {
	w.ensured = append(w.ensured, novelID)
	return nil
}

type stubCopyPort struct {
	preparedCount int
	appliedCount  int
	lastVolMap    map[string]string
	lastChapMap   map[string]string
}

func (c *stubCopyPort) PrepareCopy(_ context.Context, _ scope.Principal, _ string, _, _ bool) (any, error) {
	c.preparedCount++
	return "snap", nil
}
func (c *stubCopyPort) ApplyCopy(_ context.Context, _ scope.Principal, _, _ string, _ any, volMap, chapMap map[string]string) error {
	c.appliedCount++
	c.lastVolMap = volMap
	c.lastChapMap = chapMap
	return nil
}

func TestCopyNovelInvokesEnsureWorldAndCopyExtension(t *testing.T) {
	tenantID := uuid.NewString()
	userID := uuid.NewString()
	novelID := uuid.NewString()
	volID := uuid.NewString()
	chapID := uuid.NewString()
	now := time.Now()

	repo := &stubContentRepo{
		novel: d.Novel{ID: novelID, TenantID: tenantID, OwnerID: userID, Title: "原书", Status: "active", Revision: 1, CreatedAt: now, UpdatedAt: now},
		org: d.Organization{
			NovelRevision: 1,
			Volumes:       []d.Volume{{ID: volID, NovelID: novelID, Title: "第一卷", Position: 1}},
			Chapters:      []d.Chapter{{ID: chapID, NovelID: novelID, VolumeID: volID, Title: "第一章", Position: 1}},
		},
		chapters: map[string]d.ChapterRecord{
			chapID: {Chapter: d.Chapter{ID: chapID, NovelID: novelID, VolumeID: volID, Title: "第一章", Position: 1}, Body: "正文"},
		},
	}
	world := &stubContentWorld{}
	copyPort := &stubCopyPort{}
	svc, err := New(Options{
		Repo:        repo,
		UOW:         stubContentUOW{},
		Scope:       stubContentScope{novelID: novelID},
		Identity:    stubContentIdentity{},
		Idempotency: stubContentIdemp{},
		Cursor:      stubContentCursor{},
		Events:      stubContentEvents{},
		World:       world,
		Copy:        copyPort,
	})
	if err != nil {
		t.Fatalf("New content service: %v", err)
	}
	cmd := Command{
		Principal: identity.Principal{TenantID: tenantID, UserID: userID, Audience: "creator"},
		Request:   idempotency.Request{TenantID: tenantID, ActorID: userID, Key: uuid.NewString()},
	}

	// 1) Copy WITH planning & worldview invokes PrepareCopy + ApplyCopy with remapped volume/chapter IDs.
	if _, err := svc.CopyNovel(context.Background(), cmd, novelID, d.CopyNovel{
		ExpectedRevision: 1,
		Title:            "副本A",
		IncludePlanning:  true,
		IncludeWorldview: true,
	}); err != nil {
		t.Fatalf("CopyNovel full failed: %v", err)
	}
	if copyPort.preparedCount != 1 || copyPort.appliedCount != 1 {
		t.Fatalf("expected copyPort PrepareCopy/ApplyCopy called once each, got prep=%d apply=%d", copyPort.preparedCount, copyPort.appliedCount)
	}
	if copyPort.lastVolMap[volID] == "" || copyPort.lastChapMap[chapID] == "" {
		t.Fatalf("expected volMap & chapMap to contain copied IDs, got vol=%+v chap=%+v", copyPort.lastVolMap, copyPort.lastChapMap)
	}

	// 2) Copy WITHOUT worldview ensures world row is initialized.
	cmd.Request.Key = uuid.NewString()
	if _, err := svc.CopyNovel(context.Background(), cmd, novelID, d.CopyNovel{
		ExpectedRevision: 1,
		Title:            "副本B",
		IncludePlanning:  false,
		IncludeWorldview: false,
	}); err != nil {
		t.Fatalf("CopyNovel bare failed: %v", err)
	}
	if len(world.ensured) != 1 || world.ensured[0] == "" {
		t.Fatalf("expected EnsureWorld called when IncludeWorldview=false, got %+v", world.ensured)
	}
}
