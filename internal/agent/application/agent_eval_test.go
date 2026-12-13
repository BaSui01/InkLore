package application

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"

	d "InkLore/internal/agent/domain"
	infra "InkLore/internal/agent/infrastructure"
)

type agentEvalCase struct {
	ID, Instruction, Status, Error string
	Mode                           d.ApprovalMode
	Turns                          []struct {
		Tool, Text, Requires string
		Args                 json.RawMessage
	}
	ToolResult      json.RawMessage `json:"tool_result"`
	ToolFailure     string          `json:"tool_failure"`
	GuardConfidence *float64        `json:"guard_confidence"`
	ApprovalTool    string          `json:"approval_tool"`
	ExpectedTool    string          `json:"expected_tool"`
	ExpectedArgs    map[string]any  `json:"expected_args"`
	RequiredFacts   []string        `json:"required_facts"`
}

// Use production schemas and validation, but never mutate an author's book.
type evalExecutor struct {
	*stubToolExecutor
	validator *infra.ToolExecutor
}

func (e evalExecutor) ValidateArguments(schema, args json.RawMessage) error {
	return e.validator.ValidateArguments(schema, args)
}

func TestAgentEvalV1(t *testing.T) {
	data, err := os.ReadFile("../../../scripts/ci/agent_eval_v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var suite struct {
		Version int
		Cases   []agentEvalCase
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&suite); err != nil {
		t.Fatal(err)
	}
	if suite.Version != 1 || len(suite.Cases) < 7 {
		t.Fatal("missing v1 scenarios")
	}
	seen := map[string]bool{}
	for _, tc := range suite.Cases {
		if seen[tc.ID] || tc.ID == "" || len(tc.Turns) == 0 || tc.Instruction == "" {
			t.Fatal("invalid scenario", tc.ID)
		}
		seen[tc.ID] = true
		t.Run(tc.ID, func(t *testing.T) { runAgentEval(t, tc) })
	}
}

func runAgentEval(t *testing.T, tc agentEvalCase) {
	model := &stubModelGateway{}
	guard := &stubToolGuard{fn: func(in d.ToolGuardInput) (*d.ToolGuardDecision, error) {
		if tc.GuardConfidence == nil {
			t.Fatal("unexpected model authorization", in.ToolKey)
		}
		return &d.ToolGuardDecision{Verdict: "approve", Confidence: *tc.GuardConfidence}, nil
	}}
	s, repo, exec, lease, _, _ := setupApprovalTestScheduler(t, tc.Mode, model, guard)
	repo.run.Instruction = tc.Instruction
	gov := s.govRepo.(*memGovRepo)
	validator := infra.NewToolExecutor(gov)
	for _, tool := range validator.BuiltinTools() {
		for versionID, version := range gov.versions {
			if gov.tools[version.ToolID].ToolKey == tool.ToolKey {
				version.InputSchema = tool.InputSchema
				gov.versions[versionID] = version
			}
		}
	}
	s.tools = evalExecutor{exec, validator}
	exec.fn = func(_ context.Context, in d.ToolCallInput) (*d.ToolCallOutput, error) {
		if in.TenantID != repo.run.TenantID || in.OwnerUserID != repo.run.OwnerUserID || in.RunID != repo.run.ID || in.NodeID != repo.node.ID || in.ExecutionKey == "" {
			t.Fatal("execution scope mismatch")
		}
		if tc.ToolFailure != "" {
			return &d.ToolCallOutput{ErrorCode: &tc.ToolFailure}, nil
		}
		return &d.ToolCallOutput{Success: true, ResultText: string(tc.ToolResult), ResultHash: HashString(string(tc.ToolResult))}, nil
	}
	model.reply = func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
		if call > len(tc.Turns) || !strings.Contains(in.UserInstruction, tc.Instruction) {
			t.Fatal("unexpected model call or lost instruction", call)
		}
		turn := tc.Turns[call-1]
		var history strings.Builder
		for _, msg := range in.StepMessages {
			history.WriteString(msg.Content)
		}
		if !strings.Contains(history.String(), turn.Requires) {
			t.Fatal("missing observation or corrective feedback", call, turn.Requires)
		}
		if turn.Tool == "" {
			return &d.ModelGenerateOutput{FinalText: &turn.Text}, nil
		}
		var version string
		for _, tool := range in.Tools {
			if tool.ToolKey == turn.Tool {
				version = tool.CurrentVersionID
			}
		}
		return &d.ModelGenerateOutput{ToolCalls: []d.ToolCall{{ToolKey: turn.Tool, ToolVersion: version, Arguments: turn.Args}}}, nil
	}
	if err := s.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatal(err)
	}
	if model.calls != len(tc.Turns) || string(repo.node.Status) != tc.Status || (tc.Error != "" && (repo.node.ErrorCode == nil || *repo.node.ErrorCode != tc.Error)) {
		t.Fatalf("calls=%d node=%s expected=%s", model.calls, repo.node.Status, tc.Status)
	}
	if tc.GuardConfidence != nil && len(guard.calls) != 1 {
		t.Fatal("missing guard")
	}
	if tc.ExpectedTool == "" {
		if len(exec.executed) != 0 {
			t.Fatal("unexpected side effect")
		}
	} else {
		if len(exec.executed) != 1 || exec.executed[0].ToolKey != tc.ExpectedTool {
			t.Fatal("wrong tool or dispatch count", len(exec.executed))
		}
		var args map[string]any
		if json.Unmarshal(exec.executed[0].Arguments, &args) != nil || !reflect.DeepEqual(args, tc.ExpectedArgs) {
			t.Fatal("tool arguments differ from reference")
		}
	}
	if tc.ApprovalTool != "" {
		if len(repo.approvals) != 1 || repo.approvals[0].ToolKey != tc.ApprovalTool || len(repo.executions) != 1 || repo.executions[0].Status != d.ExecutionStatusPrepared ||
			repo.approvals[0].ArgumentsHash != HashString(string(tc.Turns[len(tc.Turns)-1].Args)) {
			t.Fatal("missing or unbound approval")
		}
	} else if len(repo.approvals) != 0 {
		t.Fatal("unexpected approval")
	}
	if tc.Status != "succeeded" {
		if len(repo.artifacts) != 0 {
			t.Fatal("published an unconfirmed result")
		}
		return
	}
	if len(tc.RequiredFacts) == 0 || len(repo.artifacts) != 1 || repo.artifacts[0].TextContent == nil {
		t.Fatal("missing deliverable or reference facts")
	}
	artifact := repo.artifacts[0]
	if artifact.ContentHash != HashString(*artifact.TextContent) || artifact.RunID != repo.run.ID || artifact.NodeID != repo.node.ID {
		t.Fatal("unbound deliverable")
	}
	for _, fact := range tc.RequiredFacts {
		if !strings.Contains(*artifact.TextContent, fact) {
			t.Error("missing reference fact", fact)
		}
	}
}
