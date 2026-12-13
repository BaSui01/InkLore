package app_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	a "InkLore/internal/agent/application"
	d "InkLore/internal/agent/domain"
	infra "InkLore/internal/agent/infrastructure"
	"InkLore/internal/platform/config"
	"InkLore/internal/platform/scope"
	"github.com/google/uuid"
)

// The fixture uses the real deployment policy, PostgreSQL and execution
// repository. No request leaves the process.
func TestQuestionMCPBindingAndQuotaPG(t *testing.T) {
	f := newQuestionFixture(t)
	ctx := context.Background()
	t.Setenv("INKLORE_MCP_SECRET_PEPPER", "0123456789abcdef0123456789abcdef")
	p := f.principal
	p.Audience = "admin"
	p.Roles = []string{"operator"}
	const url = "https://mcp.example.invalid/agent"
	cfg := &config.Config{}
	for _, endpoint := range []string{url, url + "/other"} {
		cfg.MCPServer.AllowedTargets = append(cfg.MCPServer.AllowedTargets, config.MCPDeploymentTarget{
			TenantID: p.TenantID, Endpoint: endpoint, Tools: map[string]config.MCPToolPolicy{"write": {SideEffect: "external", MaxConcurrent: 1, PerMinute: 2}},
		})
	}
	list, err := infra.NewDeploymentAllowlist(cfg)
	if err != nil {
		t.Fatal(err)
	}
	g, err := a.NewGovernanceService(f.gov, list, f.manager)
	if err != nil {
		t.Fatal(err)
	}
	g.SetMCPSecretSealer(infra.MCPSecretSealer{})
	s, err := g.CreateMCPServer(ctx, p, a.MCPServerInput{Title: "Test", Endpoint: url, SecretKind: d.MCPSecretKindSecretStore, Secret: "fixture", AllowedMethods: []string{"tools/call"}, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	name := "write"
	schema := json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`)
	view, err := g.CreateTool(ctx, p, a.ToolInput{ToolKey: "mcp_write", Title: "Test", InputSchema: schema, OutputSchema: schema, SideEffect: "external", ApprovalRequired: true, TimeoutSeconds: 15, Enabled: true, MCPServerID: &s.ID, RemoteToolName: &name})
	if err != nil {
		t.Fatal(err)
	}
	exec := infra.NewToolExecutor(f.gov)
	exec.SetMCPAllowlist(list)
	if exec.ToolExecutionStatus(ctx, p.TenantID, *view) != d.ToolExecutionAvailable {
		t.Fatal("new tool not bound")
	}
	srv, err := f.gov.GetMCPServer(ctx, p.TenantID, s.ID)
	if err != nil {
		t.Fatal(err)
	}
	limits, err := list.ToolLimits(srv, name, "external")
	if err != nil {
		t.Fatal(err)
	}
	acquire := func() (string, error) { return f.gov.AcquireMCPTool(ctx, srv, name, 15, limits) }
	lease, err := acquire()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := acquire(); err == nil {
		t.Fatal("concurrency limit ignored")
	}
	if err = f.gov.ReleaseMCPTool(ctx, p.TenantID, lease); err != nil {
		t.Fatal(err)
	}
	lease, err = acquire()
	if err != nil {
		t.Fatal(err)
	}
	if err = f.gov.ReleaseMCPTool(ctx, p.TenantID, lease); err != nil {
		t.Fatal(err)
	}
	if _, err := acquire(); err == nil {
		t.Fatal("rolling minute limit ignored")
	}
	change := a.MCPServerUpdate{ExpectedRevision: s.Revision, Title: s.Title, AllowedMethods: s.AllowedMethods, Enabled: true, Endpoint: url + "/other"}
	if _, err = g.UpdateMCPServer(ctx, p, s.ID, change); err == nil {
		t.Fatal("retained secret for new destination")
	}
	change.Secret = "new credential"
	if _, err = g.UpdateMCPServer(ctx, p, s.ID, change); err != nil {
		t.Fatal(err)
	}
	if exec.ToolExecutionStatus(ctx, p.TenantID, *view) != d.ToolExecutionNotBound {
		t.Fatal("stale tool version still active")
	}
}

type approvalPGGateway struct{ *questionTestGateway }

func (g approvalPGGateway) Generate(_ context.Context, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	return &d.ModelGenerateOutput{ToolCalls: []d.ToolCall{{InvocationID: uuid.NewString(), ToolKey: "novel_chapter_delete", ToolVersion: in.Tools[0].CurrentVersionID, Arguments: json.RawMessage(`{"chapter_id":"11111111-1111-4111-8111-111111111111","reason":"test"}`)}}}, nil
}

func TestQuestionApprovalLifecyclePG(t *testing.T) {
	for _, mode := range []string{"approve", "reject", "expire", "cancel", "revoked"} {
		t.Run(mode, func(t *testing.T) {
			f := newQuestionFixture(t)
			ctx := context.Background()
			p := f.principal
			check := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			check(f.db.Exec(`UPDATE agent_tools SET tool_key='novel_chapter_delete' WHERE tenant_id=? AND current_version_id=?`, p.TenantID, f.toolVersion).Error)
			check(f.db.Exec(`UPDATE agent_tool_versions SET input_schema=?::jsonb,output_schema=?::jsonb,side_effect='transactional',approval_required=true WHERE id=?`, infra.NovelChapterDeleteInputSchema, infra.NovelChapterDeleteOutputSchema, f.toolVersion).Error)
			in := d.CreateRunInput{TaskKind: "outline_suggest", TaskPolicyVersionID: f.policyVersion, Resource: &d.ResourceRef{ResourceID: f.resource, ResourceType: "novel", SourceRevision: 1, NovelID: &f.resource}, Instruction: "Test approval", DefinitionID: f.definition}
			status, body, _, err := f.request("POST", "/v1/agents/runs", uuid.NewString(), in)
			check(err)
			if status != 202 {
				t.Fatalf("unexpected create status %d", status)
			}
			var result struct {
				Data d.RunView `json:"data"`
			}
			check(json.Unmarshal(body, &result))
			scheduler, err := a.NewScheduler(f.repo, f.gov, f.jobs, approvalPGGateway{f.gateway}, infra.NewToolExecutor(f.gov), f.runs, f.manager)
			check(err)
			_, err = scheduler.ClaimAndExecute(ctx, uuid.NewString())
			check(err)
			service, err := a.NewApprovalService(f.repo, f.runs, f.jobs, questionTestResource{id: f.identity, scope: scope.New(f.manager)}, f.manager)
			check(err)
			items, _, _, err := service.ListApprovals(ctx, p, d.ListQuery{})
			check(err)
			if len(items) != 1 {
				t.Fatalf("expected 1 approval, got %d", len(items))
			}
			ticket := items[0]
			if ticket.RunID != result.Data.ID {
				t.Fatal("ticket belongs to another run")
			}
			decision := d.ApprovalDecisionInput{ArgumentsHash: ticket.ArgumentsHash, ExpectedRevision: ticket.Revision, SourceRevision: ticket.SourceRevision}
			switch mode {
			case "approve", "reject":
				decide := service.Approve
				want := d.ApprovalStatusConsumed
				if mode == "reject" {
					decide = service.Reject
					want = d.ApprovalStatusRejected
				}
				results := make(chan *d.ApprovalView, 2)
				for attempt := 0; attempt < 2; attempt++ {
					go func() {
						response, err := decide(ctx, p, ticket.ID, decision, uuid.NewString())
						if err != nil {
							results <- nil
							return
						}
						results <- response
					}()
				}
				first, second := <-results, <-results
				if (first == nil) == (second == nil) {
					t.Fatal("expected exactly one successful decision")
				}
				if first == nil {
					first = second
				}
				if first.Status != want {
					t.Fatalf("status %s", first.Status)
				}
				f.assertScalar(t, 1, `SELECT count(*) FROM agent_approvals WHERE id=? AND decided_by=?`, ticket.ID, p.UserID)
				f.assertScalar(t, 1, `SELECT count(*) FROM agent_run_events WHERE run_id=? AND event_name='approval.decided' AND payload->>'decided_by'=?`, ticket.RunID, p.UserID)
			case "expire":
				check(f.db.Exec(`UPDATE agent_approvals SET created_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute' WHERE id=?`, ticket.ID).Error)
				check(f.db.Exec(`UPDATE platform_jobs SET available_at=clock_timestamp() WHERE resource_id=?`, ticket.RunID).Error)
				_, err = scheduler.ClaimAndExecute(ctx, uuid.NewString())
				check(err)
				f.assertScalar(t, 1, `SELECT count(*) FROM agent_runs WHERE id=? AND status='failed' AND error_code='agent.approval_expired'`, ticket.RunID)
				f.assertScalar(t, 1, `SELECT count(*) FROM agent_approvals WHERE id=? AND status='expired' AND decided_by IS NULL`, ticket.ID)
			case "cancel":
				_, err = f.runs.CancelRun(ctx, p, ticket.RunID, d.CancelRunInput{}, uuid.NewString())
				check(err)
				f.assertScalar(t, 1, `SELECT count(*) FROM agent_approvals WHERE id=? AND status='cancelled' AND decided_by IS NULL`, ticket.ID)
			case "revoked":
				check(f.db.Exec(`UPDATE agent_tools SET enabled=false WHERE tenant_id=? AND current_version_id=?`, p.TenantID, f.toolVersion).Error)
				if _, err = service.Approve(ctx, p, ticket.ID, decision, uuid.NewString()); err == nil {
					t.Fatal("revoked ticket was consumed")
				}
				f.assertScalar(t, 1, `SELECT count(*) FROM agent_runs WHERE id=? AND status='failed' AND error_code='agent.approval_source_changed'`, ticket.RunID)
			}
			if mode != "approve" {
				f.assertScalar(t, 0, `SELECT count(*) FROM agent_executions WHERE run_id=? AND status='prepared'`, ticket.RunID)
			}
			f.assertScalar(t, 1, `SELECT count(*) FROM agent_run_events WHERE run_id=? AND event_name='approval.decided'`, ticket.RunID)
		})
	}
}

