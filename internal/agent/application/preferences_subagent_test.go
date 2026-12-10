package application

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"
	"github.com/google/uuid"
)

type multiDefGovRepo struct {
	d.GovernanceRepository
	defsByID   map[string]d.AgentDefinition
	defsByKey  map[string]d.AgentDefinition
	defVers    map[string]d.DefinitionVersion
	workflows  map[string]d.AgentWorkflow
	wfVers     map[string]d.WorkflowVersion
	tools      map[string]d.AgentTool
	toolVers   map[string]d.ToolVersion
	savedPrefs map[string][]d.CreatorAgentPreference
}

func (g *multiDefGovRepo) GetDefinition(_ context.Context, _, id string) (*d.AgentDefinition, *d.DefinitionVersion, error) {
	def, ok := g.defsByID[id]
	if !ok {
		return nil, nil, d.ErrNotFound()
	}
	var ver *d.DefinitionVersion
	if def.CurrentVersionID != nil {
		if v, vok := g.defVers[*def.CurrentVersionID]; vok {
			vc := v
			ver = &vc
		}
	}
	return &def, ver, nil
}

func (g *multiDefGovRepo) GetDefinitionByKey(_ context.Context, _, key string) (*d.AgentDefinition, *d.DefinitionVersion, error) {
	def, ok := g.defsByKey[key]
	if !ok {
		return nil, nil, d.ErrNotFound()
	}
	var ver *d.DefinitionVersion
	if def.CurrentVersionID != nil {
		if v, vok := g.defVers[*def.CurrentVersionID]; vok {
			vc := v
			ver = &vc
		}
	}
	return &def, ver, nil
}

func (g *multiDefGovRepo) GetDefinitionVersion(_ context.Context, _, verID string) (*d.DefinitionVersion, error) {
	v, ok := g.defVers[verID]
	if !ok {
		return nil, d.ErrNotFound()
	}
	vc := v
	return &vc, nil
}

func (g *multiDefGovRepo) GetWorkflow(_ context.Context, _, id string) (*d.AgentWorkflow, *d.WorkflowVersion, error) {
	wf, ok := g.workflows[id]
	if !ok {
		return nil, nil, d.ErrNotFound()
	}
	var ver *d.WorkflowVersion
	if wf.CurrentVersionID != nil {
		if v, vok := g.wfVers[*wf.CurrentVersionID]; vok {
			vc := v
			ver = &vc
		}
	}
	return &wf, ver, nil
}

func (g *multiDefGovRepo) GetToolVersion(_ context.Context, _, versionID string) (*d.AgentTool, *d.ToolVersion, error) {
	v, ok := g.toolVers[versionID]
	if !ok {
		return nil, nil, d.ErrNotFound()
	}
	tool := g.tools[v.ToolID]
	return &tool, &v, nil
}

func (g *multiDefGovRepo) ListDefinitions(_ context.Context, _ string, _ d.ListQuery) ([]d.DefinitionView, *string, bool, error) {
	items := make([]d.DefinitionView, 0, len(g.defsByID))
	for _, def := range g.defsByID {
		if def.DeletedAt != nil {
			continue
		}
		var taskKinds []string
		if def.CurrentVersionID != nil {
			if ver, ok := g.defVers[*def.CurrentVersionID]; ok {
				taskKinds = append([]string(nil), ver.TaskKinds...)
			}
		}
		items = append(items, d.DefinitionView{
			ID:                    def.ID,
			DefinitionKey:         def.DefinitionKey,
			Title:                 def.Title,
			Enabled:               def.Enabled,
			NodeRole:              def.NodeRole,
			IsOrchestrator:        def.IsOrchestrator,
			IsDefaultOrchestrator: def.IsDefaultOrchestrator,
			TaskKinds:             taskKinds,
		})
	}
	return items, nil, false, nil
}

func (g *multiDefGovRepo) ListCreatorAgentPreferences(_ context.Context, _, ownerID string) ([]d.CreatorAgentPreference, error) {
	return append([]d.CreatorAgentPreference(nil), g.savedPrefs[ownerID]...), nil
}

