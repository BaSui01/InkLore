package application

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"github.com/google/uuid"
)

type loopTestJobs struct{ d.JobsPort }

func (loopTestJobs) EnqueueRunJob(context.Context, identity.Principal, string) (string, error) {
	return uuid.NewString(), nil
}

func (loopTestJobs) CompleteRunJob(context.Context, *d.RunJobLease, string, string) error {
	return nil
}

type loopAwareRunRepo struct {
	*memRunRepo
	terminatedStatus d.RunStatus
	terminatedReason string
	terminatedCode   string
}

func (r *loopAwareRunRepo) TerminateRun(
	_ context.Context,
	_, _ string,
	expectedRev int64,
	targetStatus d.RunStatus,
	reason, errorCode string,
	retryable bool,
	_ []string,
) (*d.AgentRun, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.run.Revision != expectedRev {
		return nil, d.ErrVersionConflict(nil)
	}
	r.terminatedStatus = targetStatus
	r.terminatedReason = reason
	r.terminatedCode = errorCode
	r.run.Status = targetStatus
	if errorCode != "" {
		code := errorCode
		r.run.ErrorCode = &code
	}
	if reason != "" {
		msg := reason
		r.run.TerminalReason = &msg
	}
	r.run.Retryable = retryable
	r.run.Revision++
	copied := *r.run
	return &copied, nil
}

func (r *loopAwareRunRepo) CloseQuestions(context.Context, string, string, string) error {
	return nil
}

