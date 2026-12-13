package app_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	a "InkLore/internal/agent/application"
	d "InkLore/internal/agent/domain"
	infra "InkLore/internal/agent/infrastructure"
	"github.com/google/uuid"
)

type probeTool struct {
	*infra.ToolExecutor
	writes int
}

func (p *probeTool) ExecuteTool(_ context.Context, in d.ToolCallInput) (*d.ToolCallOutput, error) {
	p.writes++
	raw, _ := json.Marshal(map[string]any{"ok": true, "action": "create", "chapter_id": uuid.NewString(), "novel_id": in.NovelID, "body": strings.Repeat("雨", 18000)})
	return &d.ToolCallOutput{Success: true, ResultText: string(raw), ResultHash: d.ContentDigest(string(raw))}, nil
}

type probeGuard struct{}

func (probeGuard) EvaluateToolCall(context.Context, d.ToolGuardInput) (*d.ToolGuardDecision, error) {
	return &d.ToolGuardDecision{Verdict: "approve", Confidence: 1, Source: "decision_model"}, nil
}

type probeGateway struct {
	*questionTestGateway
	step int
	ref  string
}

func (g *probeGateway) Generate(ctx context.Context, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	g.step++
	switch g.step {
	case 1:
		return &d.ModelGenerateOutput{ToolCalls: []d.ToolCall{{ToolKey: "novel_chapters", ToolVersion: in.Tools[0].CurrentVersionID, Arguments: json.RawMessage(`{"action":"create","title":"A"}`)}}}, nil
	case 2:
		raw := in.StepMessages[len(in.StepMessages)-1].Content
		i, j := strings.Index(raw, "{"), strings.LastIndex(raw, "}")
		var page struct {
			Ref  string `json:"ref"`
			Next int    `json:"next_offset"`
		}
		if i < 0 || j <= i || json.Unmarshal([]byte(raw[i:j+1]), &page) != nil || page.Ref == "" || page.Next == 0 {
			return nil, errors.New("invalid first page")
		}
		g.ref = page.Ref
		args, _ := json.Marshal(map[string]any{"ref": page.Ref, "offset": page.Next})
		for _, tool := range in.Tools {
			if tool.ToolKey == "read_tool_result" {
				return &d.ModelGenerateOutput{ToolCalls: []d.ToolCall{{ToolKey: tool.ToolKey, ToolVersion: tool.CurrentVersionID, Arguments: args}}}, nil
			}
		}
		return nil, errors.New("missing read capability")
	case 3:
		if !strings.Contains(in.StepMessages[len(in.StepMessages)-1].Content, g.ref) {
			return nil, errors.New("missing result continuation")
		}
		if err := in.OnTextChunk("候选"); err != nil {
			return nil, err
		}
		if err := in.OnTextChunk("内容"); err != nil {
			return nil, err
		}
		text := "候选内容"
		return &d.ModelGenerateOutput{FinalText: &text}, nil
	}
	return nil, errors.New("unexpected extra model call")
}

type probeContext struct{}

func (probeContext) CompileRunContext(context.Context, d.ContextCompileInput) (*d.ContextCompileResult, error) {
	return &d.ContextCompileResult{ContextText: "context", Assembly: json.RawMessage(`{"total_chars":7,"budget_chars":100,"budget_tokens":50,"estimated_tokens":3,"layers":[{"name":"novel_meta","items":1,"chars":7}]}`)}, nil
}

func TestQuestionToolLifecyclePG(t *testing.T) {
	f := newQuestionFixture(t)
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(f.db.Exec("UPDATE agent_tools SET tool_key='novel_chapters' WHERE tenant_id=? AND current_version_id=?", f.principal.TenantID, f.toolVersion).Error)
	check(f.db.Exec("UPDATE agent_tool_versions SET input_schema=?::jsonb,output_schema=?::jsonb,side_effect='transactional' WHERE id=?", infra.NovelChaptersInputSchema, infra.NovelChaptersOutputSchema, f.toolVersion).Error)
	status, b, _, err := f.request("POST", "/v1/agents/runs", uuid.NewString(), newControlledRun(f))
	check(err)
	if status != 202 {
		t.Fatal(status)
	}
	var view struct {
		Data d.RunView `json:"data"`
	}
	check(json.Unmarshal(b, &view))
	tool := &probeTool{ToolExecutor: infra.NewToolExecutor(f.gov)}
	gw := &probeGateway{questionTestGateway: f.gateway}
	scheduler, err := a.NewScheduler(f.repo, f.gov, f.jobs, gw, tool, f.runs, f.manager)
	check(err)
	scheduler.SetToolGuard(probeGuard{})
	scheduler.SetContextCompiler(probeContext{})
	_, err = scheduler.ClaimAndExecute(ctx, uuid.NewString())
	check(err)
	runID := view.Data.ID
	run, nodes, err := f.repo.GetRun(ctx, f.principal.TenantID, runID)
	check(err)
	if run.Status != d.RunStatusSucceeded || tool.writes != 1 || gw.step != 3 {
		t.Fatalf("status=%s error=%v writes=%d steps=%d", run.Status, run.ErrorCode, tool.writes, gw.step)
	}
	f.assertScalar(t, 1, "SELECT count(*) FROM agent_executions WHERE run_id=? AND status='succeeded' AND dispatched_at IS NOT NULL", runID)
	f.assertScalar(t, 1, "SELECT count(*) FROM agent_runs WHERE id=? AND context_assembly->'layers'->0->>'name'='root/novel_meta' AND context_assembly->>'estimated_tokens'='3'", runID)
	f.assertScalar(t, 1, "SELECT count(*) FROM agent_tool_results WHERE run_id=? AND id=?", runID, gw.ref)
	if _, _, err := f.repo.ReadToolResult(ctx, run, nodes[0].ID, gw.ref); err == nil {
		t.Fatal("terminal run retained read permission")
	}
	events, err := a.NewEventService(f.repo, f.runs)
	check(err)
	counts := map[string]int{}
	check(events.SubscribeEvents(ctx, f.principal, runID, "", func(e d.SSEEnvelope, name string) error {
		counts[name]++
		if name == "run.succeeded" {
			var result d.RunSucceededPayload
			if json.Unmarshal(e.Payload, &result) != nil || len(result.ArtifactIDs) != 1 {
				return errors.New("missing artifact reference")
			}
		}
		return nil
	}, func() error { return nil }))
	for _, key := range []string{"tool.guard_decided", "workspace.changed", "draft.closed", "text.delta", "run.succeeded"} {
		if counts[key] != 1 {
			t.Fatalf("event %s: %v", key, counts)
		}
	}
	if counts["draft.delta"] < 1 || counts["reasoning.summary"] != 0 {
		t.Fatalf("unexpected stream %v", counts)
	}
}
