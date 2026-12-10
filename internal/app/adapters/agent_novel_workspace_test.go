package adapters_test

import (
	"context"
	"encoding/json"
	"testing"

	agentdomain "InkLore/internal/agent/domain"
	"InkLore/internal/app/adapters"
	contentapp "InkLore/internal/content/application"
	outlineapp "InkLore/internal/outline/application"
	"InkLore/internal/platform/identity"
	worldapp "InkLore/internal/worldview/application"
)

var (
	_ agentdomain.NovelWorkspacePort = adapters.AgentNovelWorkspace{}
	_ agentdomain.ToolGuardPort      = (*adapters.AgentToolGuard)(nil)
)

func TestAgentTaskResourcesSupportsWorkspaceResource(t *testing.T) {
	resources := adapters.AgentTaskResources{}
	principal := identity.Principal{
		TenantID: "11111111-1111-4111-8111-111111111111",
		UserID:   "22222222-2222-4222-8222-222222222222",
		Audience: "creator",
	}
	ref := &agentdomain.ResourceRef{
		ResourceType: "workspace",
		ResourceID:   principal.UserID,
	}

	rev, hash, err := resources.PrepareExecution(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), ref)
	if err != nil {
		t.Fatalf("PrepareExecution workspace failed: %v", err)
	}
	if rev != 1 || hash != "workspace" {
		t.Fatalf("unexpected workspace snapshot: rev=%d hash=%q", rev, hash)
	}

	ok, err := resources.VerifySourceUnchanged(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), ref, rev, hash)
	if err != nil || !ok {
		t.Fatalf("VerifySourceUnchanged workspace failed: ok=%v err=%v", ok, err)
	}

	novelID := "33333333-3333-4333-8333-333333333333"
	badRef := &agentdomain.ResourceRef{
		ResourceType: "workspace",
		ResourceID:   principal.UserID,
		NovelID:      &novelID,
	}
	if _, _, err := resources.PrepareExecution(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), badRef); err == nil {
		t.Fatal("expected workspace resource with novel_id to be rejected")
	}
}

func TestAgentToolGuardDegradesCleanlyWhenUnconfigured(t *testing.T) {
	guard := adapters.NewAgentToolGuard(nil, nil)
	decision, err := guard.EvaluateToolCall(context.Background(), agentdomain.ToolGuardInput{
		TenantID:    "11111111-1111-4111-8111-111111111111",
		RunID:       "44444444-4444-4444-8444-444444444444",
		ToolKey:     "novel_chapters",
		SideEffect:  string(agentdomain.SideEffectTransactional),
		Arguments:   json.RawMessage(`{"action":"create","title":"第一章"}`),
		Instruction: "Create chapter 1",
	})
	if err != nil {
		t.Fatalf("expected nil error when decision model unconfigured, got: %v", err)
	}
	if decision != nil {
		t.Fatalf("expected nil decision when unconfigured, got: %+v", decision)
	}
}

func TestAgentNovelWorkspace_UnboundNovelReadReturnsStructuredJSON(t *testing.T) {
	ws := adapters.AgentNovelWorkspace{
		Content:   &contentapp.Service{},
		Outline:   &outlineapp.Service{},
		Worldview: &worldapp.Service{},
	}
	sc := agentdomain.NovelToolScope{
		TenantID:    "11111111-1111-4111-8111-111111111111",
		OwnerUserID: "22222222-2222-4222-8222-222222222222",
	}

	res, err := ws.NovelProject(context.Background(), sc, json.RawMessage(`{"action":"get"}`))
	if err != nil {
		t.Fatalf("expected novel_project(get) without novel_id not to fail hard, got: %v", err)
	}
	if ok, _ := res["ok"].(bool); ok {
		t.Fatalf("expected ok=false for unbound novel, got %+v", res)
	}
	if _, err := ws.NovelChapters(context.Background(), sc, json.RawMessage(`{"action":"list"}`)); err != nil {
		t.Fatalf("expected novel_chapters(list) without novel_id not to fail hard, got: %v", err)
	}
	if _, err := ws.NovelOutline(context.Background(), sc, json.RawMessage(`{"action":"read"}`)); err != nil {
		t.Fatalf("expected novel_outline(read) without novel_id not to fail hard, got: %v", err)
	}
	if _, err := ws.NovelWorldview(context.Background(), sc, json.RawMessage(`{"action":"query"}`)); err != nil {
		t.Fatalf("expected novel_worldview(query) without novel_id not to fail hard, got: %v", err)
	}
}
