package adapters

import (
	"context"
	"testing"
	"time"

	agentdomain "InkLore/internal/agent/domain"
	outlineapp "InkLore/internal/outline/application"
	outlinedomain "InkLore/internal/outline/domain"
	"InkLore/internal/platform/scope"
	"github.com/google/uuid"
)

type stubOutlineUoW struct{}

func (stubOutlineUoW) Within(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

func (stubOutlineUoW) WithinReadSnapshot(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

type stubOutlineScope struct {
	novelID string
}

func (s stubOutlineScope) Assert(_ context.Context, p scope.Principal, r scope.Resource, _ scope.Action) (scope.Scope, error) {
	return scope.Scope{
		TenantID:     p.TenantID,
		ResourceID:   r.ID,
		ResourceKind: r.Kind,
		OwnerID:      p.ActorID,
		NovelID:      &s.novelID,
	}, nil
}

func (s stubOutlineScope) AssertTrashOwner(ctx context.Context, p scope.Principal, r scope.Resource, a scope.Action) (scope.Scope, error) {
	return s.Assert(ctx, p, r, a)
}

func (stubOutlineScope) UpsertScope(context.Context, scope.Projection, int64) error { return nil }
func (stubOutlineScope) AppendRevision(context.Context, scope.Revision) error       { return nil }
func (stubOutlineScope) AssertChapterSnapshot(context.Context, scope.Principal, string, int64, string) (scope.SnapshotProof, error) {
	return scope.SnapshotProof{}, nil
}

type stubOutlineChapterContext struct{}

func (stubOutlineChapterContext) ChapterVolume(context.Context, scope.Principal, string, string) (string, error) {
	return "", nil
}

type memOutlineReadRepo struct {
	state *outlinedomain.State
}

func (r *memOutlineReadRepo) ResolveNovel(context.Context, string, string, string) (string, error) {
	return r.state.NovelID, nil
}

func (r *memOutlineReadRepo) Load(context.Context, outlinedomain.Scope, bool) (*outlinedomain.State, error) {
	return r.state, nil
}

func (r *memOutlineReadRepo) Save(context.Context, outlinedomain.Scope, *outlinedomain.Changes) error {
	return nil
}

func (r *memOutlineReadRepo) PurgeBatch(context.Context, outlinedomain.Scope) (bool, error) {
	return false, nil
}

func TestOutlineRead_AggregatesBeatsAndScenesAcrossTree(t *testing.T) {
	tenantID := uuid.NewString()
	ownerID := uuid.NewString()
	novelID := uuid.NewString()
	masterID := uuid.NewString()
	vol1ID := uuid.NewString()
	vol2ID := uuid.NewString()
	ch1ID := uuid.NewString()
	ch2ID := uuid.NewString()
	ch3ID := uuid.NewString()
	now := time.Now().UTC()

	state := &outlinedomain.State{
		Snapshot: outlinedomain.Snapshot{
			NovelID:         novelID,
			OutlineRevision: 1,
			Nodes: []outlinedomain.Node{
				{ID: masterID, TenantID: tenantID, NovelID: novelID, Level: "master", Title: "总纲", Revision: 1, UpdatedAt: now},
				{ID: vol1ID, TenantID: tenantID, NovelID: novelID, ParentID: &masterID, Level: "volume", Title: "第一卷", Revision: 1, UpdatedAt: now},
				{ID: vol2ID, TenantID: tenantID, NovelID: novelID, ParentID: &masterID, Level: "volume", Title: "第二卷", Revision: 1, UpdatedAt: now},
				{ID: ch1ID, TenantID: tenantID, NovelID: novelID, ParentID: &vol1ID, Level: "chapter", Title: "第一章", Revision: 1, UpdatedAt: now},
				{ID: ch2ID, TenantID: tenantID, NovelID: novelID, ParentID: &vol1ID, Level: "chapter", Title: "第二章", Revision: 1, UpdatedAt: now},
				{ID: ch3ID, TenantID: tenantID, NovelID: novelID, ParentID: &vol2ID, Level: "chapter", Title: "第三章", Revision: 1, UpdatedAt: now},
			},
			Beats: []outlinedomain.Beat{
				{ID: uuid.NewString(), NodeID: ch1ID, Title: "节拍1", Revision: 1, UpdatedAt: now},
				{ID: uuid.NewString(), NodeID: ch2ID, Title: "节拍2", Revision: 1, UpdatedAt: now},
				{ID: uuid.NewString(), NodeID: ch3ID, Title: "节拍3", Revision: 1, UpdatedAt: now},
			},
			Scenes: []outlinedomain.Scene{
				{ID: uuid.NewString(), NodeID: ch1ID, Title: "场景1", Revision: 1, UpdatedAt: now},
				{ID: uuid.NewString(), NodeID: ch3ID, Title: "场景3", Revision: 1, UpdatedAt: now},
			},
			Clues: []outlinedomain.Clue{
				{ID: uuid.NewString(), Title: "伏笔1", Status: "planted", PlantedNodeID: &ch1ID, Revision: 1, UpdatedAt: now},
			},
		},
	}
	svc, err := outlineapp.NewService(outlineapp.Options{
		Repository:     &memOutlineReadRepo{state: state},
		UoW:            stubOutlineUoW{},
		Scope:          stubOutlineScope{novelID: novelID},
		ChapterContext: stubOutlineChapterContext{},
		OnMutation:     func(context.Context, outlineapp.Mutation) error { return nil },
	})
	if err != nil {
		t.Fatalf("NewService failed: %v", err)
	}
	ws := AgentNovelWorkspace{Outline: svc}
	sc := agentdomain.NovelToolScope{
		TenantID:    tenantID,
		OwnerUserID: ownerID,
		NovelID:     novelID,
	}

	t.Run("omitted node_id returns all beats and scenes across all chapter nodes", func(t *testing.T) {
		res, err := ws.outlineRead(context.Background(), sc, novelOutlineArgs{Action: "read"})
		if err != nil {
			t.Fatalf("outlineRead full tree failed: %v", err)
		}
		beats, _ := res["beats"].([]map[string]any)
		scenes, _ := res["scenes"].([]map[string]any)
		nodes, _ := res["nodes"].([]map[string]any)
		clues, _ := res["clues"].([]map[string]any)
		if len(nodes) != 6 || len(clues) != 1 || len(beats) != 3 || len(scenes) != 2 {
			t.Fatalf("expected 6 nodes, 1 clue, 3 beats, 2 scenes; got nodes=%d clues=%d beats=%d scenes=%d", len(nodes), len(clues), len(beats), len(scenes))
		}
	})

	t.Run("volume node_id aggregates beats and scenes from its child chapters only", func(t *testing.T) {
		res, err := ws.outlineRead(context.Background(), sc, novelOutlineArgs{Action: "read", NodeID: vol1ID})
		if err != nil {
			t.Fatalf("outlineRead volume failed: %v", err)
		}
		beats, _ := res["beats"].([]map[string]any)
		scenes, _ := res["scenes"].([]map[string]any)
		if len(beats) != 2 || len(scenes) != 1 {
			t.Fatalf("expected vol1 to have 2 beats and 1 scene, got beats=%d scenes=%d", len(beats), len(scenes))
		}
	})

	t.Run("chapter node_id filters beats and scenes to that chapter", func(t *testing.T) {
		res, err := ws.outlineRead(context.Background(), sc, novelOutlineArgs{Action: "read", NodeID: ch2ID})
		if err != nil {
			t.Fatalf("outlineRead chapter failed: %v", err)
		}
		beats, _ := res["beats"].([]map[string]any)
		scenes, _ := res["scenes"].([]map[string]any)
		if len(beats) != 1 || len(scenes) != 0 {
			t.Fatalf("expected ch2 to have 1 beat and 0 scenes, got beats=%d scenes=%d", len(beats), len(scenes))
		}
	})
}

func TestNormalizeClueStatusAlias(t *testing.T) {
	cases := []struct {
		raw     string
		current string
		want    string
	}{
		{raw: "hinted", current: "planned", want: "planted"},
		{raw: "hinted", current: "planted", want: "planted"},
		{raw: "hinted", current: "developing", want: "developing"},
		{raw: "active", current: "planted", want: "developing"},
		{raw: "progressing", current: "planted", want: "developing"},
		{raw: "resolved", current: "developing", want: "revealed"},
		{raw: "completed", current: "revealed", want: "closed"},
		{raw: "cancelled", current: "developing", want: "abandoned"},
		{raw: "planted", current: "planned", want: "planted"},
	}
	for _, tc := range cases {
		if got := normalizeClueStatusAlias(tc.raw, tc.current); got != tc.want {
			t.Errorf("normalizeClueStatusAlias(%q, %q) = %q, want %q", tc.raw, tc.current, got, tc.want)
		}
	}
}
