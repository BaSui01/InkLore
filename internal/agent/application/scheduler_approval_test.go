package application

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// --- Minimal in-memory SQL driver for uow.Manager in unit tests ---

var (
	stubSQLOnce sync.Once
	stubSQLName = "agent_app_stub_pg"
)

type stubDriver struct{}

func (stubDriver) Open(string) (driver.Conn, error) { return stubConn{}, nil }

type stubConn struct{}

func (stubConn) Prepare(string) (driver.Stmt, error) { return stubStmt{}, nil }
func (stubConn) Close() error                        { return nil }
func (stubConn) Begin() (driver.Tx, error)           { return stubTx{}, nil }
func (stubConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return stubTx{}, nil
}
func (stubConn) ExecContext(context.Context, string, []driver.NamedValue) (driver.Result, error) {
	return driver.RowsAffected(1), nil
}

type stubStmt struct{}

func (stubStmt) Close() error                               { return nil }
func (stubStmt) NumInput() int                              { return -1 }
func (stubStmt) Exec([]driver.Value) (driver.Result, error) { return driver.RowsAffected(1), nil }
func (stubStmt) Query([]driver.Value) (driver.Rows, error)  { return nil, errors.New("not supported") }

type stubTx struct{}

func (stubTx) Commit() error   { return nil }
func (stubTx) Rollback() error { return nil }

func newTestUoWManager(t *testing.T) *uow.Manager {
	t.Helper()
	stubSQLOnce.Do(func() {
		sql.Register(stubSQLName, stubDriver{})
	})
	sqlDB, err := sql.Open(stubSQLName, "")
	if err != nil {
		t.Fatalf("sql.Open failed: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	gormDB, err := gorm.Open(postgres.New(postgres.Config{
		Conn:                 sqlDB,
		PreferSimpleProtocol: true,
	}), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		t.Fatalf("gorm.Open failed: %v", err)
	}
	mgr, err := uow.New(gormDB)
	if err != nil {
		t.Fatalf("uow.New failed: %v", err)
	}
	return mgr
}

// --- Test doubles ---

type memRunRepo struct {
	d.RunRepository
	mu         sync.Mutex
	run        *d.AgentRun
	node       d.AgentRunNode
	events     []*d.AgentRunEvent
	approvals  []*d.AgentApproval
	executions []*d.AgentExecution
	artifacts  []*d.AgentArtifact
	nextSeq    int64
}

func newMemRunRepo(run *d.AgentRun, node d.AgentRunNode) *memRunRepo {
	return &memRunRepo{run: run, node: node, nextSeq: 2}
}

func (r *memRunRepo) CreateRun(ctx context.Context, tenantID string, run *d.AgentRun, nodes []d.AgentRunNode) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	copied := *run
	r.run = &copied
	if len(nodes) > 0 {
		r.node = nodes[0]
	}
	return nil
}

func (r *memRunRepo) LockAndCountActiveRunsByOwner(context.Context, string, string) (int, error) {
	return 0, nil
}

func (r *memRunRepo) GetRunOnly(context.Context, string, string) (*d.AgentRun, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	copied := *r.run
	return &copied, nil
}

func (r *memRunRepo) BindRunNovel(_ context.Context, _, _, novelID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.run.NovelID = &novelID
	return nil
}

func (r *memRunRepo) ClaimNodeAttempt(_ context.Context, _, _ string, expectedRev int64, _ string, _ time.Time, epoch int64) (*d.AgentRunNode, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.node.Revision = expectedRev + 1
	r.node.FencingToken++
	r.node.JobEpoch = epoch
	r.node.Status = d.NodeStatusRunning
	copied := r.node
	return &copied, nil
}

func (r *memRunRepo) SaveNodeCheckpoint(_ context.Context, _, _ string, expectedRev int64, _, _ int64, phase d.NodePhase, iteration int, status d.NodeStatus, checkpoint json.RawMessage, _ *string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.node.Revision != expectedRev {
		return d.ErrVersionConflict(nil)
	}
	r.node.Phase = phase
	r.node.Iteration = iteration
	r.node.Status = status
	r.node.Checkpoint = append([]byte(nil), checkpoint...)
	r.node.Revision++
	return nil
}

func (r *memRunRepo) FinishNode(_ context.Context, _, _ string, expectedRev int64, _, _ int64, status d.NodeStatus, errCode *string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.node.Status = status
	r.node.ErrorCode = errCode
	r.node.Revision++
	return nil
}

func (r *memRunRepo) UpdateNodeStatus(_ context.Context, _, _ string, _ int64, status d.NodeStatus) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.node.Status = status
	return nil
}

func (r *memRunRepo) ListNodes(context.Context, string, string) ([]d.AgentRunNode, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return []d.AgentRunNode{r.node}, nil
}

func (r *memRunRepo) AllocateNextSeq(context.Context, string, string) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	seq := r.nextSeq
	r.nextSeq++
	return seq, nil
}

func (r *memRunRepo) AppendEvent(_ context.Context, _ string, ev *d.AgentRunEvent) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, ev)
	return nil
}

func (r *memRunRepo) AppendUsageReceipt(context.Context, string, string, int64, string) error {
	return nil
}

func (r *memRunRepo) CreateExecution(_ context.Context, _ string, exec *d.AgentExecution) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.executions = append(r.executions, exec)
	return nil
}

func (r *memRunRepo) CreateApproval(_ context.Context, _ string, app *d.AgentApproval) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.approvals = append(r.approvals, app)
	return nil
}

func (r *memRunRepo) CreateArtifact(_ context.Context, _ string, art *d.AgentArtifact) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.artifacts = append(r.artifacts, art)
	return nil
}

type memGovRepo struct {
	d.GovernanceRepository
	defVer   *d.DefinitionVersion
	tools    map[string]d.AgentTool
	versions map[string]d.ToolVersion
}

func (g *memGovRepo) GetDefinition(_ context.Context, _, id string) (*d.AgentDefinition, *d.DefinitionVersion, error) {
	return &d.AgentDefinition{ID: id, Enabled: true, CurrentVersionID: &g.defVer.ID}, g.defVer, nil
}

func (g *memGovRepo) GetDefinitionVersion(context.Context, string, string) (*d.DefinitionVersion, error) {
	return g.defVer, nil
}

func (g *memGovRepo) GetToolVersion(_ context.Context, _, versionID string) (*d.AgentTool, *d.ToolVersion, error) {
	ver, ok := g.versions[versionID]
	if !ok {
		return nil, nil, d.ErrNotFound()
	}
	tool := g.tools[ver.ToolID]
	return &tool, &ver, nil
}

type stubModelGateway struct {
	d.ModelGatewayPort
	calls  int
	inputs []d.ModelGenerateInput
	reply  func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error)
}