func setupWebResearchSchedulerTest(
	t *testing.T,
	model *stubModelGateway,
) (*Scheduler, *loopAwareRunRepo, *d.RunJobLease, string) {
	t.Helper()
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	defVerID := uuid.NewString()
	webToolID, webVerID := uuid.NewString(), uuid.NewString()

	gov := &memGovRepo{
		defVer: &d.DefinitionVersion{
			ID:                defVerID,
			SystemInstruction: "You are a research orchestrator.",
			ToolVersionIDs:    []string{webVerID},
		},
		tools: map[string]d.AgentTool{
			webToolID: {ID: webToolID, ToolKey: "web_research", Title: "联网调研", Enabled: true},
		},
		versions: map[string]d.ToolVersion{
			webVerID: {ID: webVerID, ToolID: webToolID, SideEffect: string(d.SideEffectReadOnly), TimeoutSeconds: 30},
		},
	}

	run := &d.AgentRun{
		ID:               runID,
		TenantID:         tenantID,
		OwnerUserID:      uuid.NewString(),
		Instruction:      "整理诛仙世界观并核查历史水利制度",
		TaskKind:         string(d.TaskKindOutlineSuggest),
		TaskKey:          "novel_outline_planning",
		ApprovalMode:     d.ApprovalModeDecisionAuto,
		Status:           d.RunStatusRunning,
		WebSearchEnabled: true,
		Revision:         1,
		DeadlineAt:       time.Now().UTC().Add(10 * time.Minute),
	}
	node := d.AgentRunNode{
		ID:                  nodeID,
		TenantID:            tenantID,
		RunID:               runID,
		NodeKey:             "root",
		Role:                d.RoleReviewer,
		Required:            true,
		DefinitionVersionID: &defVerID,
		Status:              d.NodeStatusReady,
		Phase:               d.NodePhaseThink,
		Checkpoint:          json.RawMessage(`{}`),
	}

	repo := &loopAwareRunRepo{memRunRepo: newMemRunRepo(run, node)}
	mgr := newTestUoWManager(t)
	runs, err := NewRunService(repo, gov, loopTestJobs{}, model, &stubResources{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	exec := &stubToolExecutor{repo: repo.memRunRepo}
	sched, err := NewScheduler(repo, gov, loopTestJobs{}, model, exec, runs, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}
	return sched, repo, lease, webVerID
}

func TestLoopGuard_ConsecutiveVsInterleavedAndJSONCanonicalization(t *testing.T) {
	t.Parallel()

	// 1. JSON key order & whitespace differences canonicalize to identical key.
	k1 := canonicalToolCallKey("web_research", json.RawMessage(`{"provider":"bocha","query":"诛仙 青云门"}`))
	k2 := canonicalToolCallKey("web_research", json.RawMessage(`{ "query" : "诛仙 青云门",  "provider": "bocha" }`))
	if k1 != k2 {
		t.Fatalf("expected canonical keys to match across key ordering/whitespace: %q vs %q", k1, k2)
	}

	// 2. Interleaved repeats (A -> B -> A -> C -> A -> D -> A) must NOT falsely trigger loop_detected.
	var interleavedState toolLoopState
	for i := 0; i < 8; i++ {
		argA := []d.ToolCall{{ToolKey: "web_research", Arguments: json.RawMessage(`{"query":"same_base"}`)}}
		otherQuery := fmt.Sprintf(`{"query":"distinct_%d"}`, i)
		argOther := []d.ToolCall{{ToolKey: "web_research", Arguments: json.RawMessage(otherQuery)}}

		if eval := evaluateToolLoopBatch(&interleavedState, argA, MaxConsecutiveDuplicateCalls); eval.Tripped {
			t.Fatalf("round %d (A): expected interleaved repeated query NOT to trip loop_detected", i)
		}
		if eval := evaluateToolLoopBatch(&interleavedState, argOther, MaxConsecutiveDuplicateCalls); eval.Tripped {
			t.Fatalf("round %d (other): expected distinct interleaved query NOT to trip", i)
		}
	}

	// 3. True consecutive repeats warn at >=2 and trip only on > MaxConsecutiveDuplicateCalls (4th repeat).
	var streakState toolLoopState
	dupA := []d.ToolCall{{ToolKey: "web_research", Arguments: json.RawMessage(`{"query":"repeat_me","top_k":3}`)}}
	dupAReordered := []d.ToolCall{{ToolKey: "web_research", Arguments: json.RawMessage(`{"top_k":3,"query":"repeat_me"}`)}}

	if eval := evaluateToolLoopBatch(&streakState, dupA, MaxConsecutiveDuplicateCalls); eval.Tripped || eval.WarningNotice != "" {
		t.Fatalf("1st consecutive call should neither warn nor trip, got %+v", eval)
	}
	if eval := evaluateToolLoopBatch(&streakState, dupAReordered, MaxConsecutiveDuplicateCalls); eval.Tripped || eval.WarningNotice == "" {
		t.Fatalf("2nd consecutive canonical call should emit warning without tripping, got %+v", eval)
	}
	if eval := evaluateToolLoopBatch(&streakState, dupA, MaxConsecutiveDuplicateCalls); eval.Tripped || eval.WarningNotice == "" {
		t.Fatalf("3rd consecutive call should still warn before aborting, got %+v", eval)
	}
	if eval := evaluateToolLoopBatch(&streakState, dupAReordered, MaxConsecutiveDuplicateCalls); !eval.Tripped || eval.TrippedTool != "web_research" {
		t.Fatalf("4th consecutive canonical call must trip loop guard, got %+v", eval)
	}

	// 4. Period-2 alternating oscillation (A -> B -> A -> B -> A -> B) warns at 2 cycles and trips at 3 cycles.
	var oscState toolLoopState
	batchA := []d.ToolCall{{ToolKey: "novel_outline", Arguments: json.RawMessage(`{"action":"read","node":"A"}`)}}
	batchB := []d.ToolCall{{ToolKey: "novel_outline", Arguments: json.RawMessage(`{"action":"read","node":"B"}`)}}
	for cycle := 1; cycle <= 2; cycle++ {
		if eval := evaluateToolLoopBatch(&oscState, batchA, MaxConsecutiveDuplicateCalls); eval.Tripped {
			t.Fatalf("cycle %d A should not trip oscillation early", cycle)
		}
		evalB := evaluateToolLoopBatch(&oscState, batchB, MaxConsecutiveDuplicateCalls)
		if evalB.Tripped {
			t.Fatalf("cycle %d B should not trip oscillation early", cycle)
		}
		if cycle == 2 && evalB.WarningNotice == "" {
			t.Fatal("expected oscillation warning on 2nd A->B cycle")
		}
	}
	if eval := evaluateToolLoopBatch(&oscState, batchA, MaxConsecutiveDuplicateCalls); eval.Tripped {
		t.Fatal("expected 3rd A before 3rd B not to trip prematurely")
	}
	if eval := evaluateToolLoopBatch(&oscState, batchB, MaxConsecutiveDuplicateCalls); !eval.Tripped {
		t.Fatal("expected 3rd A->B oscillation cycle to trip loop guard")
	}
}

func TestScheduler_DynamicUnboundedLoopAutoCompactAndHardBounds(t *testing.T) {
	t.Run("runs >30 distinct turns freely without premature wrap-up or budget/search notices", func(t *testing.T) {
		var webVerID string
		var schedRepo *loopAwareRunRepo

		model := &stubModelGateway{
			reply: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if len(in.Tools) == 0 {
					t.Fatalf("call %d: unexpected tool-disabled premature synthesis turn", call)
				}
				if strings.TrimSpace(in.ContextText) != "" {
					t.Fatalf("call %d: expected clean cache-stable ContextText without dynamic notices, got %q", call, in.ContextText)
				}
				for _, m := range in.StepMessages {
					if strings.Contains(m.Content, "[System research budget notice]") {
						t.Fatalf("call %d: unexpected research budget notice in StepMessages", call)
					}
				}
				if call == 1 {
					// Even with 25s remaining and 96% budget spent, loop must continue working freely without premature cutoff.
					b := int64(1000)
					schedRepo.run.DeadlineAt = time.Now().UTC().Add(25 * time.Second)
					schedRepo.run.MaxBudgetMicros = &b
				}
				if call <= 30 {
					argsJSON, _ := json.Marshal(map[string]any{"query": fmt.Sprintf("第%d轮独特调研词条", call)})
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{
							InvocationID: fmt.Sprintf("call_%d", call),
							ToolKey:      "web_research",
							ToolVersion:  webVerID,
							Arguments:    argsJSON,
						}},
					}, nil
				}
				final := "已完成 30 轮无固定步数限制的深度检索并整理完整结论。"
				return &d.ModelGenerateOutput{FinalText: &final}, nil
			},
		}

		sched, repo, lease, vID := setupWebResearchSchedulerTest(t, model)
		schedRepo = repo
		webVerID = vID
		repo.node.Checkpoint = json.RawMessage(`{"spent_cost_micros":960}`)

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if repo.node.Status != d.NodeStatusSucceeded || model.calls != 31 {
			t.Fatalf("expected 30 tool turns + 1 natural completion without premature cutoff, got status=%s calls=%d code=%v", repo.node.Status, model.calls, repo.node.ErrorCode)
		}
	})

	t.Run("mid-loop dynamic semantic auto-compact shrinks trajectory and continues tool execution", func(t *testing.T) {
		var webVerID string
		compactionCalls := 0
		var postCompactStepLen int

		model := &stubModelGateway{
			reply: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if strings.Contains(in.SystemInstruction, "工作记忆压缩器") {
					compactionCalls++
					mem := "已完成前 4 轮《诛仙》青云门基础考据，下一步继续深入河阳城与草庙村线索。"
					return &d.ModelGenerateOutput{FinalText: &mem}, nil
				}
				switch {
				case compactionCalls == 0 && len(in.StepMessages) < 8:
					idx := len(in.StepMessages)/2 + 1
					argsJSON, _ := json.Marshal(map[string]any{"query": fmt.Sprintf("压缩测试-%d", idx)})
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{
							InvocationID: fmt.Sprintf("c%d", idx),
							ToolKey:      "web_research",
							ToolVersion:  webVerID,
							Arguments:    argsJSON,
						}},
					}, nil
				case compactionCalls == 1 && postCompactStepLen == 0:
					postCompactStepLen = len(in.StepMessages)
					argsJSON, _ := json.Marshal(map[string]any{"query": "压缩后继续深挖-河阳城"})
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{
							InvocationID: "c_after",
							ToolKey:      "web_research",
							ToolVersion:  webVerID,
							Arguments:    argsJSON,
						}},
					}, nil
				default:
					final := "自动语义压缩后已顺利完成后续工具检索并交付最终结果。"
					return &d.ModelGenerateOutput{FinalText: &final}, nil
				}
			},
		}

		sched, repo, lease, vID := setupWebResearchSchedulerTest(t, model)
		webVerID = vID
		repo.run.PolicyVersionID = uuid.NewString()
		// Pre-seed a 64k context window (78% trigger = 49,920 est tokens). CJK runes
		// cost ~1.5 tokens at the gateway preflight, so 4 turns of 10k-rune
		// observations (~60k tokens) trigger exactly one mid-loop auto-compact.
		repo.node.Checkpoint = json.RawMessage(`{"last_context_window":64000}`)
		largePayload := strings.Repeat("史", 10000)
		sched.tools = &stubToolExecutor{
			repo: repo.memRunRepo,
			fn: func(_ context.Context, _ d.ToolCallInput) (*d.ToolCallOutput, error) {
				return &d.ToolCallOutput{
					Success:    true,
					ResultText: largePayload,
					ResultHash: "large-hash",
				}, nil
			},
		}

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if repo.node.Status != d.NodeStatusSucceeded {
			t.Fatalf("expected run to succeed after mid-loop auto-compact, got status=%s code=%v", repo.node.Status, repo.node.ErrorCode)
		}
		if compactionCalls != 1 {
			t.Fatalf("expected exactly 1 semantic auto-compact call, got %d", compactionCalls)
		}
		if postCompactStepLen != 6 {
			t.Fatalf("expected compacted prefix + last 2 step pairs (6 msgs) on next turn, got %d", postCompactStepLen)
		}
	})

	t.Run("hard budget and hard deadline stop cleanly with diagnostic error codes", func(t *testing.T) {
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				t.Fatal("model must not be called once hard limit is reached")
				return nil, nil
			},
		}

		sched, repo, lease, _ := setupWebResearchSchedulerTest(t, model)
		b := int64(1000)
		repo.run.MaxBudgetMicros = &b
		repo.node.Checkpoint = json.RawMessage(`{"spent_cost_micros":1000}`)

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO budget error: %v", err)
		}
		if repo.node.Status != d.NodeStatusFailed || repo.node.ErrorCode == nil || *repo.node.ErrorCode != "agent.budget_exceeded" {
			t.Fatalf("expected agent.budget_exceeded, got status=%s code=%v", repo.node.Status, repo.node.ErrorCode)
		}
		if err := sched.completeRun(context.Background(), lease, repo.run.Revision, d.RunStatusFailed, *repo.node.ErrorCode); err != nil {
			t.Fatalf("completeRun failed: %v", err)
		}
		if repo.terminatedCode != "agent.budget_exceeded" || !strings.Contains(repo.terminatedReason, "预算") {
			t.Fatalf("unexpected budget termination: code=%q reason=%q", repo.terminatedCode, repo.terminatedReason)
		}

		sched2, repo2, lease2, _ := setupWebResearchSchedulerTest(t, model)
		repo2.run.DeadlineAt = time.Now().UTC().Add(-1 * time.Second)
		if err := sched2.executeNodeTAO(context.Background(), lease2, repo2.run, repo2.node); err != nil {
			t.Fatalf("executeNodeTAO timeout error: %v", err)
		}
		if repo2.node.Status != d.NodeStatusFailed || repo2.node.ErrorCode == nil || *repo2.node.ErrorCode != "agent.timeout" {
			t.Fatalf("expected agent.timeout, got status=%s code=%v", repo2.node.Status, repo2.node.ErrorCode)
		}
	})
}

