package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
)

const (
	MaxActiveRunsPerOwner = 3
	MaxInstructionLen     = 8000
	DefaultRunDeadline    = 30 * time.Minute
)

// RunService coordinates agent run lifecycles, execution, and termination.
type RunService struct {
	repo           d.RunRepository
	govRepo        d.GovernanceRepository
	prefsRepo      d.CreatorPreferenceRepository
	modelValidator d.ModelPreferenceValidator
	jobs           d.JobsPort
	gateway        d.ModelGatewayPort
	resources      d.TaskResourcePort
	manager        *uow.Manager
}

// SetModelPreferenceValidator configures optional model capability validation for creator preferences.
func (s *RunService) SetModelPreferenceValidator(v d.ModelPreferenceValidator) {
	if s != nil {
		s.modelValidator = v
	}
}

// NewRunService constructs a RunService instance.
func NewRunService(
	repo d.RunRepository,
	govRepo d.GovernanceRepository,
	jobs d.JobsPort,
	gateway d.ModelGatewayPort,
	resources d.TaskResourcePort,
	manager *uow.Manager,
) (*RunService, error) {
	if repo == nil {
		return nil, errors.New("agent run service: run repository required")
	}
	if jobs == nil {
		return nil, errors.New("agent run service: jobs port required")
	}
	if manager == nil {
		return nil, errors.New("agent run service: uow manager required")
	}
	prefsRepo, _ := govRepo.(d.CreatorPreferenceRepository)
	return &RunService{
		repo:      repo,
		govRepo:   govRepo,
		prefsRepo: prefsRepo,
		jobs:      jobs,
		gateway:   gateway,
		resources: resources,
		manager:   manager,
	}, nil
}

// AuthorizeCreator ensures the principal is an authenticated creator.
func (s *RunService) AuthorizeCreator(p identity.Principal) error {
	if p.Audience != "creator" {
		return d.ErrForbidden()
	}
	for _, r := range p.Roles {
		if r == "creator" {
			return nil
		}
	}
	return d.ErrForbidden()
}

func validateRunResourceAndMode(p identity.Principal, in d.CreateRunInput) (*d.ResourceRef, d.ApprovalMode, error) {
	approvalMode, ok := d.NormalizeApprovalMode(in.ApprovalMode)
	if !ok {
		return nil, "", d.ErrValidationFailed(map[string]any{"reason": "invalid approval_mode"})
	}
	var res *d.ResourceRef
	if in.Resource == nil {
		res = &d.ResourceRef{
			ResourceID:     p.UserID,
			ResourceType:   "workspace",
			SourceRevision: 1,
		}
	} else {
		copied := *in.Resource
		if copied.ResourceType == "workspace" {
			if strings.TrimSpace(copied.ResourceID) == "" {
				copied.ResourceID = p.UserID
			}
			if copied.SourceRevision <= 0 {
				copied.SourceRevision = 1
			}
		}
		if copied.NovelID != nil && strings.TrimSpace(*copied.NovelID) == "" {
			copied.NovelID = nil
		}
		res = &copied
	}
	if !scope.ValidID(res.ResourceID) {
		return nil, "", d.ErrValidationFailed(map[string]any{"reason": "valid resource reference is required"})
	}
	if res.NovelID != nil && !scope.ValidID(*res.NovelID) {
		return nil, "", d.ErrValidationFailed(map[string]any{"reason": "invalid novel_id"})
	}
	if in.TaskKind != string(d.TaskKindInspirationAnalyze) && res.ResourceType != "workspace" {
		if res.NovelID == nil || !scope.ValidID(*res.NovelID) {
			return nil, "", d.ErrValidationFailed(map[string]any{"reason": "novel_id is required for this task_kind"})
		}
	}
	return res, approvalMode, nil
}

// AuthorizeCreateRun checks the current creator can still access a run source.
// It intentionally does not inspect any optimistic revision: replays must not
// be rejected by a CAS value before the idempotency record is consulted.
func (s *RunService) AuthorizeCreateRun(ctx context.Context, p identity.Principal, in d.CreateRunInput) error {
	if err := s.AuthorizeCreator(p); err != nil {
		return err
	}
	res, _, err := validateRunResourceAndMode(p, in)
	if err != nil {
		return err
	}
	if s.resources == nil {
		return d.ErrInvalidConfiguration(map[string]any{"reason": "task resource authorizer is required"})
	}
	return s.resources.AuthorizeResource(ctx, p, res)
}

