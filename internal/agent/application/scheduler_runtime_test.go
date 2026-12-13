package application

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

func TestDeterministicWorkflow(t *testing.T) {
	ctx := context.Background()
	model := &stubModelGateway{reply: func(int, d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
		t.Fatal("unexpected model invocation")
		return nil, nil
	}}
	scheduler, repo, exec, lease, version, _ := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, model, nil)
	node := repo.node
	node.Role = d.RoleTool
	node.ToolVersionID = &version
	node.DefinitionVersionID = nil
	node.DependsOn = []string{"plan"}
	node.InputBindings = []d.Binding{{SourceNode: "plan", SourcePointer: "/items/0/action", TargetParameter: "action"}}
	repo.node = node
	upstream := uuid.NewString()
	data := `{"items":[{"action":"read","hidden":"excluded"}]}`
	nodes := &subagentAwareRunRepo{memRunRepo: repo, nodes: []d.AgentRunNode{{ID: upstream, NodeKey: "plan", Status: d.NodeStatusSucceeded}, node}}
	repo.artifacts = []*d.AgentArtifact{{ID: uuid.NewString(), NodeID: upstream, RunID: node.RunID, TextContent: &data}}
	scheduler.repo = &schedulerRunRepository{RunRepository: nodes, manager: scheduler.manager}
	if err := scheduler.executeNodeTAO(ctx, lease, repo.run, node); err != nil {
		t.Fatal(err)
	}
	if len(exec.executed) != 1 || string(exec.executed[0].Arguments) != `{"action":"read"}` || len(repo.artifacts) != 2 || repo.artifacts[1].Kind != d.ArtifactKindAnalysisResult {
		t.Fatalf("unexpected deterministic tool result: %d calls, %d artifacts", len(exec.executed), len(repo.artifacts))
	}
	node.InputBindings[0].SourcePointer = "/absent"
	if _, err := scheduler.boundToolArgs(ctx, repo.run, node); err == nil {
		t.Fatal("missing binding silently expanded to the whole document")
	}
	chain := []d.AgentRunNode{
		{ID: uuid.NewString(), NodeKey: "last", DependsOn: []string{"middle"}, Required: true, Status: d.NodeStatusPending},
		{ID: uuid.NewString(), NodeKey: "middle", DependsOn: []string{"optional"}, Status: d.NodeStatusPending},
		{ID: uuid.NewString(), NodeKey: "optional", Status: d.NodeStatusFailed},
	}
	if err := scheduler.advanceDependencies(ctx, lease.TenantID, node.RunID, chain); err != nil {
		t.Fatal(err)
	}
	if chain[0].Status != d.NodeStatusFailed || chain[1].Status != d.NodeStatusSkipped {
		t.Fatalf("workflow failed to converge: %v", chain)
	}
}

func TestReadBatchSharesRunSlots(t *testing.T) {
	scheduler, repo, exec, lease, version, _ := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, &stubModelGateway{}, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	slots := make(chan struct{}, 1)
	ctx = context.WithValue(ctx, runSlotsKey{}, slots)
	started := make(chan struct{}, 3)
	release := make(chan struct{})
	exec.fn = func(ctx context.Context, in d.ToolCallInput) (*d.ToolCallOutput, error) {
		started <- struct{}{}
		select {
		case <-release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return &d.ToolCallOutput{Success: true, ResultText: string(in.Arguments)}, nil
	}
	var calls []d.ToolCall
	for _, query := range []string{"A", "B", "C"} {
		args, _ := json.Marshal(map[string]string{"query": query})
		calls = append(calls, d.ToolCall{ToolKey: "search", ToolVersion: version, Arguments: args})
	}
	tools := map[string]d.ToolView{version: {ToolKey: "search", SideEffect: string(d.SideEffectReadOnly)}}
	done := make(chan bool, 1)
	go func() {
		result, err := scheduler.runIndependentCalls(ctx, lease, repo.run, repo.node, nodeCheckpoint{}, calls, []string{"a", "b", "c"}, tools, nil)
		if err != nil || len(result) != 3 {
			done <- false
			return
		}
		for i, c := range calls {
			if result[i].out == nil || result[i].out.ResultText != string(c.Arguments) {
				done <- false
				return
			}
		}
		done <- true
	}()
	for range 2 {
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatal("independent reads serialized")
		}
	}
	if len(slots) != 1 || len(started) != 0 {
		t.Fatal("exceeded run slots")
	}
	close(release)
	if !<-done {
		t.Fatal("missing or reordered tool result")
	}
}

func TestCompletedWriteCannotBeReissued(t *testing.T) {
	var version string
	model := &stubModelGateway{reply: func(turn int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
		if turn > 2 {
			if len(in.StepMessages) != 4 || !strings.Contains(in.StepMessages[3].Content, "skipped_duplicate") {
				t.Fatal("missing duplicate observation")
			}
			text := "完成一次创建"
			return &d.ModelGenerateOutput{FinalText: &text}, nil
		}
		args := json.RawMessage(`{"action":"create","title":"潮声"}`)
		if turn == 2 {
			args = json.RawMessage(`{ "title":"潮声", "action":"create" }`)
		}
		return &d.ModelGenerateOutput{ToolCalls: []d.ToolCall{{ToolKey: "novel_chapters", ToolVersion: version, Arguments: args}}}, nil
	}}
	sched, repo, exec, lease, v, _ := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, model, nil)
	version = v
	if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatal(err)
	}
	if len(exec.executed) != 1 || len(repo.executions) != 1 || repo.executions[0].Status != d.ExecutionStatusSucceeded || repo.executions[0].ExecutionKey != exec.executed[0].ExecutionKey {
		t.Fatal("logical write was not executed exactly once")
	}
}