func (g *multiDefGovRepo) ReplaceCreatorAgentPreferences(_ context.Context, _, ownerID string, items []d.CreatorAgentPreference) error {
	if g.savedPrefs == nil {
		g.savedPrefs = map[string][]d.CreatorAgentPreference{}
	}
	g.savedPrefs[ownerID] = append([]d.CreatorAgentPreference(nil), items...)
	return nil
}

type subagentAwareRunRepo struct {
	*memRunRepo
	nodes []d.AgentRunNode
}

func (r *subagentAwareRunRepo) CreateRun(ctx context.Context, tenantID string, run *d.AgentRun, nodes []d.AgentRunNode) error {
	r.mu.Lock()
	r.run = run
	r.nodes = append([]d.AgentRunNode(nil), nodes...)
	if len(nodes) > 0 {
		r.node = nodes[0]
	}
	r.mu.Unlock()
	return nil
}

func (r *subagentAwareRunRepo) ListNodes(context.Context, string, string) ([]d.AgentRunNode, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]d.AgentRunNode(nil), r.nodes...), nil
}

func (r *subagentAwareRunRepo) ListArtifacts(context.Context, string, string, d.ListQuery) ([]d.ArtifactView, *string, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]d.ArtifactView, 0, len(r.artifacts))
	for _, a := range r.artifacts {
		out = append(out, d.ArtifactView{
			ID:          a.ID,
			CreatedAt:   a.CreatedAt,
			RunID:       a.RunID,
			NodeID:      a.NodeID,
			Kind:        a.Kind,
			TextContent: a.TextContent,
		})
	}
	return out, nil, false, nil
}

func (r *subagentAwareRunRepo) InsertRunNode(_ context.Context, _ string, node *d.AgentRunNode) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nodes = append(r.nodes, *node)
	return nil
}

func (r *subagentAwareRunRepo) FinishNode(_ context.Context, _ string, nodeID string, _ int64, _, _ int64, status d.NodeStatus, errCode *string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.nodes {
		if r.nodes[i].ID == nodeID {
			r.nodes[i].Status = status
			r.nodes[i].ErrorCode = errCode
		}
	}
	if r.node.ID == nodeID {
		r.node.Status = status
		r.node.ErrorCode = errCode
	}
	return nil
}

type noopJobsPort struct{ d.JobsPort }

func (noopJobsPort) EnqueueRunJob(context.Context, identity.Principal, string) (string, error) {
	return uuid.NewString(), nil
}

type noopResourcePort struct{ d.TaskResourcePort }

func (noopResourcePort) AuthorizeResource(context.Context, identity.Principal, *d.ResourceRef) error {
	return nil
}
func (noopResourcePort) PrepareExecution(context.Context, identity.Principal, string, *d.ResourceRef) (int64, string, error) {
	return 1, strings.Repeat("a", 64), nil
}