// CreateRun validates prerequisites, freezes policies/DAG, and enqueues a new run.
func (s *RunService) CreateRun(ctx context.Context, p identity.Principal, in d.CreateRunInput, idempotencyKey string) (*d.RunView, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}

	// Validate instruction
	if length := utf8.RuneCountInString(in.Instruction); length < 1 || length > MaxInstructionLen {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "instruction must be between 1 and 8000 codepoints"})
	}

	// Validate task_kind and task_key
	if !d.IsCreatorTaskKind(in.TaskKind) || (in.TaskPolicyVersionID == "" && in.TaskKey == "") || (in.TaskPolicyVersionID != "" && !scope.ValidID(in.TaskPolicyVersionID)) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "task_kind and published task policy are required"})
	}

	// Resource and approval mode validation
	res, approvalMode, err := validateRunResourceAndMode(p, in)
	if err != nil {
		return nil, err
	}

	// Selection bounds and digest must be frozen with the chapter revision.
	if selection := res.Selection; selection != nil {
		if res.ResourceType != "chapter" || selection.StartOffset < 0 || selection.EndOffset <= selection.StartOffset || selection.EndOffset > 200000 ||
			res.SourceHash == nil || selection.SourceHash != *res.SourceHash {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid chapter selection binding"})
		}
	}
	// Verify and prepare source snapshot
	sourceRevision := res.SourceRevision
	sourceHash := ""
	if s.resources != nil {
		rev, hash, err := s.resources.PrepareExecution(ctx, p, in.TaskKind, res)
		if err != nil {
			return nil, err
		}
		sourceRevision = rev
		sourceHash = hash
	} else if res.SourceHash != nil {
		sourceHash = *res.SourceHash
	}

	// Validate definition
	if !scope.ValidID(in.DefinitionID) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid definition_id"})
	}
	if s.govRepo == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "agent governance repository is required"})
	}
	def, defVer, err := s.govRepo.GetDefinition(ctx, p.TenantID, in.DefinitionID)
	if err != nil {
		return nil, err
	}
	if def == nil || !def.Enabled || def.CurrentVersionID == nil || defVer == nil || defVer.ID != *def.CurrentVersionID {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "definition is not enabled or published"})
	}
	allowedTaskKind := false
	for _, taskKind := range defVer.TaskKinds {
		if taskKind == in.TaskKind {
			allowedTaskKind = true
			break
		}
	}
	if !allowedTaskKind {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "task_kind is not enabled for definition"})
	}
	defVerID := def.CurrentVersionID

	// Prepare workflow & nodes
	var wfVerID *string
	var manifestNodes []d.ManifestNode
	if in.WorkflowID != nil && *in.WorkflowID != "" {
		if !scope.ValidID(*in.WorkflowID) {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid workflow_id"})
		}
		if s.govRepo != nil {
			wf, wfVer, err := s.govRepo.GetWorkflow(ctx, p.TenantID, *in.WorkflowID)
			if err != nil {
				return nil, err
			}
			if wf == nil || !wf.Enabled || wf.CurrentVersionID == nil || wfVer == nil || wfVer.ID != *wf.CurrentVersionID {
				return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "workflow is not enabled or published"})
			}
			if err := d.ValidateDAG(wfVer.Manifest); err != nil {
				return nil, err
			}
			wfVerID = wf.CurrentVersionID
			manifestNodes = wfVer.Manifest.Nodes
		}
	}

	// A workflow omitted by the current request contract uses one definition-bound root node.
	if len(manifestNodes) == 0 {
		rootRole := string(d.InferNodeRoleFromTaskKinds(def.IsOrchestrator, defVer.TaskKinds))
		if normalizedRole, rErr := d.NormalizeNodeRole(def.NodeRole, def.IsOrchestrator, defVer.TaskKinds); rErr == nil && def.NodeRole != "" {
			rootRole = normalizedRole
		}
		manifestNodes = []d.ManifestNode{
			{
				NodeKey:             "root",
				Role:                rootRole,
				DependsOn:           []string{},
				Required:            true,
				DefinitionVersionID: defVerID,
			},
		}
	}

	// Freeze the actual published LLM policy version into the run. A random
	// placeholder would violate the policy foreign key and make replay opaque.
	if s.gateway == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "model gateway is not configured"})
	}
	runID := uuid.NewString()
	now := time.Now().UTC()
	deadLine := now.Add(DefaultRunDeadline)

	novelIDStr := ""
	if res.NovelID != nil {
		novelIDStr = strings.TrimSpace(*res.NovelID)
	}
	effWS := s.loadEffectiveWorkspacePreferences(ctx, p.TenantID, p.UserID, novelIDStr)
	if in.ApprovalMode == "" && effWS.ApprovalMode != "" {
		if normMode, ok := d.NormalizeApprovalMode(effWS.ApprovalMode); ok {
			approvalMode = normMode
		}
	}
	if (in.ModelID == nil || strings.TrimSpace(*in.ModelID) == "") &&
		(in.ModelKey == nil || strings.TrimSpace(*in.ModelKey) == "") &&
		effWS.LeadModelID != nil && strings.TrimSpace(*effWS.LeadModelID) != "" {
		m := strings.TrimSpace(*effWS.LeadModelID)
		in.ModelID = &m
	}
	if in.ReasoningEffort == "" && effWS.ReasoningEffort != "" {
		in.ReasoningEffort = effWS.ReasoningEffort
	}
	if in.ThinkingEnabled == nil && effWS.ThinkingEnabled != nil {
		v := *effWS.ThinkingEnabled
		in.ThinkingEnabled = &v
	}
	if in.ServiceTier == "" && effWS.ServiceTier != "" {
		in.ServiceTier = effWS.ServiceTier
	}
	if in.Temperature == nil && effWS.Temperature != nil {
		v := *effWS.Temperature
		in.Temperature = &v
	}
	decisionModelID := in.DecisionModelID
	if (decisionModelID == nil || strings.TrimSpace(*decisionModelID) == "") && effWS.DecisionModelID != nil {
		v := *effWS.DecisionModelID
		decisionModelID = &v
	}
	webSearchEnabled := true
	if effWS.WebSearchEnabled != nil {
		webSearchEnabled = *effWS.WebSearchEnabled
	}
	if in.WebSearchEnabled != nil {
		webSearchEnabled = *in.WebSearchEnabled
	}
	mcpEnabled := true
	if effWS.McpEnabled != nil {
		mcpEnabled = *effWS.McpEnabled
	}
	if in.McpEnabled != nil {
		mcpEnabled = *in.McpEnabled
	}
	maxBudgetMicros := in.MaxBudgetMicros
	if maxBudgetMicros == nil && effWS.MaxBudgetMicros != nil {
		v := *effWS.MaxBudgetMicros
		maxBudgetMicros = &v
	}

	run := &d.AgentRun{
		ID:                     runID,
		TenantID:               p.TenantID,
		CreatedAt:              now,
		UpdatedAt:              now,
		Revision:               1,
		OwnerUserID:            p.UserID,
		OwnerSessionID:         p.SessionID,
		Kind:                   "creator",
		TaskKind:               in.TaskKind,
		TaskKey:                in.TaskKey,
		ResourceType:           &res.ResourceType,
		ResourceID:             &res.ResourceID,
		NovelID:                res.NovelID,
		SourceRevision:         &sourceRevision,
		SourceHash:             &sourceHash,
		Selection:              res.Selection,
		SelectionScopeVerified: true,
		Instruction:            in.Instruction,
		DefinitionVersionID:    defVerID,
		WorkflowVersionID:      wfVerID,
		PolicyVersionID:        "",
		ApprovalMode:           approvalMode,
		AgentOverrides:         in.AgentOverrides,
		DecisionModelID:        decisionModelID,
		Temperature:            in.Temperature,
		WebSearchEnabled:       webSearchEnabled,
		McpEnabled:             mcpEnabled,
		MaxBudgetMicros:        maxBudgetMicros,
		Status:                 d.RunStatusQueued,
		NextSeq:                2, // Seq 1 is run.started
		RetainedFromSeq:        1,
		DeadlineAt:             deadLine,
		Retryable:              false,
		UsageReceiptIDs:        []string{},
	}

	// Build nodes with per-agent model & thinking resolution
	savedPrefs := s.loadCreatorPreferencesMap(ctx, p.TenantID, p.UserID, novelIDStr)
	type resolvedDefMeta struct {
		id  string
		key string
	}
	defMetaByVer := make(map[string]resolvedDefMeta)
	if defVerID != nil {
		defMetaByVer[*defVerID] = resolvedDefMeta{id: def.ID, key: def.DefinitionKey}
	}

	nodes := make([]d.AgentRunNode, 0, len(manifestNodes))
	for _, mn := range manifestNodes {
		nodeStatus := d.NodeStatusPending
		if len(mn.DependsOn) == 0 {
			nodeStatus = d.NodeStatusReady
		}

		nodeDefID := ""
		nodeDefKey := ""
		if mn.DefinitionVersionID != nil && *mn.DefinitionVersionID != "" {
			verID := *mn.DefinitionVersionID
			if cached, ok := defMetaByVer[verID]; ok {
				nodeDefID, nodeDefKey = cached.id, cached.key
			} else if s.govRepo != nil {
				if dv, dvErr := s.govRepo.GetDefinitionVersion(ctx, p.TenantID, verID); dvErr == nil && dv != nil {
					if nodeDef, _, dErr := s.govRepo.GetDefinition(ctx, p.TenantID, dv.DefinitionID); dErr == nil && nodeDef != nil {
						nodeDefID, nodeDefKey = nodeDef.ID, nodeDef.DefinitionKey
					} else {
						nodeDefID = dv.DefinitionID
					}
					defMetaByVer[verID] = resolvedDefMeta{id: nodeDefID, key: nodeDefKey}
				}
			}
		}

		initCP := resolveNodeCheckpointConfig(nodeDefID, nodeDefKey, mn.NodeKey, in, savedPrefs)
		if mn.DefinitionVersionID != nil {
			ver := defVer
			if *mn.DefinitionVersionID != defVer.ID {
				ver, err = s.govRepo.GetDefinitionVersion(ctx, p.TenantID, *mn.DefinitionVersionID)
				if err != nil {
					return nil, err
				}
			}
			if ver == nil {
				return nil, d.ErrInvalidConfiguration(nil)
			}
			for _, v := range ver.ToolVersionIDs {
				tool, _, e := s.govRepo.GetToolVersion(ctx, p.TenantID, v)
				if e != nil {
					return nil, e
				}
				if tool == nil {
					return nil, d.ErrInvalidConfiguration(nil)
				}
				if tool.ToolKey == d.SubagentDelegationToolKey || tool.ToolKey == d.SubagentListToolKey {
					initCP.Delegates, e = freezeDelegates(ctx, s.govRepo, p.TenantID, nodeDefKey, ver.ToolVersionIDs)
					if e != nil {
						return nil, e
					}
					break
				}
			}
		}
		checkpointBytes := []byte("{}")
		if initCP.DefinitionID != "" || initCP.DefinitionKey != "" || initCP.UserModel != "" ||
			initCP.ThinkingEnabled != nil || initCP.ReasoningEffort != "" || initCP.ServiceTier != "" || initCP.FastMode {
			if b, mErr := json.Marshal(initCP); mErr == nil {
				checkpointBytes = b
			}
		}

		nodes = append(nodes, d.AgentRunNode{
			ID:                  uuid.NewString(),
			TenantID:            p.TenantID,
			CreatedAt:           now,
			UpdatedAt:           now,
			Revision:            1,
			RunID:               runID,
			NodeKey:             mn.NodeKey,
			Role:                d.NodeRole(mn.Role),
			DependsOn:           mn.DependsOn,
			InputBindings:       append([]d.Binding(nil), mn.InputBindings...),
			Required:            mn.Required,
			DefinitionVersionID: mn.DefinitionVersionID,
			ToolVersionID:       mn.ToolVersionID,
			Status:              nodeStatus,
			Phase:               d.NodePhaseThink,
			Iteration:           0,
			Attempt:             0,
			FencingToken:        0,
			JobEpoch:            0,
			NextAttemptAt:       now,
			Checkpoint:          checkpointBytes,
		})
	}

	// In single UoW transaction: enqueue job, create run + nodes + run.started event
	err = s.manager.Within(ctx, func(tx context.Context) error {
		// The lock, count, job and Run share one transaction even when the
		// caller already opened the HTTP idempotency unit of work.
		active, err := s.repo.LockAndCountActiveRunsByOwner(tx, p.TenantID, p.UserID)
		if err != nil {
			return err
		}
		if active >= MaxActiveRunsPerOwner {
			return d.ErrRunCapacityExceeded(map[string]any{"active_runs": active, "limit": MaxActiveRunsPerOwner})
		}
		var policyVersionID string
		if in.TaskPolicyVersionID != "" {
			resolver, ok := s.gateway.(d.CreatorPolicyPort)
			if !ok {
				return d.ErrInvalidConfiguration(map[string]any{"reason": "creator policy resolver is unavailable"})
			}
			policy, err := resolver.LockCreatorTaskPolicy(tx, p, in.TaskPolicyVersionID, in.TaskKind)
			if err != nil {
				return err
			}
			policyVersionID = policy.PolicyVersionID
			run.TaskKey = policy.TaskKey
		} else {
			// Internal maintenance callers retain the legacy task-key boundary.
			// Creator HTTP requires an explicit immutable version before dispatch.
			var err error
			policyVersionID, err = s.gateway.ResolvePolicy(tx, p.TenantID, in.TaskKey)
			if err != nil {
				return err
			}
		}
		if policyVersionID == "" {
			return d.ErrInvalidConfiguration(map[string]any{"reason": "enabled llm policy is required for task_key"})
		}
		run.PolicyVersionID = policyVersionID
		jobID, err := s.jobs.EnqueueRunJob(tx, p, runID)
		if err != nil {
			return err
		}
		run.PlatformJobID = jobID

		if err := s.repo.CreateRun(tx, p.TenantID, run, nodes); err != nil {
			return err
		}
		// Pin the frozen policy version on the LLM-owned ledger inside the
		// same UoW so deletion refusal never reads Agent private tables.
		if err := s.gateway.RecordPolicyVersionReference(tx, p.TenantID, policyVersionID, "run", runID); err != nil {
			return err
		}

		// Initial event: run.started
		payload, _ := json.Marshal(d.RunStartedPayload{
			ModelID:  nil,
			TaskKind: in.TaskKind,
		})
		startEvent := &d.AgentRunEvent{
			ID:        uuid.NewString(),
			TenantID:  p.TenantID,
			CreatedAt: now,
			UpdatedAt: now,
			RunID:     runID,
			Seq:       1,
			EventName: "run.started",
			Payload:   payload,
			ExpiresAt: now.Add(7 * 24 * time.Hour),
		}
		return s.repo.AppendEvent(tx, p.TenantID, startEvent)
	})
	if err != nil {
		return nil, err
	}

	return s.buildRunView(run, nodes), nil
}

