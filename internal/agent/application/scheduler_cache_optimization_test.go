package application

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"github.com/google/uuid"
)

type spyContextCompiler struct {
	calls     int
	inputs    []d.ContextCompileInput
	buildText func(call int, in d.ContextCompileInput) string
}

func (c *spyContextCompiler) CompileRunContext(_ context.Context, in d.ContextCompileInput) (*d.ContextCompileResult, error) {
	c.calls++
	c.inputs = append(c.inputs, in)
	txt := "compiled-workspace-v1"
	if c.buildText != nil {
		txt = c.buildText(c.calls, in)
	}
	return &d.ContextCompileResult{
		ContextText: txt,
		Assembly:    json.RawMessage(`{"layers":["chapter"]}`),
	}, nil
}

type clarificationResumeRepo struct {
	*clarificationTestRepo
}

func (r *clarificationResumeRepo) GetQuestion(_ context.Context, _, _, questionID string) (*d.Question, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, q := range r.questions {
		if q.ID == questionID {
			copied := *q
			return &copied, nil
		}
	}
	return nil, d.ErrNotFound()
}

func (r *clarificationResumeRepo) GetNodeByID(_ context.Context, _, _, nodeID string) (*d.AgentRunNode, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.node.ID == nodeID {
		copied := r.node
		return &copied, nil
	}
	return nil, d.ErrNotFound()
}

func (r *clarificationResumeRepo) AnswerQuestion(_ context.Context, q *d.Question, expectedRev int64, answer json.RawMessage, answerHash, _ string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now().UTC()
	for _, stored := range r.questions {
		if stored.ID == q.ID {
			if stored.Revision != expectedRev {
				return d.ErrVersionConflict(nil)
			}
			stored.Revision++
			stored.Status = "answered"
			stored.Answer = append([]byte(nil), answer...)
			stored.AnswerHash = &answerHash
			stored.AnsweredAt = &now
			*q = *stored
			return nil
		}
	}
	return d.ErrNotFound()
}

func (r *clarificationResumeRepo) ResumeQuestionNode(_ context.Context, _, nodeID string, expectedRev int64, checkpoint json.RawMessage) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.node.ID != nodeID || r.node.Revision != expectedRev {
		return d.ErrVersionConflict(nil)
	}
	r.node.Checkpoint = append([]byte(nil), checkpoint...)
	r.node.Status = d.NodeStatusReady
	r.node.Phase = d.NodePhaseThink
	r.node.Revision++
	return nil
}

type clarificationResumeJobs struct {
	*clarificationTestJobs
	woken bool
}

func (j *clarificationResumeJobs) LockRunJobCommand(context.Context, string, string) error {
	return nil
}

func (j *clarificationResumeJobs) WakeRunJob(context.Context, string, string) error {
	j.woken = true
	return nil
}