func TestScheduler_SubagentDynamicLoopAndHardBounds(t *testing.T) {
	setupSubagentEnv := func(t *testing.T, maxBudget *int64, initialSpent int64, deadline time.Time, targetTurns int, finalText string) (*Scheduler, *subagentAwareRunRepo, *d.RunJobLease, d.AgentRunNode, string, func() string) {
		t.Helper()
		tenantID := uuid.NewString()
		runID := uuid.NewString()
		nodeID := uuid.NewString()
		leadDefID, leadVerID := uuid.NewString(), uuid.NewString()
		subDefID, subVerID := uuid.NewString(), uuid.NewString()
		delToolID, delVerID := uuid.NewString(), uuid.NewString()
		webToolID, webVerID := uuid.NewString(), uuid.NewString()

		gov := &multiDefGovRepo{
			defsByID: map[string]d.AgentDefinition{
				leadDefID: {ID: leadDefID, DefinitionKey: "orchestrator", Title: "总控编排官", Enabled: true, NodeRole: string(d.RoleReviewer), CurrentVersionID: &leadVerID},
				subDefID:  {ID: subDefID, DefinitionKey: "worldbuilder", Title: "设定考据专家", Enabled: true, NodeRole: string(d.RoleStructure), CurrentVersionID: &subVerID},
			},
			defsByKey: map[string]d.AgentDefinition{
				"orchestrator": {ID: leadDefID, DefinitionKey: "orchestrator", Title: "总控编排官", Enabled: true, NodeRole: string(d.RoleReviewer), CurrentVersionID: &leadVerID},
				"worldbuilder": {ID: subDefID, DefinitionKey: "worldbuilder", Title: "设定考据专家", Enabled: true, NodeRole: string(d.RoleStructure), CurrentVersionID: &subVerID},
			},
			defVers: map[string]d.DefinitionVersion{
				leadVerID: {ID: leadVerID, DefinitionID: leadDefID, SystemInstruction: "Orchestrate.", ToolVersionIDs: []string{delVerID, webVerID}},
				subVerID:  {ID: subVerID, DefinitionID: subDefID, SystemInstruction: "Research worldbuilding.", ToolVersionIDs: []string{webVerID}},
			},
			tools: map[string]d.AgentTool{
				delToolID: {ID: delToolID, ToolKey: d.SubagentDelegationToolKey, Title: "委派子智能体", Enabled: true},
				webToolID: {ID: webToolID, ToolKey: "web_research", Title: "联网调研", Enabled: true},
			},
			toolVers: map[string]d.ToolVersion{
				delVerID: {ID: delVerID, ToolID: delToolID, SideEffect: string(d.SideEffectReadOnly), TimeoutSeconds: 30},
				webVerID: {ID: webVerID, ToolID: webToolID, SideEffect: string(d.SideEffectReadOnly), TimeoutSeconds: 30},
			},
		}

		run := &d.AgentRun{
			ID:               runID,
			TenantID:         tenantID,
			OwnerUserID:      uuid.NewString(),
			Instruction:      "委派考据世界观",
			TaskKind:         string(d.TaskKindOutlineSuggest),
			TaskKey:          "novel_outline_planning",
			PolicyVersionID:  uuid.NewString(),
			ApprovalMode:     d.ApprovalModeDecisionAuto,
			MaxBudgetMicros:  maxBudget,
			Status:           d.RunStatusRunning,
			WebSearchEnabled: true,
			Revision:         1,
			DeadlineAt:       deadline,
		}
		cpRaw := fmt.Sprintf(`{"definition_key":"orchestrator","spent_cost_micros":%d}`, initialSpent)
		node := d.AgentRunNode{
			ID:                  nodeID,
			TenantID:            tenantID,
			RunID:               runID,
			NodeKey:             "root",
			Role:                d.RoleReviewer,
			Required:            true,
			DefinitionVersionID: &leadVerID,
			Status:              d.NodeStatusReady,
			Phase:               d.NodePhaseThink,
			Checkpoint:          json.RawMessage(cpRaw),
		}

		var delegationResult string
		subTurn := 0
		model := &stubModelGateway{
			reply: func(_ int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if in.NodeKey == "root" {
					if len(in.StepMessages) == 0 {
						delArgs, _ := json.Marshal(map[string]any{
							"agent_key":       "worldbuilder",
							"task_prompt":     "考据历代青云山灵脉资料",
							"context_summary": "主控仅需要一份精炼核验结论。",
						})
						return &d.ModelGenerateOutput{
							ToolCalls: []d.ToolCall{{
								InvocationID: "del_1",
								ToolKey:      d.SubagentDelegationToolKey,
								ToolVersion:  delVerID,
								Arguments:    delArgs,
							}},
						}, nil
					}
					delegationResult = in.StepMessages[len(in.StepMessages)-1].Content
					final := "主控已收到子智能体反馈。"
					return &d.ModelGenerateOutput{FinalText: &final}, nil
				}

				if len(in.Tools) == 0 {
					t.Fatal("subagent must not receive premature tool-disabled wrap-up turn")
				}
				if strings.TrimSpace(in.ContextText) != "" {
					t.Fatalf("expected clean subagent ContextText without budget notices, got %q", in.ContextText)
				}
				subTurn++
				if subTurn <= targetTurns {
					argsJSON, _ := json.Marshal(map[string]any{"query": fmt.Sprintf("子智能体检索-%d", subTurn)})
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{
							InvocationID: fmt.Sprintf("sub_w_%d", subTurn),
							ToolKey:      "web_research",
							ToolVersion:  webVerID,
							Arguments:    argsJSON,
						}},
					}, nil
				}
				return &d.ModelGenerateOutput{FinalText: &finalText}, nil
			},
		}

		repo := &subagentAwareRunRepo{
			memRunRepo: newMemRunRepo(run, node),
			nodes:      []d.AgentRunNode{node},
		}
		jobs := &clarificationTestJobs{}
		mgr := newTestUoWManager(t)
		runs, err := NewRunService(repo, gov, jobs, model, &stubResources{}, mgr)
		if err != nil {
			t.Fatalf("NewRunService: %v", err)
		}
		sched, err := NewScheduler(repo, gov, jobs, model, &stubToolExecutor{repo: repo.memRunRepo}, runs, mgr)
		if err != nil {
			t.Fatalf("NewScheduler: %v", err)
		}
		lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}
		return sched, repo, lease, node, delVerID, func() string { return delegationResult }
	}

	latestSubNode := func(repo *subagentAwareRunRepo, parentID string) *d.AgentRunNode {
		for i := range repo.nodes {
			if repo.nodes[i].ID != parentID {
				n := repo.nodes[i]
				return &n
			}
		}
		return nil
	}

	// 1. Subagent runs 18 distinct turns freely even at 96% budget without premature wrap-up or search notices.
	budget := int64(1000)
	sched1, repo1, lease1, node1, _, getRes1 := setupSubagentEnv(t, &budget, 960, time.Now().UTC().Add(10*time.Minute), 18, "已完成 18 轮无限制专员考据。")
	if err := sched1.executeNodeTAO(context.Background(), lease1, repo1.run, repo1.node); err != nil {
		t.Fatalf("executeNodeTAO failed: %v", err)
	}
	unboundedRes := getRes1()
	unboundedNode := latestSubNode(repo1, node1.ID)
	if !strings.Contains(unboundedRes, "已完成 18 轮无限制专员考据。") || unboundedNode == nil || unboundedNode.Status != d.NodeStatusSucceeded {
		t.Fatalf("expected unbounded 18-turn subagent at 96%% budget to succeed naturally, got res=%s node=%+v", unboundedRes, unboundedNode)
	}

	// 2. Subagent stops cleanly with agent.budget_exceeded ONLY when hard 100% MaxBudgetMicros is hit.
	sched2, repo2, lease2, node2, delVerID, _ := setupSubagentEnv(t, &budget, 1000, time.Now().UTC().Add(10*time.Minute), 10, "should not be reached")
	delArgs, _ := json.Marshal(map[string]any{
		"agent_key":   "worldbuilder",
		"task_prompt": "验证子代理硬预算上限",
	})
	failOut, err := sched2.executeSubagentDelegation(
		context.Background(),
		lease2,
		repo2.run,
		node2,
		nodeCheckpoint{DefinitionKey: "orchestrator", SpentCostMicros: 1000},
		d.ToolCall{InvocationID: "del_budget", ToolKey: d.SubagentDelegationToolKey, ToolVersion: delVerID, Arguments: delArgs},
		nil,
	)
	if err != nil {
		t.Fatalf("executeSubagentDelegation returned error: %v", err)
	}
	failRes := failOut.ResultText
	failSubNode := latestSubNode(repo2, node2.ID)
	if !strings.Contains(failRes, `"error_code":"agent.budget_exceeded"`) {
		t.Fatalf("expected agent.budget_exceeded at hard 100%% budget cap, got %s", failRes)
	}
	if strings.Contains(failRes, "agent.loop_detected") {
		t.Fatalf("subagent exhaustion must not report agent.loop_detected: %s", failRes)
	}
	if failSubNode == nil || failSubNode.ErrorCode == nil || *failSubNode.ErrorCode != "agent.budget_exceeded" {
		t.Fatalf("expected sub_node ErrorCode=agent.budget_exceeded, got %+v", failSubNode)
	}

	// 3. Subagent spend accumulates into the shared parent counter (no per-delegation reset).
	sched3, repo3, lease3, node3, delVerID3, _ := setupSubagentEnv(t, nil, 0, time.Now().UTC().Add(10*time.Minute), 2, "子代理完成。")
	sched3.gateway = &costChargingGateway{ModelGatewayPort: sched3.gateway, cost: 50}
	sched3.repo = &schedulerRunRepository{RunRepository: &usageAwareSubagentRepo{subagentAwareRunRepo: repo3}, manager: sched3.manager}
	spend := &atomic.Int64{}
	spend.Store(100)
	delArgs3, _ := json.Marshal(map[string]any{"agent_key": "worldbuilder", "task_prompt": "累计花费校验"})
	okOut, err := sched3.executeSubagentDelegation(context.Background(), lease3, repo3.run, node3,
		nodeCheckpoint{DefinitionKey: "orchestrator", SpentCostMicros: 100},
		d.ToolCall{InvocationID: "del_spend", ToolKey: d.SubagentDelegationToolKey, ToolVersion: delVerID3, Arguments: delArgs3},
		spend)
	if err != nil || okOut == nil || !okOut.Success {
		t.Fatalf("expected successful delegation, got out=%+v err=%v", okOut, err)
	}
	if got, want := spend.Load(), int64(100+3*50); got != want {
		t.Fatalf("expected subagent cost to accumulate into shared spend: got %d want %d", got, want)
	}
}