// GetRun fetches a run and its nodes for the owner.
func (s *RunService) GetRun(ctx context.Context, p identity.Principal, runID string) (*d.RunView, error) {
	if !uow.InTransaction(ctx) {
		var view *d.RunView
		err := s.manager.WithinReadSnapshot(ctx, func(tx context.Context) (err error) { view, err = s.GetRun(tx, p, runID); return err })
		return view, err
	}
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(runID) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid run_id"})
	}

	run, nodes, err := s.repo.GetRun(ctx, p.TenantID, runID)
	if err != nil {
		return nil, err
	}
	if run.OwnerUserID != p.UserID && p.Audience != "admin" {
		return nil, d.ErrNotFound()
	}

	view := s.buildRunView(run, nodes)
	view.PendingQuestions, err = s.repo.ListOpenQuestions(ctx, p.TenantID, runID)
	if err != nil {
		return nil, err
	}
	view.AnsweredQuestions, err = s.repo.ListAnsweredQuestions(ctx, p.TenantID, runID)
	if err != nil {
		return nil, err
	}
	if s.resources == nil {
		return nil, d.ErrNotFound()
	}
	if err := s.resources.AuthorizeResource(ctx, p, view.Resource); err != nil {
		return nil, err
	}
	return view, nil
}

// ListRuns lists runs belonging to the creator.
func (s *RunService) ListRuns(ctx context.Context, p identity.Principal, status string, query d.ListQuery) ([]d.RunSummaryView, *string, bool, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, nil, false, err
	}
	items, cursor, more, err := s.repo.ListRunsByOwner(ctx, p.TenantID, p.UserID, status, query)
	if err != nil {
		return nil, nil, false, err
	}
	visible := make([]d.RunSummaryView, 0, len(items))
	for _, item := range items {
		if err := s.AuthorizeRun(ctx, p, item.ID); err != nil {
			if hiddenResource(err) {
				continue
			}
			return nil, nil, false, err
		}
		visible = append(visible, item)
	}
	return visible, cursor, more, nil
}