func newControlledRun(f *questionFixture) d.CreateRunInput {
	return d.CreateRunInput{TaskKind: "outline_suggest", TaskPolicyVersionID: f.policyVersion, Resource: &d.ResourceRef{ResourceID: f.resource, ResourceType: "novel", SourceRevision: 1, NovelID: &f.resource}, Instruction: "Test control", DefinitionID: f.definition}
}

func TestQuestionConcurrentRunAdmissionPG(t *testing.T) {
	f := newQuestionFixture(t)
	const n = 8
	start := make(chan struct{})
	statuses := make(chan int, n)
	for i := 0; i < n; i++ {
		go func() {
			<-start
			status, _, _, err := f.request("POST", "/v1/agents/runs", uuid.NewString(), newControlledRun(f))
			if err != nil {
				statuses <- 0
				return
			}
			statuses <- status
		}()
	}
	close(start)
	var accepted, refused int
	for i := 0; i < n; i++ {
		switch status := <-statuses; status {
		case 202:
			accepted++
		case 429:
			refused++
		default:
			t.Errorf("unexpected create status %d", status)
		}
	}
	if accepted != a.MaxActiveRunsPerOwner || accepted+refused != n {
		t.Fatalf("accepted %d refused %d", accepted, refused)
	}
	f.assertScalar(t, a.MaxActiveRunsPerOwner, "SELECT count(*) FROM platform_jobs WHERE tenant_id=? AND domain='agent'", f.principal.TenantID)
}