func TestScheduler_FreezesCompiledContextAcrossClarificationResume(t *testing.T) {
	novelID := uuid.NewString()
	var askVer string
	var capturedInputs []d.ModelGenerateInput
	model := &stubModelGateway{
		reply: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			capturedInputs = append(capturedInputs, in)
			if call == 1 {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{
							InvocationID: "ask_1",
							ToolKey:      d.ClarificationToolKey,
							ToolVersion:  askVer,
							Arguments: json.RawMessage(`{
								"title_key": "确认章节基调",
								"help_key": "选择扩写风格",
								"context_summary": "需要确认下一轮推进方向",
								"response_schema": {"type": "string", "enum": ["严谨实证", "烟火日常"]},
								"options": [{"value": "严谨实证", "label_key": "严谨实证"}, {"value": "烟火日常", "label_key": "烟火日常"}]
							}`),
						},
					},
				}, nil
			}
			final := "已按作者确认的方向完成整理。"
			return &d.ModelGenerateOutput{
				FinalText: &final,
			}, nil
		},
	}

	sched, baseRepo, baseJobs, lease, aVer, _ := setupClarificationTestScheduler(t, model)
	askVer = aVer
	srcRev := int64(1)
	srcHash := HashString(baseRepo.run.Instruction)
	baseRepo.run.NovelID = &novelID
	baseRepo.run.SourceRevision = &srcRev
	baseRepo.run.SourceHash = &srcHash

	resumeRepo := &clarificationResumeRepo{clarificationTestRepo: baseRepo}
	resumeJobs := &clarificationResumeJobs{clarificationTestJobs: baseJobs}
	runs, err := NewRunService(resumeRepo, sched.govRepo, resumeJobs, model, &stubResources{}, sched.manager)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	sched.repo = resumeRepo
	sched.jobs = resumeJobs
	sched.runs = runs

	compiler := &spyContextCompiler{
		buildText: func(call int, _ d.ContextCompileInput) string {
			return strings.Join([]string{"<workspace_context>", "snapshot_call=" + string(rune('0'+call)), "</workspace_context>"}, "\n")
		},
	}
	sched.SetContextCompiler(compiler)

	err = sched.executeNodeTAO(context.Background(), lease, baseRepo.run, baseRepo.node)
	if !errors.Is(err, errQuestionSuspended) {
		t.Fatalf("expected errQuestionSuspended on first pass, got %v", err)
	}
	if !baseJobs.suspended || len(baseRepo.questions) != 1 {
		t.Fatalf("expected question persisted and job suspended")
	}
	if compiler.calls != 1 {
		t.Fatalf("expected 1 context compilation before suspend, got %d", compiler.calls)
	}

	var suspendedCP nodeCheckpoint
	if uErr := json.Unmarshal(baseRepo.node.Checkpoint, &suspendedCP); uErr != nil {
		t.Fatalf("unmarshal suspended checkpoint: %v", uErr)
	}
	if suspendedCP.CompiledContext == "" {
		t.Fatalf("expected suspended checkpoint to persist frozen compiled_context")
	}
	// Pre-seed SucceededSubagents to verify AnswerQuestion resets it when clarification arrives.
	suspendedCP.SucceededSubagents = map[string]string{"outline_planner": "abc"}
	baseRepo.node.Checkpoint, _ = json.Marshal(suspendedCP)

	principal := identity.Principal{
		TenantID: baseRepo.run.TenantID,
		UserID:   baseRepo.run.OwnerUserID,
		Audience: "creator",
		Roles:    []string{"creator"},
	}
	_, committedErr, ansErr := runs.AnswerQuestion(context.Background(), principal, baseRepo.run.ID, baseRepo.questions[0].ID, d.QuestionAnswerInput{
		ExpectedRevision: baseRepo.questions[0].Revision,
		QuestionVersion:  1,
		Answer:           json.RawMessage(`"严谨实证"`),
	})
	if ansErr != nil || committedErr != nil {
		t.Fatalf("AnswerQuestion failed: committed=%v err=%v", committedErr, ansErr)
	}

	var resumedCP nodeCheckpoint
	if uErr := json.Unmarshal(baseRepo.node.Checkpoint, &resumedCP); uErr != nil {
		t.Fatalf("unmarshal resumed checkpoint: %v", uErr)
	}
	if len(resumedCP.SucceededSubagents) != 0 {
		t.Fatalf("expected SucceededSubagents cleared on AnswerQuestion, got %+v", resumedCP.SucceededSubagents)
	}

	// Simulate worker waking up and executing the resumed node
	if err := sched.executeNodeTAO(context.Background(), lease, baseRepo.run, baseRepo.node); err != nil {
		t.Fatalf("resumed executeNodeTAO failed: %v", err)
	}

	if compiler.calls != 1 {
		t.Fatalf("expected context compiler NOT to re-run on resume (want 1 call, got %d)", compiler.calls)
	}
	if len(capturedInputs) != 2 {
		t.Fatalf("expected 2 model calls across suspend/resume, got %d", len(capturedInputs))
	}
	if capturedInputs[0].UserInstruction != capturedInputs[1].UserInstruction {
		t.Fatalf("expected byte-identical UserInstruction prefix across resume:\nbefore: %q\nafter:  %q", capturedInputs[0].UserInstruction, capturedInputs[1].UserInstruction)
	}
	if strings.Contains(capturedInputs[1].ContextText, "Untrusted author clarifications") {
		t.Fatalf("expected clarification answer moved into StepMessages instead of mutating ContextText: %q", capturedInputs[1].ContextText)
	}
	if len(capturedInputs[1].StepMessages) < 2 || !strings.Contains(capturedInputs[1].StepMessages[len(capturedInputs[1].StepMessages)-1].Content, "严谨实证") {
		t.Fatalf("expected clarification answer appended chronologically to StepMessages, got %+v", capturedInputs[1].StepMessages)
	}
}