// CancelRun handles user cancellation of a run.
func (s *RunService) CancelRun(ctx context.Context, p identity.Principal, runID string, in d.CancelRunInput, idempotencyKey string) (*d.RunView, error) {
	if err := s.AuthorizeCreator(p); err != nil {
		return nil, err
	}
	if !scope.ValidID(runID) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid run_id"})
	}

	run, nodes, err := s.repo.GetRun(ctx, p.TenantID, runID)
	if err != nil {
		return nil, err
	}
	if run.OwnerUserID != p.UserID {
		return nil, d.ErrNotFound()
	}

	if s.resources == nil {
		return nil, d.ErrNotFound()
	}
	if err = s.resources.AuthorizeResource(ctx, p, s.buildRunView(run, nil).Resource); err != nil {
		return nil, err
	}

	// Idempotent completion if already in terminal state
	if run.Status.IsTerminal() {
		return s.buildRunView(run, nodes), nil
	}

	// Check expected revision
	if in.ExpectedRevision > 0 && in.ExpectedRevision != run.Revision {
		return nil, d.ErrVersionConflict(map[string]any{
			"current_revision":  run.Revision,
			"expected_revision": in.ExpectedRevision,
		})
	}

	terminated, err := s.Terminate(ctx, p.TenantID, runID, run.Revision, d.RunStatusCancelled, "user_requested", "", false, nil)
	if err != nil {
		return nil, err
	}
	nodes, err = s.repo.ListNodes(ctx, p.TenantID, runID)
	if err != nil {
		return nil, err
	}
	return s.buildRunView(terminated, nodes), nil
}