func TestCreateRunResolvesPerAgentModelsAndThinking(t *testing.T) {
	mgr := newTestUoWManager(t)
	tenantID := uuid.NewString()
	userID := uuid.NewString()
	plannerID := uuid.NewString()
	plannerVerID := uuid.NewString()
	writerID := uuid.NewString()
	writerVerID := uuid.NewString()
	wfID := uuid.NewString()
	wfVerID := uuid.NewString()

	plannerSavedModel := uuid.NewString()
	writerOverrideModel := uuid.NewString()
	globalModel := uuid.NewString()

	gov := &multiDefGovRepo{
		defsByID: map[string]d.AgentDefinition{
			plannerID: {ID: plannerID, DefinitionKey: "outline_planner", Title: "大纲策划", Enabled: true, CurrentVersionID: &plannerVerID},
			writerID:  {ID: writerID, DefinitionKey: "chapter_writer", Title: "正文主笔", Enabled: true, CurrentVersionID: &writerVerID},
		},
		defVers: map[string]d.DefinitionVersion{
			plannerVerID: {ID: plannerVerID, DefinitionID: plannerID, TaskKinds: []string{"outline_suggest", "chapter_draft"}},
			writerVerID:  {ID: writerVerID, DefinitionID: writerID, TaskKinds: []string{"chapter_draft"}},
		},
		workflows: map[string]d.AgentWorkflow{
			wfID: {ID: wfID, WorkflowKey: "chapter_pipeline", Title: "章节流水线", Enabled: true, CurrentVersionID: &wfVerID},
		},
		wfVers: map[string]d.WorkflowVersion{
			wfVerID: {
				ID:         wfVerID,
				WorkflowID: wfID,
				Manifest: d.WorkflowManifest{
					Nodes: []d.ManifestNode{
						{NodeKey: "structure_plan", Role: "structure", DependsOn: []string{}, Required: true, DefinitionVersionID: &plannerVerID},
						{NodeKey: "draft_chapter", Role: "writer", DependsOn: []string{"structure_plan"}, Required: true, DefinitionVersionID: &writerVerID},
					},
				},
			},
		},
		savedPrefs: map[string][]d.CreatorAgentPreference{
			userID: {
				{DefinitionID: plannerID, ModelID: &plannerSavedModel, ReasoningEffort: "high", ServiceTier: "standard"},
				{DefinitionID: writerID, ModelID: &globalModel, ReasoningEffort: "medium", ServiceTier: "standard"},
			},
		},
	}

	runRepo := &subagentAwareRunRepo{memRunRepo: &memRunRepo{nextSeq: 2}}
	gw := &stubModelGateway{}
	svc, err := NewRunService(runRepo, gov, noopJobsPort{}, gw, noopResourcePort{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}

	p := identity.Principal{TenantID: tenantID, UserID: userID, Audience: "creator", Roles: []string{"creator"}}
	novelID := uuid.NewString()
	view, err := svc.CreateRun(context.Background(), p, d.CreateRunInput{
		TaskKey:         "chapter_draft",
		TaskKind:        "chapter_draft",
		Instruction:     "写第一章",
		DefinitionID:    writerID,
		WorkflowID:      &wfID,
		ModelID:         &globalModel,
		ReasoningEffort: "low",
		Resource:        &d.ResourceRef{ResourceID: novelID, ResourceType: "novel", SourceRevision: 1, NovelID: &novelID},
		AgentOverrides: map[string]d.AgentModelOverride{
			writerID: {
				ModelID:         &writerOverrideModel,
				ReasoningEffort: "off",
			},
		},
	}, uuid.NewString())
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if len(view.Nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(view.Nodes))
	}

	byKey := map[string]d.NodeView{}
	for _, n := range view.Nodes {
		byKey[n.NodeKey] = n
	}

	planNode := byKey["structure_plan"]
	if planNode.ModelID == nil || *planNode.ModelID != plannerSavedModel {
		t.Fatalf("expected planner to inherit saved DB preference model %s, got %v", plannerSavedModel, planNode.ModelID)
	}
	if planNode.ReasoningEffort != "high" || planNode.ThinkingEnabled == nil || !*planNode.ThinkingEnabled {
		t.Fatalf("expected planner thinking high/true, got effort=%q enabled=%v", planNode.ReasoningEffort, planNode.ThinkingEnabled)
	}

	writeNode := byKey["draft_chapter"]
	if writeNode.ModelID == nil || *writeNode.ModelID != writerOverrideModel {
		t.Fatalf("expected writer to use per-run agent_overrides %s, got %v", writerOverrideModel, writeNode.ModelID)
	}
	if writeNode.ReasoningEffort != "off" || writeNode.ThinkingEnabled == nil || *writeNode.ThinkingEnabled {
		t.Fatalf("expected writer thinking off/false, got effort=%q enabled=%v", writeNode.ReasoningEffort, writeNode.ThinkingEnabled)
	}
}