func (m *stubModelGateway) ResolvePolicy(context.Context, string, string) (string, error) {
	return uuid.NewString(), nil
}
func (m *stubModelGateway) RecordPolicyVersionReference(context.Context, string, string, string, string) error {
	return nil
}
func (m *stubModelGateway) Generate(_ context.Context, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	m.calls++
	m.inputs = append(m.inputs, in)
	return m.reply(m.calls, in)
}

type stubToolExecutor struct {
	mu       sync.Mutex
	executed []d.ToolCallInput
	repo     *memRunRepo
	newNovel string
	fn       func(context.Context, d.ToolCallInput) (*d.ToolCallOutput, error)
}

func (e *stubToolExecutor) ToolExecutionStatus(context.Context, string, d.ToolView) string {
	return d.ToolExecutionAvailable
}

func (e *stubToolExecutor) ExecuteTool(ctx context.Context, input d.ToolCallInput) (*d.ToolCallOutput, error) {
	e.mu.Lock()
	e.executed = append(e.executed, input)
	e.mu.Unlock()
	if e.fn != nil {
		return e.fn(ctx, input)
	}
	if input.ToolKey == "novel_project" && e.newNovel != "" && e.repo != nil {
		_ = e.repo.BindRunNovel(ctx, input.TenantID, input.RunID, e.newNovel)
	}
	return &d.ToolCallOutput{
		Success:    true,
		ResultText: `{"ok":true}`,
		ResultHash: "hash",
	}, nil
}

type stubToolGuard struct {
	calls []d.ToolGuardInput
	fn    func(d.ToolGuardInput) (*d.ToolGuardDecision, error)
}

func (g *stubToolGuard) EvaluateToolCall(_ context.Context, in d.ToolGuardInput) (*d.ToolGuardDecision, error) {
	g.calls = append(g.calls, in)
	return g.fn(in)
}

type stubJobs struct{ d.JobsPort }

func (stubJobs) EnqueueRunJob(context.Context, identity.Principal, string) (string, error) {
	return uuid.NewString(), nil
}

type stubResources struct {
	authorized []*d.ResourceRef
	prepared   []*d.ResourceRef
}

func (s *stubResources) AuthorizeResource(_ context.Context, _ identity.Principal, ref *d.ResourceRef) error {
	s.authorized = append(s.authorized, ref)
	return nil
}

func (s *stubResources) PrepareExecution(_ context.Context, _ identity.Principal, _ string, ref *d.ResourceRef) (int64, string, error) {
	s.prepared = append(s.prepared, ref)
	return 1, "hash", nil
}

func (s *stubResources) VerifySourceUnchanged(context.Context, identity.Principal, string, *d.ResourceRef, int64, string) (bool, error) {
	return true, nil
}