type blockingAgentGateway struct {
	*questionTestGateway
	started chan struct{}
	stopped chan struct{}
}

func (g *blockingAgentGateway) Generate(ctx context.Context, _ d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	close(g.started)
	<-ctx.Done()
	close(g.stopped)
	return nil, ctx.Err()
}

func TestQuestionCrossWorkerCancelPG(t *testing.T) {
	f := newQuestionFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	workerJobs, err := infra.NewJobsAdapter(nil, f.manager)
	if err != nil {
		t.Fatal(err)
	}
	listenerDone := make(chan struct{})
	go func() { defer close(listenerDone); workerJobs.ListenForCancellations(ctx, os.Getenv("DATABASE_DSN")) }()
	defer func() { cancel(); <-listenerDone }()
	gateway := &blockingAgentGateway{questionTestGateway: f.gateway, started: make(chan struct{}), stopped: make(chan struct{})}
	scheduler, err := a.NewScheduler(f.repo, f.gov, workerJobs, gateway, infra.NewToolExecutor(f.gov), f.runs, f.manager)
	if err != nil {
		t.Fatal(err)
	}
	status, body, _, err := f.request("POST", "/v1/agents/runs", uuid.NewString(), newControlledRun(f))
	if err != nil || status != 202 {
		t.Fatalf("create returned %d, err=%v", status, err)
	}
	var result struct {
		Data d.RunView `json:"data"`
	}
	if err = json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	id := result.Data.ID
	done := make(chan error, 1)
	go func() { _, err := scheduler.ClaimAndExecute(ctx, uuid.NewString()); done <- err }()
	select {
	case <-gateway.started:
	case err := <-done:
		t.Fatalf("worker returned before model started: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	cancelRun := func(tx context.Context) error {
		_, err := f.runs.CancelRun(tx, f.principal, id, d.CancelRunInput{}, uuid.NewString())
		return err
	}
	rollback := errors.New("rollback test")
	if err = f.manager.Within(ctx, func(tx context.Context) error {
		if err := cancelRun(tx); err != nil {
			return err
		}
		return rollback
	}); !errors.Is(err, rollback) {
		t.Fatal(err)
	}
	f.assertScalar(t, 1, "SELECT count(*) FROM agent_runs WHERE id=? AND status='running'", id)
	if err = f.manager.Within(ctx, func(tx context.Context) error {
		if err := cancelRun(tx); err != nil {
			return err
		}
		select {
		case <-gateway.stopped:
			return errors.New("interrupted before cancellation committed")
		case <-time.After(100 * time.Millisecond):
			return nil
		}
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gateway.stopped:
	case <-time.After(750 * time.Millisecond):
		t.Fatal("other worker missed cancellation notification")
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("worker failed to exit")
	}
	f.assertScalar(t, 1, "SELECT count(*) FROM agent_run_events WHERE run_id=? AND event_name='run.cancelled'", id)
}