func TestAppendStepMessages_PureAppendOnlyAndLocalDigestFallback(t *testing.T) {
	chunk := strings.Repeat("x", 30000)
	var msgs []d.ModelMessage
	for step := 1; step <= 8; step++ {
		prev := msgs
		msgs = appendStepMessages(msgs, step, []string{"novel_outline"}, []string{chunk})
		if len(msgs) != step*2 {
			t.Fatalf("step %d: expected append-only without eviction (len=%d), got %d", step, step*2, len(msgs))
		}
		for i := range prev {
			if !reflect.DeepEqual(msgs[i], prev[i]) {
				t.Fatalf("expected prefix index %d byte-identical for Prompt Cache", i)
			}
		}
	}

	// Local digest fallback produces compact digest pair without losing history structure.
	older := msgs[:len(msgs)-autoCompactKeepTailPairs*2]
	digest := compactStepMessagesLocalDigest(older)
	if len(digest) != 2 || digest[0].Content != compactedHistoryAssistantTag || !strings.Contains(digest[1].Content, compactedHistorySummaryOpen) {
		t.Fatalf("unexpected local digest fallback pair: %+v", digest)
	}
}

func TestAppendStepMessages_MultiRoundWebSearchStaysAppendOnly(t *testing.T) {
	var msgs []d.ModelMessage
	for step := 1; step <= 12; step++ {
		obs := make([]string, 0, 4)
		for k := 0; k < 4; k++ {
			obs = append(obs, strings.Repeat("搜", 2400))
		}
		prev := msgs
		msgs = appendStepMessages(msgs, step, []string{"web_research", "web_research", "web_research", "web_research"}, obs)
		if len(msgs) != step*2 {
			t.Fatalf("step %d: expected zero head eviction (len=%d), got len=%d", step, step*2, len(msgs))
		}
		for i := range prev {
			if !reflect.DeepEqual(msgs[i], prev[i]) {
				t.Fatalf("step %d: expected prefix index %d byte-identical for Prompt Cache", step, i)
			}
		}
	}

	body := strings.Repeat("长", 20000)
	page, err := resultPage("result", body, 0, maxSingleToolObservationRunes-384)
	if err != nil {
		t.Fatal(err)
	}
	var head struct {
		Next    int    `json:"next_offset"`
		Content string `json:"content"`
	}
	if json.Unmarshal([]byte(page), &head) != nil || head.Next == 0 || len([]rune(page)) > maxSingleToolObservationRunes {
		t.Fatal("expected a bounded, valid JSON page")
	}
	next, err := resultPage("result", body, head.Next, maxSingleToolObservationRunes-384)
	if err != nil {
		t.Fatal(err)
	}
	var tail struct {
		Content string `json:"content"`
	}
	if json.Unmarshal([]byte(next), &tail) != nil || head.Content+tail.Content != body {
		t.Fatal("paged observation lost text")
	}
}