func setupApprovalTestScheduler(t *testing.T, mode d.ApprovalMode, model *stubModelGateway, guard d.ToolGuardPort) (*Scheduler, *memRunRepo, *stubToolExecutor, *d.RunJobLease, string, string) {
	t.Helper()
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	defVerID := uuid.NewString()

	projToolID, projVerID := uuid.NewString(), uuid.NewString()
	chapToolID, chapVerID := uuid.NewString(), uuid.NewString()
	delToolID, delVerID := uuid.NewString(), uuid.NewString()

	gov := &memGovRepo{
		defVer: &d.DefinitionVersion{
			ID:                defVerID,
			SystemInstruction: "You are a novel agent.",
			ToolVersionIDs:    []string{projVerID, chapVerID, delVerID},
		},
		tools: map[string]d.AgentTool{
			projToolID: {ID: projToolID, ToolKey: "novel_project", Title: "Project", Enabled: true},
			chapToolID: {ID: chapToolID, ToolKey: "novel_chapters", Title: "Chapters", Enabled: true},
			delToolID:  {ID: delToolID, ToolKey: "novel_chapter_delete", Title: "Delete Chapter", Enabled: true},
		},
		versions: map[string]d.ToolVersion{
			projVerID: {ID: projVerID, ToolID: projToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
			chapVerID: {ID: chapVerID, ToolID: chapToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
			delVerID:  {ID: delVerID, ToolID: delToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: true, TimeoutSeconds: 30},
		},
	}

	run := &d.AgentRun{
		ID:           runID,
		TenantID:     tenantID,
		OwnerUserID:  uuid.NewString(),
		Instruction:  "Create book and manage chapters",
		TaskKind:     string(d.TaskKindChapterDraft),
		TaskKey:      "chapter_draft",
		ApprovalMode: mode,
		Status:       d.RunStatusRunning,
		DeadlineAt:   time.Now().UTC().Add(10 * time.Minute),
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

	repo := newMemRunRepo(run, node)
	mgr := newTestUoWManager(t)
	runs, err := NewRunService(repo, gov, stubJobs{}, model, &stubResources{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	exec := &stubToolExecutor{repo: repo, newNovel: uuid.NewString()}
	sched, err := NewScheduler(repo, gov, stubJobs{}, model, exec, runs, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	if guard != nil {
		sched.SetToolGuard(guard)
	}
	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}
	return sched, repo, exec, lease, chapVerID, delVerID + "," + projVerID
}

func TestScheduler_ApprovalModes_And_DecisionGuard(t *testing.T) {
	t.Run("decision_auto approve above threshold emits event and executes, plus batch novel refresh", func(t *testing.T) {
		var projVer, chapVer string
		model := &stubModelGateway{
			reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if call == 1 {
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{ToolKey: "novel_project", ToolVersion: projVer, Arguments: json.RawMessage(`{"action":"create","title":"长安夜"}`)},
							{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"create","title":"第一章"}`)},
						},
					}, nil
				}
				txt := "done"
				return &d.ModelGenerateOutput{FinalText: &txt}, nil
			},
		}
		guard := &stubToolGuard{
			fn: func(in d.ToolGuardInput) (*d.ToolGuardDecision, error) {
				return &d.ToolGuardDecision{Verdict: "approve", Confidence: 0.88, Reason: "safe create", Source: "decision_model"}, nil
			},
		}
		sched, repo, exec, lease, cVer, pair := setupApprovalTestScheduler(t, d.ApprovalModeDecisionAuto, model, guard)
		parts := strings.Split(pair, ",")
		projVer, chapVer = parts[1], cVer

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if len(exec.executed) != 2 {
			t.Fatalf("expected 2 tools executed, got %d", len(exec.executed))
		}
		if exec.executed[0].NovelID != "" || exec.executed[1].NovelID != exec.newNovel {
			t.Fatalf("expected novel_id refreshed after novel_project in same batch, got %q then %q (want %q)",
				exec.executed[0].NovelID, exec.executed[1].NovelID, exec.newNovel)
		}
		if exec.executed[0].SideEffect != string(d.SideEffectTransactional) {
			t.Fatalf("expected SideEffect=transactional forwarded, got %q", exec.executed[0].SideEffect)
		}
		guardEvents := 0
		for _, ev := range repo.events {
			if ev.EventName == "tool.guard_decided" {
				guardEvents++
			}
		}
		if guardEvents != 2 {
			t.Fatalf("expected 2 tool.guard_decided events, got %d", guardEvents)
		}
	})

	t.Run("decision_auto reject blocks batch, saves observation and lets agent self-correct", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if call == 1 {
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"write_draft","content":"bad"}`)},
						},
					}, nil
				}
				txt := "corrected"
				return &d.ModelGenerateOutput{FinalText: &txt}, nil
			},
		}
		guard := &stubToolGuard{
			fn: func(in d.ToolGuardInput) (*d.ToolGuardDecision, error) {
				return &d.ToolGuardDecision{Verdict: "reject", Confidence: 0.95, Reason: "missing chapter_id", Source: "decision_model"}, nil
			},
		}
		sched, repo, exec, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalModeDecisionAuto, model, guard)
		chapVer = cVer

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if len(exec.executed) != 0 {
			t.Fatalf("expected rejected tool batch not to execute, got %d", len(exec.executed))
		}
		if model.calls != 2 {
			t.Fatalf("expected TAO loop to continue for self-correction, got %d calls", model.calls)
		}
		if len(model.inputs[1].StepMessages) != 2 || !strings.Contains(model.inputs[1].StepMessages[1].Content, "Tool call (novel_chapters) rejected by decision guard: missing chapter_id") {
			t.Fatalf("expected rejection observation in StepMessages on retry, got %+v", model.inputs[1].StepMessages)
		}
		if repo.node.Status != d.NodeStatusSucceeded {
			t.Fatalf("expected node to succeed after self-correction, got %s", repo.node.Status)
		}
	})

	t.Run("decision_auto never delegates mandatory approval to a model", func(t *testing.T) {
		var delVer string
		model := &stubModelGateway{
			reply: func(int, d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapter_delete", ToolVersion: delVer, Arguments: json.RawMessage(`{"chapter_id":"c1","reason":"cleanup"}`)},
					},
				}, nil
			},
		}
		guard := &stubToolGuard{
			fn: func(in d.ToolGuardInput) (*d.ToolGuardDecision, error) {
				t.Fatal("mandatory approval must precede model evaluation")
				return &d.ToolGuardDecision{Verdict: "approve", Confidence: 0.85, Reason: "uncertain delete", Source: "decision_model"}, nil
			},
		}
		sched, repo, exec, lease, _, pair := setupApprovalTestScheduler(t, d.ApprovalModeDecisionAuto, model, guard)
		delVer = strings.Split(pair, ",")[0]

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if len(exec.executed) != 0 || len(repo.approvals) != 1 || repo.node.Status != d.NodeStatusWaitingApproval {
			t.Fatalf("expected escalation to human approval pause, exec=%d approvals=%d status=%s",
				len(exec.executed), len(repo.approvals), repo.node.Status)
		}
	})

	t.Run("decision_auto nil or error fails closed to waiting_approval", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"create"}`)},
					},
				}, nil
			},
		}
		guard := &stubToolGuard{
			fn: func(d.ToolGuardInput) (*d.ToolGuardDecision, error) {
				return nil, errors.New("decision model unavailable")
			},
		}
		sched, repo, exec, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalModeDecisionAuto, model, guard)
		chapVer = cVer

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if len(exec.executed) != 0 {
			t.Fatalf("expected tool not executed when guard fails, got %+v", exec.executed)
		}
		if len(repo.approvals) != 1 || repo.node.Status != d.NodeStatusWaitingApproval {
			t.Fatalf("expected fail-closed waiting_approval, approvals=%d status=%s", len(repo.approvals), repo.node.Status)
		}
		var fallbackGuard *d.ToolGuardDecidedPayload
		for _, ev := range repo.events {
			if ev.EventName == "tool.guard_decided" {
				var p d.ToolGuardDecidedPayload
				if json.Unmarshal(ev.Payload, &p) == nil && p.Source == "guard_fallback" {
					fallbackGuard = &p
				}
			}
		}
		if fallbackGuard == nil || strings.TrimSpace(fallbackGuard.Reason) == "" {
			t.Fatalf("expected tool.guard_decided fallback event with reason, events=%d", len(repo.events))
		}
	})

	t.Run("invalid approval_mode fails closed with invalid_configuration", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"create"}`)},
					},
				}, nil
			},
		}
		sched, repo, exec, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalMode("corrupt_mode"), model, nil)
		chapVer = cVer

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if len(exec.executed) != 0 || repo.node.Status != d.NodeStatusFailed || repo.node.ErrorCode == nil || *repo.node.ErrorCode != "agent.invalid_configuration" {
			t.Fatalf("expected invalid approval_mode to fail closed, exec=%d status=%s errCode=%v", len(exec.executed), repo.node.Status, repo.node.ErrorCode)
		}
	})

	t.Run("yolo requires approval for delete; review_all pauses normal write", func(t *testing.T) {
		var delVer string
		modelYOLO := &stubModelGateway{
			reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if call == 1 {
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{ToolKey: "novel_chapter_delete", ToolVersion: delVer, Arguments: json.RawMessage(`{"chapter_id":"c1","reason":"dup"}`)},
						},
					}, nil
				}
				txt := "deleted"
				return &d.ModelGenerateOutput{FinalText: &txt}, nil
			},
		}
		schedYOLO, repoYOLO, execYOLO, leaseYOLO, chapVer, pair := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, modelYOLO, nil)
		delVer = strings.Split(pair, ",")[0]
		if err := schedYOLO.executeNodeTAO(context.Background(), leaseYOLO, repoYOLO.run, repoYOLO.node); err != nil {
			t.Fatalf("yolo executeNodeTAO failed: %v", err)
		}
		if len(execYOLO.executed) != 0 || len(repoYOLO.approvals) != 1 || repoYOLO.node.Status != d.NodeStatusWaitingApproval {
			t.Fatalf("delete requires a frozen approval in yolo mode")
		}

		var chapVerRev string
		modelReview := &stubModelGateway{
			reply: func(int, d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVerRev, Arguments: json.RawMessage(`{"action":"list"}`)},
					},
				}, nil
			},
		}
		schedRev, repoRev, execRev, leaseRev, cVerRev, _ := setupApprovalTestScheduler(t, d.ApprovalModeReviewAll, modelReview, nil)
		chapVerRev = cVerRev
		_ = chapVer
		if err := schedRev.executeNodeTAO(context.Background(), leaseRev, repoRev.run, repoRev.node); err != nil {
			t.Fatalf("review_all executeNodeTAO failed: %v", err)
		}
		if len(execRev.executed) != 0 || len(repoRev.approvals) != 1 || repoRev.node.Status != d.NodeStatusWaitingApproval {
			t.Fatalf("expected review_all to pause on transactional tool")
		}
	})
}