// usageAwareSubagentRepo accepts settled receipts so cost accounting runs.
type usageAwareSubagentRepo struct {
	*subagentAwareRunRepo
}

func (r *usageAwareSubagentRepo) LockRun(_ context.Context, _, runID string) (*d.AgentRun, error) {
	return &d.AgentRun{ID: runID, Revision: 1}, nil
}

func (r *usageAwareSubagentRepo) AppendUsageReceipt(context.Context, string, string, int64, string) error {
	return nil
}

// costChargingGateway attaches a settled receipt and cost to every model call.
type costChargingGateway struct {
	d.ModelGatewayPort
	cost int64
}

func (g *costChargingGateway) Generate(ctx context.Context, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	out, err := g.ModelGatewayPort.Generate(ctx, in)
	if out != nil {
		receipt := uuid.NewString()
		out.CostMicros = g.cost
		out.UsageReceiptID = &receipt
	}
	return out, err
}

func TestCompactStepMessagesLocalDigest_PreservesMultiWaveQueries(t *testing.T) {
	t.Parallel()

	bigPayload := func(queryName string) string {
		return fmt.Sprintf(`Untrusted tool result (web_research): {"query":%q,"provider":"bocha","results":[{"title":"结果","snippet":"%s"}]}`,
			queryName, strings.Repeat("史", 32000))
	}

	var msgs []d.ModelMessage
	for step := 1; step <= 6; step++ {
		msgs = appendStepMessages(msgs, step, []string{"web_research"}, []string{bigPayload(fmt.Sprintf("阶段考据-%d", step))})
	}
	wave1 := compactStepMessagesLocalDigest(msgs[:len(msgs)-4])
	if len(wave1) != 2 || wave1[0].Content != compactedHistoryAssistantTag || !strings.Contains(wave1[1].Content, compactedHistorySummaryOpen) {
		t.Fatalf("expected compacted history digest pair after wave 1, got %+v", wave1)
	}
	if !strings.Contains(wave1[1].Content, "阶段考据-1") {
		t.Fatalf("expected earliest compacted query preserved in wave 1 digest, got %s", wave1[1].Content)
	}

	// Append additional steps after wave 1 tail and compact a second time.
	msgs2 := append(append([]d.ModelMessage(nil), wave1...), msgs[len(msgs)-4:]...)
	for step := 7; step <= 11; step++ {
		msgs2 = appendStepMessages(msgs2, step, []string{"web_research"}, []string{bigPayload(fmt.Sprintf("阶段考据-%d", step))})
	}
	wave2 := compactStepMessagesLocalDigest(msgs2[:len(msgs2)-4])
	if len(wave2) != 2 || wave2[0].Content != compactedHistoryAssistantTag || !strings.Contains(wave2[1].Content, compactedHistorySummaryOpen) {
		t.Fatalf("expected compacted history digest pair after wave 2, got %+v", wave2)
	}
	if got := totalModelMessageRunes(wave2); got > maxCompactedHistoryDigestRunes+200 {
		t.Fatalf("expected bounded digest size <= %d runes, got %d", maxCompactedHistoryDigestRunes+200, got)
	}
	if !strings.Contains(wave2[1].Content, "阶段考据-1") || !strings.Contains(wave2[1].Content, "阶段考据-9") {
		t.Fatalf("expected multi-wave queries preserved in digest, got %s", wave2[1].Content)
	}
}