// Terminate is the single CAS entry point for transitioning a run to a terminal state (succeeded, failed, cancelled).
func (s *RunService) Terminate(
	ctx context.Context,
	tenantID, runID string,
	expectedRev int64,
	targetStatus d.RunStatus,
	reason, errorCode string,
	retryable bool,
	receiptIDs []string,
) (*d.AgentRun, error) {
	if !targetStatus.IsTerminal() {
		return nil, fmt.Errorf("target status %s is not terminal", targetStatus)
	}

	var terminatedRun *d.AgentRun
	err := s.manager.Within(ctx, func(tx context.Context) error {
		binding, err := s.repo.GetRunOnly(tx, tenantID, runID)
		if err != nil {
			return err
		}
		if err = s.jobs.LockRunJobCommand(tx, tenantID, binding.PlatformJobID); err != nil {
			return err
		}
		// 1. CAS update run status to terminal
		terminatedRun, err = s.repo.TerminateRun(tx, tenantID, runID, expectedRev, targetStatus, reason, errorCode, retryable, receiptIDs)
		if err != nil {
			return err
		}

		if err = s.repo.CloseQuestions(tx, tenantID, runID, "cancelled"); err != nil {
			return err
		}
		if err = closePendingApprovals(tx, s.repo, tenantID, runID); err != nil {
			return err
		}
		// 2. Cascade cancel incomplete nodes
		nodes, err := s.repo.ListNodes(tx, tenantID, runID)
		if err != nil {
			return err
		}
		for _, node := range nodes {
			if !node.Status.IsTerminal() {
				if err = s.repo.UpdateNodeStatus(tx, tenantID, node.ID, node.Revision, d.NodeStatusCancelled); err != nil {
					return err
				}
			}
		}

		// 3. Complete platform job
		jobCode := errorCode
		if jobCode == "" {
			jobCode = reason
		}
		if s.jobs != nil && terminatedRun.PlatformJobID != "" {
			if err = s.jobs.CancelRunJobCommand(tx, tenantID, terminatedRun.PlatformJobID, jobCode); err != nil {
				return err
			}
		}

		// 4. Allocate next seq and write the unique terminal event
		seq, err := s.repo.AllocateNextSeq(tx, tenantID, runID)
		if err != nil {
			return err
		}

		now := time.Now().UTC()
		var eventName string
		var payloadBytes []byte

		switch targetStatus {
		case d.RunStatusSucceeded:
			eventName = "run.succeeded"
			payloadBytes, _ = json.Marshal(d.RunSucceededPayload{
				ArtifactIDs: []string{},
				Revision:    terminatedRun.Revision,
			})
		case d.RunStatusFailed:
			eventName = "run.failed"
			payloadBytes, _ = json.Marshal(d.RunFailedPayload{
				Code:      errorCode,
				Retryable: retryable,
				Revision:  terminatedRun.Revision,
			})
		case d.RunStatusCancelled:
			eventName = "run.cancelled"
			cancelReason := reason
			if cancelReason == "" {
				cancelReason = "user_requested"
			}
			payloadBytes, _ = json.Marshal(d.RunCancelledPayload{
				Reason:   cancelReason,
				Revision: terminatedRun.Revision,
			})
		}

		terminalEvent := &d.AgentRunEvent{
			ID:        uuid.NewString(),
			TenantID:  tenantID,
			CreatedAt: now,
			UpdatedAt: now,
			RunID:     runID,
			Seq:       seq,
			EventName: eventName,
			Payload:   payloadBytes,
			ExpiresAt: now.Add(7 * 24 * time.Hour),
		}

		return s.repo.AppendEvent(tx, tenantID, terminalEvent)
	})
	if err != nil {
		return nil, err
	}
	return terminatedRun, nil
}