func TestRunService_WorkspaceAndApprovalMode(t *testing.T) {
	mgr := newTestUoWManager(t)
	defID := uuid.NewString()
	defVerID := uuid.NewString()
	gov := &memGovRepo{
		defVer: &d.DefinitionVersion{
			ID:                defVerID,
			SystemInstruction: "Architect",
			TaskKinds:         []string{string(d.TaskKindChapterDraft)},
		},
	}
	repo := newMemRunRepo(&d.AgentRun{}, d.AgentRunNode{})
	resAuth := &stubResources{}
	svc, err := NewRunService(repo, gov, stubJobs{}, &stubModelGateway{}, resAuth, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}

	p := identity.Principal{
		TenantID:  uuid.NewString(),
		UserID:    uuid.NewString(),
		SessionID: uuid.NewString(),
		Audience:  "creator",
		Roles:     []string{"creator"},
	}

	// Invalid approval_mode is rejected
	err = svc.AuthorizeCreateRun(context.Background(), p, d.CreateRunInput{
		TaskKind:     string(d.TaskKindChapterDraft),
		TaskKey:      "chapter_draft",
		Instruction:  "Start a new book",
		DefinitionID: defID,
		ApprovalMode: "unsafe_mode",
	})
	if err == nil {
		t.Fatalf("expected invalid approval_mode to fail")
	}

	// Nil Resource synthesizes workspace and defaults approval_mode to decision_auto
	in := d.CreateRunInput{
		TaskKind:     string(d.TaskKindChapterDraft),
		TaskKey:      "chapter_draft",
		Instruction:  "写一部盛唐奇案小说",
		DefinitionID: defID,
	}
	if err := svc.AuthorizeCreateRun(context.Background(), p, in); err != nil {
		t.Fatalf("AuthorizeCreateRun with nil resource failed: %v", err)
	}
	view, err := svc.CreateRun(context.Background(), p, in, uuid.NewString())
	if err != nil {
		t.Fatalf("CreateRun with nil resource failed: %v", err)
	}
	if view.ApprovalMode != d.ApprovalModeDecisionAuto {
		t.Fatalf("expected default approval_mode=decision_auto, got %q", view.ApprovalMode)
	}
	if view.Resource == nil || view.Resource.ResourceType != "workspace" || view.Resource.ResourceID != p.UserID || view.Resource.NovelID != nil {
		t.Fatalf("unexpected synthesized workspace resource: %+v", view.Resource)
	}
	if len(resAuth.authorized) != 1 || len(resAuth.prepared) != 1 || resAuth.prepared[0].ResourceType != "workspace" {
		t.Fatalf("expected AuthorizeResource and PrepareExecution called with workspace")
	}
	if repo.run == nil || repo.run.OwnerSessionID != p.SessionID {
		t.Fatalf("expected OwnerSessionID=%q persisted on AgentRun, got %v", p.SessionID, repo.run)
	}
}

func TestEventService_AllowsToolGuardDecided(t *testing.T) {
	es := &EventService{}
	raw := json.RawMessage(`{"node_id":"n1","tool_key":"novel_project","verdict":"approve","confidence":0.95,"source":"decision_model"}`)
	clean, ok := es.sanitizePayload("tool.guard_decided", raw)
	if !ok || string(clean) != string(raw) {
		t.Fatalf("expected tool.guard_decided to pass sanitizePayload, got ok=%v clean=%s", ok, string(clean))
	}
}

