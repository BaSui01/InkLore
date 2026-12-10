package application

import (
	"context"
	"encoding/json"
	"testing"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

func TestSchedulerEmitsWorkspaceChangedAfterToolCommit(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	novelID := uuid.NewString()
	chapterID := uuid.NewString()

	repo := &telemetryMemRepo{
		subagentAwareRunRepo: &subagentAwareRunRepo{
			memRunRepo: &memRunRepo{
				run: &d.AgentRun{
					ID:       runID,
					TenantID: tenantID,
					Revision: 1,
				},
				nextSeq: 1,
			},
		},
	}
	mgr := newTestUoWManager(t)
	sched, err := NewScheduler(repo, &multiDefGovRepo{}, noopJobsPort{}, &stubModelGateway{}, &stubToolExecutor{}, &RunService{repo: repo}, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	// 1. Read-only tool must NOT emit workspace.changed.
	sched.emitWorkspaceChangedAfterTool(
		context.Background(),
		tenantID, runID, nodeID,
		"novel_chapters", novelID,
		json.RawMessage(`{"action":"read","chapter_id":"`+chapterID+`"}`),
		&d.ToolCallOutput{
			Success:    true,
			ResultText: `{"ok":true,"action":"read","chapter_id":"` + chapterID + `"}`,
		},
	)
	if len(repo.events) != 0 {
		t.Fatalf("expected 0 events for read-only action, got %d", len(repo.events))
	}

	// 2. Failed tool must NOT emit workspace.changed.
	sched.emitWorkspaceChangedAfterTool(
		context.Background(),
		tenantID, runID, nodeID,
		"novel_chapters", novelID,
		json.RawMessage(`{"action":"create","title":"第一章"}`),
		&d.ToolCallOutput{
			Success:    false,
			ResultText: `{"ok":false}`,
		},
	)
	if len(repo.events) != 0 {
		t.Fatalf("expected 0 events for failed tool, got %d", len(repo.events))
	}

	// 3. Committed chapter creation emits workspace.changed with chapter metadata.
	sched.emitWorkspaceChangedAfterTool(
		context.Background(),
		tenantID, runID, nodeID,
		"novel_chapters", novelID,
		json.RawMessage(`{"action":"create","title":"第一章 寒潮"}`),
		&d.ToolCallOutput{
			Success:    true,
			ResultText: `{"ok":true,"novel_id":"` + novelID + `","action":"create","chapter_id":"` + chapterID + `","revision":1,"chapter":{"id":"` + chapterID + `","title":"第一章 寒潮","revision":1}}`,
		},
	)
	if len(repo.events) != 1 || repo.events[0].EventName != "workspace.changed" {
		t.Fatalf("expected 1 workspace.changed event, got %+v", repo.events)
	}
	var payload d.WorkspaceChangedPayload
	if err := json.Unmarshal(repo.events[0].Payload, &payload); err != nil {
		t.Fatalf("unmarshal workspace.changed payload: %v", err)
	}
	if payload.NovelID != novelID || payload.ResourceType != "chapter" || payload.ResourceID != chapterID || payload.Action != "created" || payload.Title != "第一章 寒潮" {
		t.Fatalf("unexpected workspace.changed payload: %+v", payload)
	}

	// 4. Cover generation emits both media_asset created and novel updated.
	assetID := uuid.NewString()
	sched.emitWorkspaceChangedAfterTool(
		context.Background(),
		tenantID, runID, nodeID,
		"novel_generate_image", novelID,
		json.RawMessage(`{"kind":"cover","caption":"夜雨灯塔"}`),
		&d.ToolCallOutput{
			Success:    true,
			ResultText: `{"ok":true,"kind":"cover","novel_id":"` + novelID + `","asset_id":"` + assetID + `"}`,
		},
	)
	if len(repo.events) != 3 {
		t.Fatalf("expected 3 total events (chapter + media_asset + novel), got %d", len(repo.events))
	}
}