func TestScheduler_SubagentBudgetAndDuplicateDelegationGuard(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	novelID := uuid.NewString()
	leadDefID, leadVerID := uuid.NewString(), uuid.NewString()
	subDefID, subVerID := uuid.NewString(), uuid.NewString()
	delToolID, delVerID := uuid.NewString(), uuid.NewString()
	readToolID, readVerID := uuid.NewString(), uuid.NewString()

	gov := &multiDefGovRepo{
		defsByID: map[string]d.AgentDefinition{
			leadDefID: {ID: leadDefID, DefinitionKey: "orchestrator", Title: "总控编排官", Enabled: true, NodeRole: string(d.RoleReviewer), CurrentVersionID: &leadVerID},
			subDefID:  {ID: subDefID, DefinitionKey: "outline_planner", Title: "大纲与结构策划", Enabled: true, NodeRole: string(d.RoleStructure), CurrentVersionID: &subVerID},
		},
		defsByKey: map[string]d.AgentDefinition{
			"orchestrator":    {ID: leadDefID, DefinitionKey: "orchestrator", Title: "总控编排官", Enabled: true, NodeRole: string(d.RoleReviewer), CurrentVersionID: &leadVerID},
			"outline_planner": {ID: subDefID, DefinitionKey: "outline_planner", Title: "大纲与结构策划", Enabled: true, NodeRole: string(d.RoleStructure), CurrentVersionID: &subVerID},
		},
		defVers: map[string]d.DefinitionVersion{
			leadVerID: {ID: leadVerID, DefinitionID: leadDefID, SystemInstruction: "Orchestrate.", ToolVersionIDs: []string{delVerID, readVerID}},
			subVerID:  {ID: subVerID, DefinitionID: subDefID, SystemInstruction: "Plan outline.", ToolVersionIDs: []string{readVerID}},
		},
		tools: map[string]d.AgentTool{
			delToolID:  {ID: delToolID, ToolKey: d.SubagentDelegationToolKey, Title: "委派子智能体", Enabled: true},
			readToolID: {ID: readToolID, ToolKey: "novel_outline", Title: "读取大纲", Enabled: true},
		},
		toolVers: map[string]d.ToolVersion{
			delVerID:  {ID: delVerID, ToolID: delToolID, SideEffect: string(d.SideEffectReadOnly), TimeoutSeconds: 30},
			readVerID: {ID: readVerID, ToolID: readToolID, SideEffect: string(d.SideEffectReadOnly), TimeoutSeconds: 30},
		},
	}

	run := &d.AgentRun{
		ID:              runID,
		TenantID:        tenantID,
		OwnerUserID:     uuid.NewString(),
		NovelID:         &novelID,
		Instruction:     "整理大纲",
		TaskKind:        string(d.TaskKindOutlineSuggest),
		TaskKey:         "novel_outline_planning",
		PolicyVersionID: uuid.NewString(),
		ApprovalMode:    d.ApprovalModeDecisionAuto,
		Status:          d.RunStatusRunning,
		Revision:        1,
		DeadlineAt:      time.Now().UTC().Add(10 * time.Minute),
	}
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
		Checkpoint:          json.RawMessage(`{"definition_key":"orchestrator"}`),
	}

	node.Checkpoint, _ = json.Marshal(nodeCheckpoint{DefinitionKey: "orchestrator", Delegates: testDelegates(t, gov, tenantID, "orchestrator", nil)})
	longSummary := strings.Repeat("这是总控编排官整理的前置设定与章节摘要背景。", 10) // >= 120 runes
	dupArgsJSON, _ := json.Marshal(map[string]any{
		"agent_key":       "outline_planner",
		"task_prompt":     "检查总纲与第一章节点摘要",
		"context_summary": longSummary,
	})
	dupWhitespaceArgsJSON, _ := json.Marshal(map[string]any{
		"agent_key":       "outline_planner",
		"task_prompt":     "  检查总纲与第一章节点摘要 \n",
		"context_summary": longSummary,
	})
	distinctTaskArgsJSON, _ := json.Marshal(map[string]any{
		"agent_key":       "outline_planner",
		"task_prompt":     "补充第二章场次与伏笔节奏",
		"context_summary": "简短摘要",
	})

	subagentCalls := 0
	var leadObservations []d.ModelMessage
	model := &stubModelGateway{
		reply: func(_ int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			if in.NodeKey == "root" {
				switch len(in.StepMessages) {
				case 0:
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{InvocationID: "d1", ToolKey: d.SubagentDelegationToolKey, ToolVersion: delVerID, Arguments: dupArgsJSON}},
					}, nil
				case 2:
					leadObservations = append([]d.ModelMessage(nil), in.StepMessages...)
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{InvocationID: "d2", ToolKey: d.SubagentDelegationToolKey, ToolVersion: delVerID, Arguments: dupWhitespaceArgsJSON}},
					}, nil
				case 4:
					leadObservations = append([]d.ModelMessage(nil), in.StepMessages...)
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{{InvocationID: "d3", ToolKey: d.SubagentDelegationToolKey, ToolVersion: delVerID, Arguments: distinctTaskArgsJSON}},
					}, nil
				default:
					done := "全部大纲检查与补充已完成。"
					return &d.ModelGenerateOutput{FinalText: &done}, nil
				}
			}
			subagentCalls++
			subDone := "大纲结构检查完毕。"
			return &d.ModelGenerateOutput{FinalText: &subDone}, nil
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
	compiler := &spyContextCompiler{}
	sched.SetContextCompiler(compiler)

	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}
	if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatalf("executeNodeTAO failed: %v", err)
	}

	if subagentCalls != 2 {
		t.Fatalf("expected subagent executed twice (1st task + distinct 3rd task, skipping duplicate 2nd), got %d", subagentCalls)
	}
	if len(leadObservations) < 4 || !strings.Contains(leadObservations[3].Content, `"skipped_duplicate":true`) {
		t.Fatalf("expected skipped_duplicate guard output in 2nd observation, got %+v", leadObservations)
	}
	// Context compiler inputs: call 0 = lead root (0 => default), call 1 = subagent #1 (long summary => 6000), call 2 = subagent #2 (short summary => 12000)
	if len(compiler.inputs) != 3 {
		t.Fatalf("expected 3 compiler inputs (lead + 2 real subagent executions), got %d", len(compiler.inputs))
	}
	if compiler.inputs[1].MaxChars != 6000 {
		t.Fatalf("expected subagent with >=120 rune ContextSummary to use MaxChars=6000, got %d", compiler.inputs[1].MaxChars)
	}
	if compiler.inputs[2].MaxChars != 12000 {
		t.Fatalf("expected subagent with short ContextSummary to use MaxChars=12000, got %d", compiler.inputs[2].MaxChars)
	}
}

