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

	// 5. Batch upsert and delete relation emit multi-relation and deleted sync events.
	rel1 := uuid.NewString()
	rel2 := uuid.NewString()
	sched.emitWorkspaceChangedAfterTool(
		context.Background(),
		tenantID, runID, nodeID,
		"novel_worldview", novelID,
		json.RawMessage(`{"action":"batch_upsert_relations"}`),
		&d.ToolCallOutput{
			Success: true,
			ResultText: `{"ok":true,"action":"batch_upsert_relations","saved_count":2,"relations":[` +
				`{"id":"` + rel1 + `","subject_name":"沈砚","predicate":"重构解析","object_name":"太极玄清道","revision":1,"operation":"created"},` +
				`{"id":"` + rel2 + `","subject_name":"张小凡","predicate":"隶属","object_name":"大竹峰","revision":2,"operation":"updated"}` +
				`]}`,
		},
	)
	if len(repo.events) != 5 {
		t.Fatalf("expected 5 total events after batch_upsert_relations, got %d", len(repo.events))
	}
	var p4, p5 d.WorkspaceChangedPayload
	_ = json.Unmarshal(repo.events[3].Payload, &p4)
	_ = json.Unmarshal(repo.events[4].Payload, &p5)
	if p4.ResourceType != "relation" || p4.Action != "created" || p4.Title != "沈砚 → 重构解析 → 太极玄清道" {
		t.Fatalf("unexpected batch relation 1 payload: %+v", p4)
	}
	if p5.ResourceType != "relation" || p5.Action != "updated" || p5.Title != "张小凡 → 隶属 → 大竹峰" {
		t.Fatalf("unexpected batch relation 2 payload: %+v", p5)
	}

	sched.emitWorkspaceChangedAfterTool(
		context.Background(),
		tenantID, runID, nodeID,
		"novel_worldview", novelID,
		json.RawMessage(`{"action":"delete_relation","relation_id":"`+rel1+`"}`),
		&d.ToolCallOutput{
			Success:    true,
			ResultText: `{"ok":true,"action":"delete_relation","deleted":true,"relation":{"id":"` + rel1 + `","subject_name":"沈砚","predicate":"重构解析","object_name":"太极玄清道","revision":2}}`,
		},
	)
	if len(repo.events) != 6 {
		t.Fatalf("expected 6 total events after delete_relation, got %d", len(repo.events))
	}
	var p6 d.WorkspaceChangedPayload
	_ = json.Unmarshal(repo.events[5].Payload, &p6)
	if p6.ResourceType != "relation" || p6.ResourceID != rel1 || p6.Action != "deleted" {
		t.Fatalf("unexpected delete_relation payload: %+v", p6)
	}
}
