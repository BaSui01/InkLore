package application

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

func TestNormalizeClarificationArguments_ValidAndNormalized(t *testing.T) {
	t.Run("normalizes chinese title_key help_key and missing maxLength", func(t *testing.T) {
		raw := json.RawMessage(`{
			"title_key": "请提供需要扩写的段落",
			"help_key": "补充具体片段后我将为您进行扩写",
			"context_summary": "当前未检测到选中文本。",
			"response_schema": {"type": "string", "description": "author pasted paragraph"},
			"options": []
		}`)
		got, err := normalizeClarificationArguments(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.TitleKey != "agentQuestion.title" || got.HelpKey != "agentQuestion.help" {
			t.Fatalf("unexpected keys: title=%q help=%q", got.TitleKey, got.HelpKey)
		}
		if !strings.Contains(got.ContextSummary, "请提供需要扩写的段落") ||
			!strings.Contains(got.ContextSummary, "补充具体片段后我将为您进行扩写") ||
			!strings.Contains(got.ContextSummary, "当前未检测到选中文本。") {
			t.Fatalf("expected human-readable titles preserved in context_summary, got %q", got.ContextSummary)
		}
		if got.ResponseSchema.Type != "string" || got.ResponseSchema.MaxLength == nil || *got.ResponseSchema.MaxLength != 2000 {
			t.Fatalf("unexpected response schema: %+v", got.ResponseSchema)
		}
	})

	t.Run("normalizes options without enum and non-ascii label_key", func(t *testing.T) {
		raw := json.RawMessage(`{
			"title_key": "agent.clarify",
			"help_key": "agent.help",
			"context_summary": "请选择扩写方向",
			"response_schema": {"type": "string", "title": "方向"},
			"options": [
				{"value": "侧重打斗动作细节", "label_key": "打斗动作"},
				{"value": "侧重心理与感官描写", "label_key": "心理感官"}
			]
		}`)
		got, err := normalizeClarificationArguments(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(got.ResponseSchema.Enum) != 2 || got.ResponseSchema.Enum[0] != "侧重打斗动作细节" {
			t.Fatalf("expected enum synthesized from options, got %+v", got.ResponseSchema.Enum)
		}
		if got.Options[0].LabelKey != "option_1" || got.Options[1].LabelKey != "option_2" {
			t.Fatalf("expected sanitized label_keys, got %+v", got.Options)
		}
	})

	t.Run("normalizes enum without options and array defaults", func(t *testing.T) {
		raw := json.RawMessage(`{
			"title_key": "agent.multi",
			"help_key": "agent.multi.help",
			"context_summary": "选择需要加强的维度",
			"response_schema": {
				"type": "array",
				"items": {"type": "string", "enum": ["动作细节", "环境渲染"], "description": "choice"}
			},
			"options": []
		}`)
		got, err := normalizeClarificationArguments(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.ResponseSchema.UniqueItems == nil || !*got.ResponseSchema.UniqueItems {
			t.Fatalf("expected uniqueItems=true")
		}
		if got.ResponseSchema.MaxItems == nil || *got.ResponseSchema.MaxItems != 2 {
			t.Fatalf("expected maxItems=2, got %v", got.ResponseSchema.MaxItems)
		}
		if len(got.Options) != 2 || got.Options[0].Value != "动作细节" || got.Options[1].LabelKey != "option_2" {
			t.Fatalf("expected synthesized options, got %+v", got.Options)
		}
		if got.ResponseSchema.AllowCustom == nil || !*got.ResponseSchema.AllowCustom {
			t.Fatalf("expected choice schema allow_custom defaulted to true")
		}
	})

	t.Run("normalizes multi-question batch with string options and defaults allow_custom", func(t *testing.T) {
		raw := json.RawMessage(`{
			"context_summary": "请确认以下设定方向",
			"questions": [
				{
					"id": "identity",
					"tab_label": "前世职业",
					"prompt": "主角前世更偏向哪类一线技术背景？",
					"response_schema": {"type": "string"},
					"options": ["水电仪表维修工", "精密机械修表技工"]
				},
				{
					"tab_label": "大竹峰侧重",
					"prompt": "初期大竹峰日常想重点描写哪些元素？",
					"response_schema": {"type": "array", "minItems": 1},
					"options": [{"value": "竹屋实验室", "label": "竹屋实验室"}, {"value": "同门日常", "label_key": "opt_daily"}]
				}
			]
		}`)
		got, err := normalizeClarificationArguments(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.ResponseSchema.Type != "object" || len(got.ResponseSchema.Questions) != 2 {
			t.Fatalf("expected batch object with 2 questions, got %+v", got.ResponseSchema)
		}
		q1 := got.ResponseSchema.Questions[0]
		if q1.ID != "identity" || q1.TabLabel != "前世职业" || q1.ResponseSchema.AllowCustom == nil || !*q1.ResponseSchema.AllowCustom {
			t.Fatalf("unexpected q1: %+v", q1)
		}
		q2 := got.ResponseSchema.Questions[1]
		if q2.ID != "q2" || q2.ResponseSchema.MaxItems == nil || *q2.ResponseSchema.MaxItems != 2 {
			t.Fatalf("unexpected q2: %+v", q2)
		}
		if _, err := (d.Question{AskQuestionInput: got}).ValidateAnswer(json.RawMessage(`{"identity":"矿山电工","q2":["师徒拌嘴"]}`)); err != nil {
			t.Fatalf("expected batch custom answers accepted, got %v", err)
		}
	})

	t.Run("unwraps single item questions array into scalar question", func(t *testing.T) {
		raw := json.RawMessage(`{
			"context_summary": "背景",
			"questions": [
				{"prompt": "只问这一题", "response_schema": {"type": "string"}, "options": ["方案A", "方案B"]}
			]
		}`)
		got, err := normalizeClarificationArguments(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.ResponseSchema.Type != "string" || len(got.Options) != 2 || !strings.Contains(got.ContextSummary, "只问这一题") {
			t.Fatalf("expected single question unwrap, got %+v", got)
		}
	})
}

func TestNormalizeClarificationArguments_RejectsUnsafeInputs(t *testing.T) {
	base := `{"title_key":"agent.clarify.title","help_key":"agent.clarify.help","context_summary":"说明","response_schema":{"type":"array","uniqueItems":true,"items":{"type":"string","enum":["first","third"]},"maxItems":2},"options":[{"value":"first","label_key":"agent.first"},{"value":"third","label_key":"agent.third"}]}`
	cases := []struct {
		name string
		raw  string
	}{
		{
			name: "forged top-level field",
			raw:  strings.Replace(base, `"context_summary":`, `"tenant_id":"forged","context_summary":`, 1),
		},
		{
			name: "schema $ref injection",
			raw:  strings.Replace(base, `"response_schema":{`, `"response_schema":{"$ref":"https://attacker.invalid/schema",`, 1),
		},
		{
			name: "items object type",
			raw:  strings.Replace(base, `"items":{"type":"string","enum":["first","third"]}`, `"items":{"type":"object"}`, 1),
		},
		{
			name: "maxItems exceeds 20",
			raw:  strings.Replace(base, `"maxItems":2`, `"maxItems":21`, 1),
		},
		{
			name: "NUL byte in context",
			raw:  strings.Replace(base, `"说明"`, `"说明\u0000"`, 1),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := normalizeClarificationArguments(json.RawMessage(tc.raw)); err == nil {
				t.Fatalf("expected unsafe clarification input %s to be rejected", tc.name)
			}
		})
	}
}

type clarificationTestRepo struct {
	*memRunRepo
	questions []*d.Question
}

func (r *clarificationTestRepo) LockRun(ctx context.Context, tenantID, runID string) (*d.AgentRun, error) {
	return r.GetRunOnly(ctx, tenantID, runID)
}

func (r *clarificationTestRepo) DatabaseTime(context.Context) (time.Time, error) {
	return time.Now().UTC(), nil
}

func (r *clarificationTestRepo) CountQuestions(context.Context, string, string) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.questions), nil
}

func (r *clarificationTestRepo) ListOpenQuestions(context.Context, string, string) ([]d.Question, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []d.Question
	for _, q := range r.questions {
		if q.Status == "open" {
			out = append(out, *q)
		}
	}
	return out, nil
}

func (r *clarificationTestRepo) ListAnsweredQuestions(context.Context, string, string) ([]d.AnsweredQuestionView, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []d.AnsweredQuestionView
	for _, q := range r.questions {
		if q.Status == "answered" {
			ans := q.Answer
			if len(ans) == 0 {
				ans = []byte("null")
			}
			out = append(out, d.AnsweredQuestionView{
				ID:               q.ID,
				RunID:            q.RunID,
				NodeID:           q.NodeID,
				Status:           q.Status,
				AskQuestionInput: q.AskQuestionInput,
				AnsweredAt:       q.AnsweredAt,
				Answer:           ans,
			})
		}
	}
	return out, nil
}

func (r *clarificationTestRepo) CreateQuestion(_ context.Context, q *d.Question) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	copied := *q
	r.questions = append(r.questions, &copied)
	return nil
}

func (r *clarificationTestRepo) UpdateRunStatus(_ context.Context, _, _ string, expectedRev int64, status d.RunStatus) (*d.AgentRun, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.run.Revision != expectedRev {
		return nil, d.ErrVersionConflict(nil)
	}
	r.run.Status = status
	r.run.Revision++
	copied := *r.run
	return &copied, nil
}

type clarificationTestJobs struct {
	stubJobs
	suspended bool
}

func (j *clarificationTestJobs) WithRunJobLease(ctx context.Context, _ *d.RunJobLease, fn func(context.Context) error) error {
	return fn(ctx)
}

func (j *clarificationTestJobs) SuspendRunJob(context.Context, *d.RunJobLease, time.Time) error {
	j.suspended = true
	return nil
}

func setupClarificationTestScheduler(t *testing.T, model *stubModelGateway) (*Scheduler, *clarificationTestRepo, *clarificationTestJobs, *d.RunJobLease, string, string) {
	t.Helper()
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	defVerID := uuid.NewString()

	askToolID, askVerID := uuid.NewString(), uuid.NewString()
	chapToolID, chapVerID := uuid.NewString(), uuid.NewString()

	gov := &memGovRepo{
		defVer: &d.DefinitionVersion{
			ID:                defVerID,
			SystemInstruction: "You are a helpful orchestrator.",
			ToolVersionIDs:    []string{askVerID, chapVerID},
		},
		tools: map[string]d.AgentTool{
			askToolID:  {ID: askToolID, ToolKey: d.ClarificationToolKey, Title: "Ask Author", Enabled: true},
			chapToolID: {ID: chapToolID, ToolKey: "novel_chapters", Title: "Chapters", Enabled: true},
		},
		versions: map[string]d.ToolVersion{
			askVerID:  {ID: askVerID, ToolID: askToolID, SideEffect: string(d.SideEffectReadOnly), ApprovalRequired: false, TimeoutSeconds: 30},
			chapVerID: {ID: chapVerID, ToolID: chapToolID, SideEffect: string(d.SideEffectReadOnly), ApprovalRequired: false, TimeoutSeconds: 30},
		},
	}

	run := &d.AgentRun{
		ID:              runID,
		TenantID:        tenantID,
		OwnerUserID:     uuid.NewString(),
		Instruction:     "Expand selected text",
		TaskKind:        string(d.TaskKindChapterRewrite),
		TaskKey:         "novel_chapter_writing",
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
		Role:                d.RoleWriter,
		Required:            true,
		DefinitionVersionID: &defVerID,
		Status:              d.NodeStatusReady,
		Phase:               d.NodePhaseThink,
		Checkpoint:          json.RawMessage(`{}`),
	}

	repo := &clarificationTestRepo{memRunRepo: newMemRunRepo(run, node)}
	jobs := &clarificationTestJobs{}
	mgr := newTestUoWManager(t)
	runs, err := NewRunService(repo, gov, jobs, model, &stubResources{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	exec := &stubToolExecutor{repo: repo.memRunRepo}
	sched, err := NewScheduler(repo, gov, jobs, model, exec, runs, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}
	return sched, repo, jobs, lease, askVerID, chapVerID
}

func TestScheduler_ClarificationRetryAndExhaustion(t *testing.T) {
	t.Run("retries mixed or malformed ask_user call and succeeds on retry", func(t *testing.T) {
		var askVer, chapVer string
		model := &stubModelGateway{
			reply: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if call == 1 {
					// Invalid: mixed with another tool call + bad schema
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{ToolKey: d.ClarificationToolKey, ToolVersion: askVer, Arguments: json.RawMessage(`{"title_key":"t","help_key":"h","context_summary":"need text","response_schema":{"type":"object"},"options":[]}`)},
							{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"list"}`)},
						},
					}, nil
				}
				if len(in.StepMessages) == 0 {
					t.Fatalf("expected corrective step message on retry")
				}
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: d.ClarificationToolKey, ToolVersion: askVer, Arguments: json.RawMessage(`{"title_key":"请提供需要扩写的段落","help_key":"补充片段","context_summary":"请贴入片段","response_schema":{"type":"string"},"options":[]}`)},
					},
				}, nil
			},
		}
		sched, repo, jobs, lease, aVer, cVer := setupClarificationTestScheduler(t, model)
		askVer, chapVer = aVer, cVer

		err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node)
		if !errors.Is(err, errQuestionSuspended) {
			t.Fatalf("expected errQuestionSuspended, got %v", err)
		}
		if model.calls != 2 {
			t.Fatalf("expected 2 model calls (1 retry), got %d", model.calls)
		}
		if !jobs.suspended || len(repo.questions) != 1 {
			t.Fatalf("expected question persisted and job suspended")
		}
		if repo.questions[0].TitleKey != "agentQuestion.title" {
			t.Fatalf("expected normalized title_key, got %q", repo.questions[0].TitleKey)
		}
	})

	t.Run("fails with agent.invalid_configuration when clarification retries exhausted", func(t *testing.T) {
		var askVer string
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: d.ClarificationToolKey, ToolVersion: askVer, Arguments: json.RawMessage(`{"title_key":"t","help_key":"h","context_summary":"bad","response_schema":{"$ref":"https://bad.invalid"},"options":[]}`)},
					},
				}, nil
			},
		}
		sched, repo, _, lease, aVer, _ := setupClarificationTestScheduler(t, model)
		askVer = aVer

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("expected nil error on terminal FinishNode failure, got %v", err)
		}
		if model.calls != maxRecoverableToolRetry+1 {
			t.Fatalf("expected %d model calls, got %d", maxRecoverableToolRetry+1, model.calls)
		}
		if repo.node.Status != d.NodeStatusFailed || repo.node.ErrorCode == nil || *repo.node.ErrorCode != "agent.invalid_configuration" {
			t.Fatalf("expected node failed with agent.invalid_configuration, got status=%s code=%v", repo.node.Status, repo.node.ErrorCode)
		}
	})
}