func TestScheduler_ToolStartedMetadata_And_ArgumentErrorRecovery(t *testing.T) {
	t.Run("tool.started includes tool_key and tool_title, and invalid arguments recover cleanly", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				if call == 1 {
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"bad":true}`)},
						},
					}, nil
				}
				if call == 2 {
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"list"}`)},
						},
					}, nil
				}
				txt := "recovered"
				return &d.ModelGenerateOutput{FinalText: &txt}, nil
			},
		}
		sched, repo, exec, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, model, nil)
		chapVer = cVer
		attempt := 0
		exec.fn = func(_ context.Context, input d.ToolCallInput) (*d.ToolCallOutput, error) {
			attempt++
			if attempt == 1 {
				return nil, fmt.Errorf("%w: missing required field action", d.ErrToolArgumentsInvalid)
			}
			return &d.ToolCallOutput{Success: true, ResultText: `{"ok":true,"chapters":[]}`, ResultHash: "h2"}, nil
		}

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if model.calls != 3 || repo.node.Status != d.NodeStatusSucceeded {
			t.Fatalf("expected recovery over 3 model calls, got calls=%d status=%s", model.calls, repo.node.Status)
		}
		if len(model.inputs[1].StepMessages) != 2 || !strings.Contains(model.inputs[1].StepMessages[1].Content, "agent.tool_arguments_invalid") {
			t.Fatalf("expected invalid argument error fed back in StepMessages, got %+v", model.inputs[1].StepMessages)
		}
		var sawStartedMeta, sawFailedCompleted bool
		for _, ev := range repo.events {
			if ev.EventName == "tool.started" {
				var p d.ToolStartedPayload
				if json.Unmarshal(ev.Payload, &p) == nil && p.ToolKey == "novel_chapters" && p.ToolTitle == "Chapters" {
					sawStartedMeta = true
				}
			}
			if ev.EventName == "tool.completed" {
				var p d.ToolCompletedPayload
				if json.Unmarshal(ev.Payload, &p) == nil && !p.Success && p.ErrorCode != nil && *p.ErrorCode == "agent.tool_arguments_invalid" {
					sawFailedCompleted = true
				}
			}
		}
		if !sawStartedMeta || !sawFailedCompleted {
			t.Fatalf("expected tool.started metadata (%v) and failed tool.completed (%v)", sawStartedMeta, sawFailedCompleted)
		}
	})

	t.Run("unrecoverable tool error emits tool.completed(success=false) and node.updated(failed) immediately", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"list"}`)},
					},
				}, nil
			},
		}
		sched, repo, exec, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, model, nil)
		chapVer = cVer
		wantSession := uuid.NewString()
		repo.run.OwnerSessionID = wantSession
		var gotSession string
		exec.fn = func(_ context.Context, in d.ToolCallInput) (*d.ToolCallOutput, error) {
			gotSession = in.OwnerSessionID
			return nil, errors.New("upstream db timeout")
		}

		err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node)
		if err != nil {
			t.Fatalf("expected finished failed node to return nil so ProcessJob calls completeRun immediately, got %v", err)
		}
		if gotSession != wantSession {
			t.Fatalf("expected OwnerSessionID %q forwarded to tool executor, got %q", wantSession, gotSession)
		}
		if repo.node.Status != d.NodeStatusFailed {
			t.Fatalf("expected failed node, got %s", repo.node.Status)
		}
		var sawFailedCompleted, sawNodeFailed bool
		for _, ev := range repo.events {
			if ev.EventName == "tool.completed" {
				var p d.ToolCompletedPayload
				if json.Unmarshal(ev.Payload, &p) == nil && !p.Success && p.ErrorCode != nil && *p.ErrorCode == "agent.execution_outcome_unknown" {
					sawFailedCompleted = true
				}
			}
			if ev.EventName == "node.updated" {
				var p d.NodeUpdatedPayload
				if json.Unmarshal(ev.Payload, &p) == nil && p.NodeID == repo.node.ID && p.Status == d.NodeStatusFailed {
					sawNodeFailed = true
				}
			}
		}
		if !sawFailedCompleted || !sawNodeFailed {
			t.Fatalf("expected tool.completed(success=false) (%v) and node.updated(failed) (%v)", sawFailedCompleted, sawNodeFailed)
		}
	})

	t.Run("multi-turn TAO accumulates prior tool observations and deduplicates invocation_id", func(t *testing.T) {
		var projVer, chapVer string
		model := &stubModelGateway{
			reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				switch call {
				case 1:
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{InvocationID: "gemini_call_0", ToolKey: "novel_project", ToolVersion: projVer, Arguments: json.RawMessage(`{"action":"get"}`)},
						},
					}, nil
				case 2:
					return &d.ModelGenerateOutput{
						ToolCalls: []d.ToolCall{
							{InvocationID: "gemini_call_0", ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"list"}`)},
						},
					}, nil
				default:
					txt := "all set"
					return &d.ModelGenerateOutput{FinalText: &txt}, nil
				}
			},
		}
		sched, repo, exec, lease, cVer, pair := setupApprovalTestScheduler(t, d.ApprovalModeYOLO, model, nil)
		parts := strings.Split(pair, ",")
		projVer, chapVer = parts[1], cVer
		exec.fn = func(_ context.Context, in d.ToolCallInput) (*d.ToolCallOutput, error) {
			return &d.ToolCallOutput{
				Success:    true,
				ResultText: fmt.Sprintf(`{"tool":%q,"ok":true}`, in.ToolKey),
				ResultHash: "h",
			}, nil
		}

		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("executeNodeTAO failed: %v", err)
		}
		if model.calls != 3 || repo.node.Status != d.NodeStatusSucceeded {
			t.Fatalf("expected 3 calls & succeeded, got calls=%d status=%s", model.calls, repo.node.Status)
		}
		if len(model.inputs[1].StepMessages) != 2 || len(model.inputs[2].StepMessages) != 4 {
			t.Fatalf("expected append-only StepMessages (2 then 4), got %d then %d", len(model.inputs[1].StepMessages), len(model.inputs[2].StepMessages))
		}
		if !reflect.DeepEqual(model.inputs[2].StepMessages[:2], model.inputs[1].StepMessages) {
			t.Fatalf("expected prior StepMessages prefix to remain identical for Prompt Cache")
		}
		if !strings.Contains(model.inputs[2].StepMessages[1].Content, `"tool":"novel_project"`) || !strings.Contains(model.inputs[2].StepMessages[3].Content, `"tool":"novel_chapters"`) {
			t.Fatalf("expected accumulated observations across StepMessages, got %+v", model.inputs[2].StepMessages)
		}
		seenStarted := map[string]bool{}
		for _, ev := range repo.events {
			if ev.EventName == "tool.started" {
				var p d.ToolStartedPayload
				if json.Unmarshal(ev.Payload, &p) == nil {
					if seenStarted[p.InvocationID] {
						t.Fatalf("duplicate tool.started invocation_id %q", p.InvocationID)
					}
					seenStarted[p.InvocationID] = true
				}
			}
		}
		if !seenStarted["iter0_gemini_call_0"] || !seenStarted["iter1_gemini_call_0"] {
			t.Fatalf("expected per-iteration invocation_ids iter0_gemini_call_0 and iter1_gemini_call_0, got %+v", seenStarted)
		}
	})
}

type approvalTestRepo struct {
	*memRunRepo
	cancelCalled    bool
	consumeCalled   bool
	terminateCalled bool
	createAppErr    error
}

func (r *approvalTestRepo) GetApproval(_ context.Context, _, id string) (*d.AgentApproval, *d.AgentExecution, error) {
	for _, a := range r.approvals {
		if a.ID == id {
			var exec *d.AgentExecution
			for _, e := range r.executions {
				if e.ID == a.ExecutionID {
					exec = e
					break
				}
			}
			cp := *a
			return &cp, exec, nil
		}
	}
	return nil, nil, d.ErrNotFound()
}

func (r *approvalTestRepo) DecideApproval(_ context.Context, a *d.AgentApproval, actor string, status d.ApprovalStatus, _ string) (*d.AgentApproval, error) {
	r.consumeCalled = true
	now := time.Now().UTC()
	app := *a
	app.Status = status
	app.DecidedAt = &now
	app.DecidedBy = &actor
	return &app, nil
}

func (r *approvalTestRepo) GetNodeByID(_ context.Context, _, _, _ string) (*d.AgentRunNode, error) {
	cp := r.node
	return &cp, nil
}

func (r *approvalTestRepo) UpdateRunStatus(_ context.Context, _, _ string, _ int64, st d.RunStatus) (*d.AgentRun, error) {
	r.run.Status = st
	cp := *r.run
	return &cp, nil
}

func (r *approvalTestRepo) CreateApproval(ctx context.Context, tenantID string, app *d.AgentApproval) error {
	if r.createAppErr != nil {
		return r.createAppErr
	}
	return r.memRunRepo.CreateApproval(ctx, tenantID, app)
}

func (r *approvalTestRepo) UpdateExecution(_ context.Context, _, execID string, status d.ExecutionStatus, _ *string, _ *string, _ *string, errCode *string) error {
	for _, e := range r.executions {
		if e.ID == execID {
			e.Status = status
			e.ErrorCode = errCode
		}
	}
	return nil
}

type flakyVerifyResources struct {
	stubResources
	verifyErr error
}

func (f *flakyVerifyResources) VerifySourceUnchanged(context.Context, identity.Principal, string, *d.ResourceRef, int64, string) (bool, error) {
	if f.verifyErr != nil {
		return false, f.verifyErr
	}
	return true, nil
}

type flakyWakeJobs struct {
	stubJobs
	wakeErr error
}

func (f flakyWakeJobs) WakeRunJob(context.Context, string, string) error {
	return f.wakeErr
}