func TestSchedulerUpstreamHandoffAndSubagentDelegation(t *testing.T) {
	mgr := newTestUoWManager(t)
	tenantID := uuid.NewString()
	userID := uuid.NewString()
	runID := uuid.NewString()
	upstreamNodeID := uuid.NewString()
	leadNodeID := uuid.NewString()
	leadDefID := uuid.NewString()
	leadVerID := uuid.NewString()
	subDefID := uuid.NewString()
	subVerID := uuid.NewString()

	askToolID, askVerID := uuid.NewString(), uuid.NewString()
	delToolID, delVerID := uuid.NewString(), uuid.NewString()
	readToolID, readVerID := uuid.NewString(), uuid.NewString()

	subPreferredModel := uuid.NewString()
	leadModel := uuid.NewString()

	gov := &multiDefGovRepo{
		defsByID: map[string]d.AgentDefinition{
			leadDefID: {ID: leadDefID, DefinitionKey: "novel_architect", Title: "架构引导官", Enabled: true, CurrentVersionID: &leadVerID},
			subDefID:  {ID: subDefID, DefinitionKey: "worldview_archivist", Title: "世界观档案员", Enabled: true, CurrentVersionID: &subVerID},
		},
		defsByKey: map[string]d.AgentDefinition{
			"novel_architect":     {ID: leadDefID, DefinitionKey: "novel_architect", Title: "架构引导官", Enabled: true, CurrentVersionID: &leadVerID},
			"worldview_archivist": {ID: subDefID, DefinitionKey: "worldview_archivist", Title: "世界观档案员", Enabled: true, CurrentVersionID: &subVerID},
		},
		defVers: map[string]d.DefinitionVersion{
			leadVerID: {ID: leadVerID, DefinitionID: leadDefID, SystemInstruction: "Lead prompt", ToolVersionIDs: []string{delVerID}},
			subVerID:  {ID: subVerID, DefinitionID: subDefID, SystemInstruction: "Sub prompt", ToolVersionIDs: []string{readVerID, askVerID, delVerID}},
		},
		tools: map[string]d.AgentTool{
			askToolID:  {ID: askToolID, ToolKey: d.ClarificationToolKey, Title: "Ask User", Enabled: true},
			delToolID:  {ID: delToolID, ToolKey: d.SubagentDelegationToolKey, Title: "Delegate", Enabled: true},
			readToolID: {ID: readToolID, ToolKey: "novel_worldview", Title: "Worldview", Enabled: true},
		},
		toolVers: map[string]d.ToolVersion{
			askVerID:  {ID: askVerID, ToolID: askToolID, SideEffect: string(d.SideEffectReadOnly)},
			delVerID:  {ID: delVerID, ToolID: delToolID, SideEffect: string(d.SideEffectReadOnly)},
			readVerID: {ID: readVerID, ToolID: readToolID, SideEffect: string(d.SideEffectReadOnly)},
		},
		savedPrefs: map[string][]d.CreatorAgentPreference{
			userID: {
				{DefinitionID: subDefID, ModelID: &subPreferredModel, ReasoningEffort: "low", ServiceTier: "fast"},
			},
		},
	}

	upstreamText := "第1章核心设定：主角身负隐疾"
	run := &d.AgentRun{
		ID:              runID,
		TenantID:        tenantID,
		Revision:        1,
		OwnerUserID:     userID,
		TaskKind:        "outline_suggest",
		TaskKey:         "outline_suggest",
		PolicyVersionID: uuid.NewString(),
		ApprovalMode:    d.ApprovalModeYOLO,
		Status:          d.RunStatusRunning,
		DeadlineAt:      time.Now().UTC().Add(5 * time.Minute),
	}
	leadCPBytes, _ := json.Marshal(nodeCheckpoint{
		DefinitionID:    leadDefID,
		DefinitionKey:   "novel_architect",
		UserModel:       leadModel,
		ReasoningEffort: "high",
	})
	runRepo := &subagentAwareRunRepo{
		memRunRepo: &memRunRepo{
			run:     run,
			nextSeq: 2,
			artifacts: []*d.AgentArtifact{
				{ID: uuid.NewString(), RunID: runID, NodeID: upstreamNodeID, TextContent: &upstreamText, CreatedAt: time.Now().UTC()},
			},
		},
		nodes: []d.AgentRunNode{
			{ID: upstreamNodeID, RunID: runID, NodeKey: "seed_plan", Role: d.RoleStructure, Status: d.NodeStatusSucceeded},
			{ID: leadNodeID, RunID: runID, NodeKey: "architect_lead", Role: d.RoleSupervisor, DependsOn: []string{"seed_plan"}, Status: d.NodeStatusReady},
		},
	}

	gw := &stubModelGateway{
		reply: func(call int, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
			if call == 1 {
				for _, t := range in.Tools {
					if t.ToolKey == d.ClarificationToolKey || t.ToolKey == d.SubagentDelegationToolKey {
						return nil, d.ErrInvalidConfiguration(map[string]any{"unexpected_tool": t.ToolKey})
					}
				}
				ans := "已完成世界观人物补全"
				return &d.ModelGenerateOutput{FinalText: &ans}, nil
			}
			return nil, nil
		},
	}
	runSvc, err := NewRunService(runRepo, gov, noopJobsPort{}, gw, noopResourcePort{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	sched, err := NewScheduler(runRepo, gov, noopJobsPort{}, gw, &stubToolExecutor{repo: runRepo.memRunRepo}, runSvc, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	handoff := sched.buildUpstreamHandoff(context.Background(), tenantID, runID, []string{"seed_plan"})
	if !strings.Contains(handoff, "主角身负隐疾") || !strings.Contains(handoff, `<upstream_handoff node_key="seed_plan"`) {
		t.Fatalf("expected upstream handoff XML with artifact text, got %q", handoff)
	}

	lease := &d.RunJobLease{TenantID: tenantID, RunID: runID, WorkerID: uuid.NewString(), LeaseEpoch: 1}
	args, _ := json.Marshal(map[string]any{
		"agent_key":       "worldview_archivist",
		"task_prompt":     "补充主角人物档案",
		"context_summary": handoff,
	})
	out, err := sched.executeSubagentDelegation(context.Background(), lease, run, runRepo.nodes[1], nodeCheckpoint{
		DefinitionID:    leadDefID,
		DefinitionKey:   "novel_architect",
		UserModel:       leadModel,
		ReasoningEffort: "high",
	}, d.ToolCall{
		ToolKey:     d.SubagentDelegationToolKey,
		ToolVersion: delVerID,
		Arguments:   args,
	})
	if err != nil {
		t.Fatalf("executeSubagentDelegation: %v", err)
	}
	if !out.Success || !strings.Contains(out.ResultText, subPreferredModel) || !strings.Contains(out.ResultText, "已完成世界观人物补全") {
		t.Fatalf("unexpected subagent output: %+v", out)
	}
	if len(gw.inputs) != 1 || gw.inputs[0].Model != subPreferredModel || gw.inputs[0].ReasoningEffort != "low" {
		t.Fatalf("expected subagent model=%s effort=low, got inputs=%+v", subPreferredModel, gw.inputs)
	}
	if len(runRepo.nodes) != 3 || runRepo.nodes[2].Status != d.NodeStatusSucceeded {
		t.Fatalf("expected persisted succeeded subagent child node, got %+v", runRepo.nodes)
	}
	// Self-delegation must return structured ok=false without crashing parent run.
	selfArgs, _ := json.Marshal(map[string]any{"agent_key": "novel_architect", "task_prompt": "loop"})
	selfOut, err := sched.executeSubagentDelegation(context.Background(), lease, run, runRepo.nodes[1], nodeCheckpoint{
		DefinitionID:  leadDefID,
		DefinitionKey: "novel_architect",
	}, d.ToolCall{ToolKey: d.SubagentDelegationToolKey, Arguments: selfArgs})
	if err != nil || !selfOut.Success || !strings.Contains(selfOut.ResultText, `"ok":false`) {
		t.Fatalf("expected graceful ok=false self-delegation guard, got %+v err=%v", selfOut, err)
	}
	_ = uow.InTransaction(context.Background())
	_ = leadCPBytes
}

func TestSchedulerListSubagentsExcludesSelfAndFiltersRole(t *testing.T) {
	mgr := newTestUoWManager(t)
	tenantID := uuid.NewString()
	chiefID, chiefVerID := uuid.NewString(), uuid.NewString()
	archivistID, archivistVerID := uuid.NewString(), uuid.NewString()
	writerID, writerVerID := uuid.NewString(), uuid.NewString()
	disabledID, disabledVerID := uuid.NewString(), uuid.NewString()

	gov := &multiDefGovRepo{
		defsByID: map[string]d.AgentDefinition{
			chiefID:     {ID: chiefID, DefinitionKey: "chief_orchestrator", Title: "总控编排官", Enabled: true, NodeRole: "supervisor", IsOrchestrator: true, IsDefaultOrchestrator: true, CurrentVersionID: &chiefVerID},
			archivistID: {ID: archivistID, DefinitionKey: "novel_architect", Title: "小说架构引导官", Enabled: true, NodeRole: "supervisor", IsOrchestrator: true, CurrentVersionID: &archivistVerID},
			writerID:    {ID: writerID, DefinitionKey: "chapter_writer", Title: "长篇正文主笔", Enabled: true, NodeRole: "writer", CurrentVersionID: &writerVerID},
			disabledID:  {ID: disabledID, DefinitionKey: "disabled_bot", Title: "停用角色", Enabled: false, NodeRole: "writer", CurrentVersionID: &disabledVerID},
		},
		defVers: map[string]d.DefinitionVersion{
			chiefVerID:     {ID: chiefVerID, DefinitionID: chiefID, TaskKinds: []string{"outline_suggest"}},
			archivistVerID: {ID: archivistVerID, DefinitionID: archivistID, TaskKinds: []string{"outline_suggest", "worldview_suggest"}},
			writerVerID:    {ID: writerVerID, DefinitionID: writerID, TaskKinds: []string{"chapter_draft"}},
			disabledVerID:  {ID: disabledVerID, DefinitionID: disabledID, TaskKinds: []string{"chapter_draft"}},
		},
	}
	runRepo := &subagentAwareRunRepo{memRunRepo: &memRunRepo{nextSeq: 2}}
	gw := &stubModelGateway{}
	runSvc, err := NewRunService(runRepo, gov, noopJobsPort{}, gw, noopResourcePort{}, mgr)
	if err != nil {
		t.Fatalf("NewRunService: %v", err)
	}
	sched, err := NewScheduler(runRepo, gov, noopJobsPort{}, gw, &stubToolExecutor{repo: runRepo.memRunRepo}, runSvc, mgr)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	lease := &d.RunJobLease{TenantID: tenantID, RunID: uuid.NewString(), WorkerID: uuid.NewString(), LeaseEpoch: 1}
	cp := nodeCheckpoint{DefinitionID: chiefID, DefinitionKey: "chief_orchestrator"}

	outAll, err := sched.executeListSubagents(context.Background(), lease, cp, d.ToolCall{ToolKey: d.SubagentListToolKey, Arguments: json.RawMessage(`{}`)})
	if err != nil {
		t.Fatalf("executeListSubagents: %v", err)
	}
	if !outAll.Success || !strings.Contains(outAll.ResultText, `"count":2`) || strings.Contains(outAll.ResultText, "chief_orchestrator") || strings.Contains(outAll.ResultText, "disabled_bot") || !strings.Contains(outAll.ResultText, "novel_architect") {
		t.Fatalf("unexpected list_subagents result: %s", outAll.ResultText)
	}

	outRole, err := sched.executeListSubagents(context.Background(), lease, cp, d.ToolCall{ToolKey: d.SubagentListToolKey, Arguments: json.RawMessage(`{"role_filter":"writer"}`)})
	if err != nil {
		t.Fatalf("executeListSubagents role_filter: %v", err)
	}
	if !outRole.Success || !strings.Contains(outRole.ResultText, `"count":1`) || !strings.Contains(outRole.ResultText, "chapter_writer") || strings.Contains(outRole.ResultText, "novel_architect") {
		t.Fatalf("unexpected filtered list_subagents result: %s", outRole.ResultText)
	}
}