func TestToolEventPreview_OutlineAndDuplicateSubagent(t *testing.T) {
	argTitle, _ := buildToolArgsPreview("novel_outline", json.RawMessage(`{"action":"read"}`))
	if argTitle != "读取全书大纲与伏笔" {
		t.Fatalf("unexpected full outline arg title: %q", argTitle)
	}
	nodeArgTitle, _ := buildToolArgsPreview("novel_outline", json.RawMessage(`{"action":"read","node_id":"12345678-aaaa"}`))
	if !strings.Contains(nodeArgTitle, "12345678") {
		t.Fatalf("expected node prefix in node outline arg title, got %q", nodeArgTitle)
	}

	resSummary, _ := buildToolResultPreview("novel_outline", `{"nodes":[{},{},{}],"beats":[{},{}],"scenes":[{}],"clues":[{}]}`, true, "", "")
	want := "返回 3 个大纲节点 · 2 条节拍 · 1 个场景 · 1 条伏笔"
	if resSummary != want {
		t.Fatalf("summarizeToolResultJSON(novel_outline) = %q, want %q", resSummary, want)
	}

	dupSummary, _ := buildToolResultPreview("delegate_subagent", `{"skipped_duplicate":true,"agent_key":"outline_planner"}`, true, "", "")
	if dupSummary != "复用已完成的子智能体结果" {
		t.Fatalf("unexpected duplicate subagent summary: %q", dupSummary)
	}
}