func TestApprovalService_And_PersistPendingApproval_NoSilentSwallow(t *testing.T) {
	mgr := newTestUoWManager(t)
	tenantID := uuid.NewString()
	userID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	resID := uuid.NewString()
	resType := "chapter"
	appID := uuid.NewString()
	execID := uuid.NewString()

	baseRepo := &approvalTestRepo{
		memRunRepo: &memRunRepo{
			run: &d.AgentRun{
				ID:            runID,
				TenantID:      tenantID,
				OwnerUserID:   userID,
				TaskKind:      string(d.TaskKindChapterDraft),
				ResourceID:    &resID,
				ResourceType:  &resType,
				PlatformJobID: uuid.NewString(),
				DeadlineAt:    time.Now().Add(time.Hour),
				Status:        d.RunStatusWaitingApproval,
				Revision:      1,
			},
			node: d.AgentRunNode{
				ID:         nodeID,
				TenantID:   tenantID,
				RunID:      runID,
				Status:     d.NodeStatusWaitingApproval,
				Checkpoint: mustApprovalCheckpoint(t, appID),
				Revision:   1,
			},
			approvals: []*d.AgentApproval{{
				ID:             appID,
				TenantID:       tenantID,
				OwnerUserID:    userID,
				RunID:          runID,
				NodeID:         nodeID,
				ExecutionID:    execID,
				ToolKey:        "novel_chapters",
				ToolTitle:      "章节读写管理",
				SideEffect:     string(d.SideEffectTransactional),
				SourceRevision: 1,
				Status:         d.ApprovalStatusPending,
				Revision:       1,
				ExpiresAt:      time.Now().Add(time.Hour),
			}},
			executions: []*d.AgentExecution{{
				ID:    execID,
				RunID: runID, NodeID: nodeID, Status: d.ExecutionStatusPrepared,
				FrozenArguments: json.RawMessage(`{}`),
			}},
			nextSeq: 1,
		},
	}

	p := identity.Principal{TenantID: tenantID, UserID: userID, Audience: "creator", Roles: []string{"creator"}}

	t.Run("transient VerifySourceUnchanged error returns error without cancelling approval", func(t *testing.T) {
		res := &flakyVerifyResources{verifyErr: errors.New("db timeout")}
		runs, err := NewRunService(baseRepo, &memGovRepo{}, stubJobs{}, &stubModelGateway{}, res, mgr)
		if err != nil {
			t.Fatalf("NewRunService: %v", err)
		}
		svc, err := NewApprovalService(baseRepo, runs, flakyWakeJobs{}, res, mgr)
		if err != nil {
			t.Fatalf("NewApprovalService: %v", err)
		}
		if _, err := svc.Approve(context.Background(), p, appID, d.ApprovalDecisionInput{ExpectedRevision: 1, SourceRevision: 1}, "k1"); err == nil || !strings.Contains(err.Error(), "db timeout") {
			t.Fatalf("expected transient db timeout error, got %v", err)
		}
		if baseRepo.cancelCalled {
			t.Fatal("transient VerifySourceUnchanged error must not cancel approval")
		}
	})

	t.Run("WakeRunJob error inside Approve transaction is propagated", func(t *testing.T) {
		res := &flakyVerifyResources{}
		runs, err := NewRunService(baseRepo, &memGovRepo{}, stubJobs{}, &stubModelGateway{}, res, mgr)
		if err != nil {
			t.Fatalf("NewRunService: %v", err)
		}
		svc, err := NewApprovalService(baseRepo, runs, flakyWakeJobs{wakeErr: errors.New("wake failed")}, res, mgr)
		if err != nil {
			t.Fatalf("NewApprovalService: %v", err)
		}
		if _, err := svc.Approve(context.Background(), p, appID, d.ApprovalDecisionInput{ExpectedRevision: 1, SourceRevision: 1}, "k2"); err == nil || !strings.Contains(err.Error(), "wake failed") {
			t.Fatalf("expected WakeRunJob error propagated, got %v", err)
		}
	})

	t.Run("persistPendingApproval propagates CreateApproval error", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"create"}`)},
					},
				}, nil
			},
		}
		sched, repo, _, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalModeReviewAll, model, nil)
		chapVer = cVer
		failingRepo := &approvalTestRepo{memRunRepo: repo, createAppErr: errors.New("create approval failed")}
		sched.repo = &schedulerRunRepository{RunRepository: failingRepo, manager: sched.manager}
		err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node)
		if err == nil || !strings.Contains(err.Error(), "create approval failed") {
			t.Fatalf("expected CreateApproval error propagated, got %v", err)
		}
	})

	t.Run("approved tool recoverable validation error feeds observation back instead of failing node", func(t *testing.T) {
		var chapVer string
		model := &stubModelGateway{
			reply: func(_ int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVer, Arguments: json.RawMessage(`{"action":"create","category":"style"}`)},
					},
				}, nil
			},
		}
		sched, repo, exec, lease, cVer, _ := setupApprovalTestScheduler(t, d.ApprovalModeReviewAll, model, nil)
		chapVer = cVer
		exec.fn = func(context.Context, d.ToolCallInput) (*d.ToolCallOutput, error) {
			return nil, pe.New(422, "content.validation_failed", "errors.content.validation_failed")
		}
		if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
			t.Fatalf("initial executeNodeTAO failed: %v", err)
		}
		if len(repo.approvals) != 1 || repo.node.Status != d.NodeStatusWaitingApproval {
			t.Fatalf("expected waiting_approval, approvals=%d status=%s", len(repo.approvals), repo.node.Status)
		}
		repo.approvals[0].Status = d.ApprovalStatusConsumed
		sched.repo = &schedulerRunRepository{RunRepository: &approvalTestRepo{memRunRepo: repo}, manager: sched.manager}
		var cp nodeCheckpoint
		if err := json.Unmarshal(repo.node.Checkpoint, &cp); err != nil {
			t.Fatalf("unmarshal checkpoint: %v", err)
		}
		var obs string
		var stepMsgs []d.ModelMessage
		if err := sched.executeApprovedTool(context.Background(), lease, &repo.node, &cp, &obs, &stepMsgs); err != nil {
			t.Fatalf("executeApprovedTool failed: %v", err)
		}
		if repo.node.Status == d.NodeStatusFailed {
			t.Fatalf("expected node not failed on recoverable error, got status=%s code=%v", repo.node.Status, repo.node.ErrorCode)
		}
		if cp.PendingApprovalID != "" || cp.RecoverableRetryCount != 1 {
			t.Fatalf("expected PendingApprovalID cleared and RecoverableRetryCount=1, got %+v", cp)
		}
		if len(stepMsgs) == 0 || !strings.Contains(stepMsgs[len(stepMsgs)-1].Content, "content.validation_failed") {
			t.Fatalf("expected error observation in stepMessages, got %+v", stepMsgs)
		}
	})
}

func TestScheduler_DecisionAuto_ReadOnlyWorkspaceFastPath(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	defVerID := uuid.NewString()

	projToolID, projVerID := uuid.NewString(), uuid.NewString()
	chapToolID, chapVerID := uuid.NewString(), uuid.NewString()
	outToolID, outVerID := uuid.NewString(), uuid.NewString()
	worldToolID, worldVerID := uuid.NewString(), uuid.NewString()
	knowToolID, knowVerID := uuid.NewString(), uuid.NewString()

	gov := &memGovRepo{
		defVer: &d.DefinitionVersion{
			ID:                defVerID,
			SystemInstruction: "You are a novel agent.",
			ToolVersionIDs:    []string{projVerID, chapVerID, outVerID, worldVerID, knowVerID},
		},
		tools: map[string]d.AgentTool{
			projToolID:  {ID: projToolID, ToolKey: "novel_project", Title: "Project", Enabled: true},
			chapToolID:  {ID: chapToolID, ToolKey: "novel_chapters", Title: "Chapters", Enabled: true},
			outToolID:   {ID: outToolID, ToolKey: "novel_outline", Title: "Outline", Enabled: true},
			worldToolID: {ID: worldToolID, ToolKey: "novel_worldview", Title: "Worldview", Enabled: true},
			knowToolID:  {ID: knowToolID, ToolKey: "novel_knowledge", Title: "Knowledge", Enabled: true},
		},
		versions: map[string]d.ToolVersion{
			projVerID:  {ID: projVerID, ToolID: projToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
			chapVerID:  {ID: chapVerID, ToolID: chapToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
			outVerID:   {ID: outVerID, ToolID: outToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
			worldVerID: {ID: worldVerID, ToolID: worldToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
			knowVerID:  {ID: knowVerID, ToolID: knowToolID, SideEffect: string(d.SideEffectTransactional), ApprovalRequired: false, TimeoutSeconds: 30},
		},
	}
	run := &d.AgentRun{
		ID:           runID,
		TenantID:     tenantID,
		OwnerUserID:  uuid.NewString(),
		Instruction:  "Read workspace state then create items",
		TaskKind:     string(d.TaskKindChapterDraft),
		TaskKey:      "chapter_draft",
		ApprovalMode: d.ApprovalModeDecisionAuto,
		Status:       d.RunStatusRunning,
		DeadlineAt:   time.Now().UTC().Add(10 * time.Minute),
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
	var guardedActions []string
	guard := &stubToolGuard{fn: func(in d.ToolGuardInput) (*d.ToolGuardDecision, error) {
		guardedActions = append(guardedActions, in.ToolKey+":"+string(in.Arguments))
		return &d.ToolGuardDecision{Verdict: "approve", Confidence: 0.95, Reason: "ok", Source: "decision_model"}, nil
	}}
	model := &stubModelGateway{
		reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			if call == 1 {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_project", ToolVersion: projVerID, Arguments: json.RawMessage(`{"action":"get"}`)},
						{ToolKey: "novel_worldview", ToolVersion: worldVerID, Arguments: json.RawMessage(`{"action":"query"}`)},
						{ToolKey: "novel_knowledge", ToolVersion: knowVerID, Arguments: json.RawMessage(`{"action":"search","query":"诛仙"}`)},
						{ToolKey: "novel_outline", ToolVersion: outVerID, Arguments: json.RawMessage(`{"action":"read"}`)},
						{ToolKey: "novel_chapters", ToolVersion: chapVerID, Arguments: json.RawMessage(`{"action":"list"}`)},
					},
				}, nil
			}
			if call == 2 {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "novel_chapters", ToolVersion: chapVerID, Arguments: json.RawMessage(`{"action":"create","title":"第一章"}`)},
						{ToolKey: "novel_worldview", ToolVersion: worldVerID, Arguments: json.RawMessage(`{"action":"upsert_lore","title":"玉清境"}`)},
						{ToolKey: "novel_knowledge", ToolVersion: knowVerID, Arguments: json.RawMessage(`{"action":"save_note","title":"考据","category":"research","content":"test"}`)},
					},
				}, nil
			}
			done := "done"
			return &d.ModelGenerateOutput{FinalText: &done}, nil
		},
	}

	repo := newMemRunRepo(run, node)
	mgr := newTestUoWManager(t)
	runs, err := NewRunService(repo, gov, stubJobs{}, model, &stubResources{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	exec := &stubToolExecutor{repo: repo}
	sched, err := NewScheduler(repo, gov, stubJobs{}, model, exec, runs, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	sched.SetToolGuard(guard)
	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}

	if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatalf("executeNodeTAO failed: %v", err)
	}
	if len(repo.approvals) != 0 || repo.node.Status != d.NodeStatusSucceeded {
		t.Fatalf("expected 0 human approvals and succeeded node, got approvals=%d status=%s", len(repo.approvals), repo.node.Status)
	}
	if len(exec.executed) != 8 {
		t.Fatalf("expected all 8 workspace calls executed (5 read-only + 3 mutating), got %d", len(exec.executed))
	}
	if len(guardedActions) != 3 {
		t.Fatalf("expected only 3 mutating actions evaluated by toolGuard (read-only fast-path bypassed guard), got %d: %v", len(guardedActions), guardedActions)
	}
}

func TestScheduler_ReadOnlyToolErrorFeedsObservationInsteadOfFailingRun(t *testing.T) {
	tenantID := uuid.NewString()
	runID := uuid.NewString()
	nodeID := uuid.NewString()
	defVerID := uuid.NewString()
	webToolID, webVerID := uuid.NewString(), uuid.NewString()

	gov := &memGovRepo{
		defVer: &d.DefinitionVersion{
			ID:                defVerID,
			SystemInstruction: "Lead agent",
			ToolVersionIDs:    []string{webVerID},
		},
		tools: map[string]d.AgentTool{
			webToolID: {ID: webToolID, ToolKey: "web_research", Title: "全网考据与抓取", Enabled: true},
		},
		versions: map[string]d.ToolVersion{
			webVerID: {ID: webVerID, ToolID: webToolID, SideEffect: string(d.SideEffectReadOnly), ApprovalRequired: false, TimeoutSeconds: 30},
		},
	}
	run := &d.AgentRun{
		ID:               runID,
		TenantID:         tenantID,
		OwnerUserID:      uuid.NewString(),
		Instruction:      "Search web for details",
		TaskKind:         "outline_suggest",
		TaskKey:          "outline_suggest",
		ApprovalMode:     d.ApprovalModeDecisionAuto,
		WebSearchEnabled: true,
		Status:           d.RunStatusRunning,
		DeadlineAt:       time.Now().UTC().Add(10 * time.Minute),
	}
	node := d.AgentRunNode{
		ID:                  nodeID,
		TenantID:            tenantID,
		RunID:               runID,
		NodeKey:             "lead",
		Role:                d.RoleSupervisor,
		Required:            true,
		DefinitionVersionID: &defVerID,
		Status:              d.NodeStatusReady,
		Phase:               d.NodePhaseThink,
		Checkpoint:          json.RawMessage(`{}`),
	}

	model := &stubModelGateway{
		reply: func(call int, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			if call == 1 {
				return &d.ModelGenerateOutput{
					ToolCalls: []d.ToolCall{
						{ToolKey: "web_research", ToolVersion: webVerID, Arguments: json.RawMessage(`{"action":"search","query":"诛仙 青云门"}`)},
					},
				}, nil
			}
			done := "搜索暂时不可用，已基于既有资料继续整理。"
			return &d.ModelGenerateOutput{FinalText: &done}, nil
		},
	}
	repo := newMemRunRepo(run, node)
	mgr := newTestUoWManager(t)
	runs, err := NewRunService(repo, gov, stubJobs{}, model, &stubResources{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	exec := &stubToolExecutor{
		repo: repo,
		fn: func(_ context.Context, _ d.ToolCallInput) (*d.ToolCallOutput, error) {
			return nil, errors.New("web_search: all providers failed (tavily: connection refused)")
		},
	}
	sched, err := NewScheduler(repo, gov, stubJobs{}, model, exec, runs, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: "w1", LeaseEpoch: 1}
	if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatalf("executeNodeTAO failed: %v", err)
	}
	if model.calls != 2 || repo.node.Status != d.NodeStatusSucceeded {
		t.Fatalf("expected 2 model calls and succeeded node despite read-only tool failure, got calls=%d status=%s", model.calls, repo.node.Status)
	}
	if len(model.inputs[1].StepMessages) != 2 || !strings.Contains(model.inputs[1].StepMessages[1].Content, "agent.tool_failed") {
		t.Fatalf("expected agent.tool_failed observation fed back in StepMessages, got %+v", model.inputs[1].StepMessages)
	}
	var sawToolFailedEvent bool
	for _, ev := range repo.events {
		if ev.EventName == "tool.completed" {
			var p d.ToolCompletedPayload
			if json.Unmarshal(ev.Payload, &p) == nil && !p.Success && p.ErrorCode != nil && *p.ErrorCode == "agent.tool_failed" {
				sawToolFailedEvent = true
			}
		}
	}
	if !sawToolFailedEvent {
		t.Fatal("expected tool.completed(success=false, error_code=agent.tool_failed)")
	}
}

func TestScheduler_UnknownToolGetsCorrectiveTurnInsteadOfFailing(t *testing.T) {
	sawNotice := false
	model := &stubModelGateway{
		reply: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			if len(in.StepMessages) == 0 {
				return &d.ModelGenerateOutput{ToolCalls: []d.ToolCall{
					{InvocationID: "bad_1", ToolKey: "made_up_tool", Arguments: json.RawMessage(`{}`)},
				}}, nil
			}
			last := in.StepMessages[len(in.StepMessages)-1].Content
			if strings.Contains(last, `type="unknown_tool"`) && strings.Contains(last, "made_up_tool") {
				sawNotice = true
			}
			txt := "已改用可用工具完成。"
			return &d.ModelGenerateOutput{FinalText: &txt}, nil
		},
	}
	sched, repo, exec, lease, _, _ := setupApprovalTestScheduler(t, d.ApprovalModeDecisionAuto, model, nil)
	if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatalf("executeNodeTAO failed: %v", err)
	}
	if !sawNotice {
		t.Fatal("expected the model to receive an unknown_tool corrective notice")
	}
	if len(exec.executed) != 0 {
		t.Fatalf("unknown tools must never be dispatched, got %v", exec.executed)
	}
	if repo.node.Status != d.NodeStatusSucceeded {
		t.Fatalf("expected node to recover and succeed, got %s", repo.node.Status)
	}
}

func TestScheduler_ContextOverflowForcesCompactionAndRetries(t *testing.T) {
	var history []d.ModelMessage
	for step := 1; step <= 3; step++ {
		history = appendStepMessages(history, step, []string{"novel_chapters"}, []string{strings.Repeat("长篇正文", 3000)})
	}
	cpRaw, err := json.Marshal(nodeCheckpoint{StepMessages: history})
	if err != nil {
		t.Fatal(err)
	}

	mainCalls := 0
	var retriedSteps []d.ModelMessage
	model := &stubModelGateway{
		reply: func(_ int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			if strings.Contains(in.ExecutionKey, "/compact/") {
				return nil, errors.New("compaction model unavailable")
			}
			mainCalls++
			if mainCalls == 1 {
				return nil, errors.New("llm.input_tokens_exceeded")
			}
			retriedSteps = in.StepMessages
			txt := "压缩后继续完成。"
			return &d.ModelGenerateOutput{FinalText: &txt}, nil
		},
	}
	sched, repo, _, lease, _, _ := setupApprovalTestScheduler(t, d.ApprovalModeDecisionAuto, model, nil)
	sched.gateway = &recoverableStubGateway{stubModelGateway: model}
	repo.node.Checkpoint = cpRaw
	if err := sched.executeNodeTAO(context.Background(), lease, repo.run, repo.node); err != nil {
		t.Fatalf("executeNodeTAO failed: %v", err)
	}
	if mainCalls != 2 {
		t.Fatalf("expected one overflow and one retried model call, got %d", mainCalls)
	}
	if estimateMessagesTokens(retriedSteps) >= estimateMessagesTokens(history) {
		t.Fatalf("expected retried request to carry compacted history")
	}
	if repo.node.Status != d.NodeStatusSucceeded {
		t.Fatalf("expected node to succeed after compaction retry, got %s", repo.node.Status)
	}
}

// recoverableStubGateway reports no settled receipt for rejected requests, as
// the gateway does when preflight admission refuses a call before dispatch.
type recoverableStubGateway struct {
	*stubModelGateway
}

func (g *recoverableStubGateway) RecoverUsage(context.Context, string, string) (*d.ModelGenerateOutput, error) {
	return nil, nil
}

func (r *memRunRepo) DatabaseTime(context.Context) (time.Time, error) { return time.Now().UTC(), nil }

func (*stubToolExecutor) ValidateArguments(_, args json.RawMessage) error {
	if !json.Valid(args) {
		return d.ErrToolArgumentsInvalid
	}
	return nil
}
func (r *memRunRepo) DispatchExecution(_ context.Context, _, id string, _, _ int64) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, v := range r.executions {
		if v.ID == id && v.Status == d.ExecutionStatusPrepared {
			v.Status = d.ExecutionStatusDispatching
			return nil
		}
	}
	return d.ErrVersionConflict(nil)
}
func (r *memRunRepo) UpdateExecution(_ context.Context, _, id string, status d.ExecutionStatus, _, _, _, _ *string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, v := range r.executions {
		if v.ID == id && v.Status == d.ExecutionStatusDispatching {
			v.Status = status
			return nil
		}
	}
	return d.ErrVersionConflict(nil)
}

func (r *memRunRepo) ArtifactIDs(context.Context, string, string) ([]string, error) {
	var ids []string
	for _, a := range r.artifacts {
		ids = append(ids, a.ID)
	}
	return ids, nil
}

func (*stubModelGateway) InputBudget(context.Context, string, string, string) (int, error) {
	return 32000, nil
}