func (s *RunService) buildRunView(run *d.AgentRun, nodes []d.AgentRunNode) *d.RunView {
	nodeViews := make([]d.NodeView, 0, len(nodes))
	for _, n := range nodes {
		nv := d.NodeView{
			ID:           n.ID,
			Revision:     n.Revision,
			CreatedAt:    n.CreatedAt,
			UpdatedAt:    n.UpdatedAt,
			RunID:        n.RunID,
			NodeKey:      n.NodeKey,
			Role:         n.Role,
			DependsOn:    n.DependsOn,
			Status:       n.Status,
			Phase:        n.Phase,
			Iteration:    n.Iteration,
			Attempt:      n.Attempt,
			InputTokens:  n.InputTokens,
			OutputTokens: n.OutputTokens,
			CostMicros:   n.CostMicros,
			ModelUsed:    n.ModelUsed,
			RSIRounds:    n.RSIRounds,
			RSIScores:    n.RSIScores,
			ErrorCode:    n.ErrorCode,
			StartedAt:    n.StartedAt,
			FinishedAt:   n.FinishedAt,
		}
		if len(n.Checkpoint) > 0 {
			var cp nodeCheckpoint
			if json.Unmarshal(n.Checkpoint, &cp) == nil {
				nv.ParentNodeID = strings.TrimSpace(cp.ParentNodeID)
				nv.DefinitionKey = cp.DefinitionKey
				if nv.ModelUsed != "" && nv.ModelID == nil {
					m := nv.ModelUsed
					nv.ModelID = &m
				} else if cp.UserModel != "" {
					m := cp.UserModel
					nv.ModelID = &m
				}
				nv.ThinkingEnabled = cp.ThinkingEnabled
				nv.ReasoningEffort = cp.ReasoningEffort
				nv.ServiceTier = cp.ServiceTier
			}
		}
		nodeViews = append(nodeViews, nv)
	}

	var resRef *d.ResourceRef
	if run.ResourceID != nil && run.ResourceType != nil && run.SourceRevision != nil {
		resRef = &d.ResourceRef{
			ResourceID:             *run.ResourceID,
			ResourceType:           *run.ResourceType,
			SourceRevision:         *run.SourceRevision,
			NovelID:                run.NovelID,
			SourceHash:             run.SourceHash,
			Selection:              run.Selection,
			SelectionScopeVerified: run.SelectionScopeVerified,
		}
	}

	return &d.RunView{
		PendingQuestions:    []d.Question{},
		AnsweredQuestions:   []d.AnsweredQuestionView{},
		ID:                  run.ID,
		Revision:            run.Revision,
		CreatedAt:           run.CreatedAt,
		UpdatedAt:           run.UpdatedAt,
		OwnerUserID:         run.OwnerUserID,
		Kind:                run.Kind,
		TaskKind:            run.TaskKind,
		TaskKey:             run.TaskKey,
		Resource:            resRef,
		Instruction:         run.Instruction,
		Status:              run.Status,
		ApprovalMode:        run.ApprovalMode,
		PolicyVersionID:     run.PolicyVersionID,
		DefinitionVersionID: run.DefinitionVersionID,
		WorkflowVersionID:   run.WorkflowVersionID,
		ContextAssembly:     run.ContextAssembly,
		Nodes:               nodeViews,
		ErrorCode:           run.ErrorCode,
		DeadlineAt:          run.DeadlineAt,
		StartedAt:           run.StartedAt,
		FinishedAt:          run.FinishedAt,
		TerminalReason:      run.TerminalReason,
		Retryable:           run.Retryable,
	}
}

func HashString(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}
