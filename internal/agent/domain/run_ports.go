package domain

import (
	"context"
	"encoding/json"
	"time"

	"InkLore/internal/platform/identity"
)

// RunJobLease captures the active lease on a platform job for an agent run.
type RunJobLease struct {
	TenantID   string
	JobID      string
	WorkerID   string
	LeaseEpoch int64
	RunID      string
	Recovered  bool
}

// JobsPort defines the boundary to platform_jobs for agent run scheduling.
type JobsPort interface {
	WatchRunJobCancellation(*RunJobLease) (<-chan struct{}, func())
	RunJobCancelled(context.Context, *RunJobLease) (bool, error)
	WithRunJobLease(context.Context, *RunJobLease, func(context.Context) error) error
	LockRunJobCommand(context.Context, string, string) error
	EnqueueRunJob(ctx context.Context, p identity.Principal, runID string) (string, error)
	ClaimRunJob(ctx context.Context, workerID string) (*RunJobLease, error)
	HeartbeatRunJob(ctx context.Context, lease *RunJobLease) error
	SuspendRunJob(ctx context.Context, lease *RunJobLease, wakeAt time.Time) error
	WakeRunJob(ctx context.Context, tenantID, jobID string) error
	CompleteRunJob(ctx context.Context, lease *RunJobLease, state, code string) error
	CancelRunJobCommand(ctx context.Context, tenantID, jobID string, code string) error
}

// ModelToolCall represents a tool call recorded inside a multi-turn assistant message.
type ModelToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// ModelMessage represents a structured multi-turn conversation message (assistant/tool/user).
type ModelMessage struct {
	Role       string          `json:"role"`
	Content    string          `json:"content,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
	ToolName   string          `json:"tool_name,omitempty"`
	ToolCalls  []ModelToolCall `json:"tool_calls,omitempty"`
}

// ModelGenerateInput is the input for Think phase model generation.
type ModelGenerateInput struct {
	OnTextChunk         func(string) error `json:"-"`
	ExecutionKey        string
	TenantID            string
	OwnerUserID         string
	RunID               string
	NodeKey             string
	TaskKey             string
	PolicyVersionID     string
	Model               string
	SystemInstruction   string
	UserInstruction     string
	ContextText         string
	Messages            []ModelMessage
	StepMessages        []ModelMessage
	Tools               []ToolView
	ToolChoice          any
	ParallelToolCalls   *bool
	ThinkingEnabled     *bool
	ReasoningEffort     string
	ServiceTier         string
	FastMode            bool
	MaxOutputTokens     int
	Temperature         float64
	ExplicitTemperature *float64
}

// ToolCall represents a requested tool call from the model.
type ToolCall struct {
	InvocationID string
	ToolKey      string
	ToolVersion  string
	Arguments    json.RawMessage
}

// ModelGenerateOutput is the result from the model.
type ModelGenerateOutput struct {
	FinalText        *string
	ReasoningSummary *string
	ToolCalls        []ToolCall
	InputTokens      int64
	OutputTokens     int64
	CachedTokens     int64
	ContextWindow    int64
	CostMicros       int64
	Estimated        bool
	ModelUsed        string
	UsageReceiptID   *string
}

// ModelGatewayPort defines the boundary for invoking LLM models.
type ModelGatewayPort interface {
	InputBudget(ctx context.Context, tenantID, policyVersionID, model string) (int, error)
	Generate(ctx context.Context, input ModelGenerateInput) (*ModelGenerateOutput, error)
	ResolvePolicy(ctx context.Context, tenantID, taskKey string) (string, error)
	// RecordPolicyVersionReference pins a frozen policy version on the
	// LLM-owned ledger inside the caller's transaction, keeping deletion
	// refusal inside the LLM domain without llm -> agent table access.
	RecordPolicyVersionReference(ctx context.Context, tenantID, policyVersionID, referenceKind, referenceID string) error
}

// ModelUsageRecoveryPort reads accounting after a lost worker lease. It must
// never dispatch an upstream request or replay model-generated tool calls.
type ModelUsageRecoveryPort interface {
	RecoverUsage(ctx context.Context, tenantID, executionKey string) (*ModelGenerateOutput, error)
}

// ModelSettledUsage is a read-only LLM receipt mapped to its original Agent node.
type ModelSettledUsage struct {
	Cursor   string
	TenantID string
	NodeID   string
	Output   *ModelGenerateOutput
}

// ModelUsageSweepPort supports recovery after cancellation or terminal Run state.
// The ledger is the source of truth; scanning never redispatches a model.
type ModelUsageSweepPort interface {
	ListSettledAgentUsage(context.Context, string, int) ([]ModelSettledUsage, error)
}

// ToolCallInput is the input for Act phase tool execution.
type ToolCallInput struct {
	SourceBindings []AgentContextSource
	TenantID       string
	OwnerUserID    string
	OwnerSessionID string
	NovelID        string
	RunID          string
	NodeID         string
	ExecutionKey   string
	ToolKey        string
	ToolVersionID  string
	Arguments      json.RawMessage
	SideEffect     string
}

// ToolCallOutput is the result from a tool execution.
type ToolCallOutput struct {
	Success         bool
	ResultText      string
	ResultHash      string
	ResultFileID    *string
	UpstreamReceipt *string
	ErrorCode       *string
}

// ToolExecutionPort defines the boundary for executing tools.
type ToolExecutionPort interface {
	ValidateArguments(schema, arguments json.RawMessage) error
	ExecuteTool(ctx context.Context, input ToolCallInput) (*ToolCallOutput, error)
}

// ToolGuardInput carries context for AI decision-model approval screening.
type ToolGuardInput struct {
	TenantID        string
	OwnerUserID     string
	RunID           string
	NodeID          string
	DecisionModelID *string
	ToolKey         string
	SideEffect      string
	HighRisk        bool
	Arguments       json.RawMessage
	Instruction     string
}

// ToolGuardDecision is returned by a decision-model tool guard.
// A nil decision signals that no decision model is configured so callers should degrade cleanly.
type ToolGuardDecision struct {
	Verdict    string  `json:"verdict"` // approve | require_human | reject
	Confidence float64 `json:"confidence"`
	Reason     string  `json:"reason,omitempty"`
	Source     string  `json:"source"` // decision_model | fallback
}

// ToolGuardPort evaluates non-read-only tool invocations under decision_auto mode.
type ToolGuardPort interface {
	EvaluateToolCall(ctx context.Context, input ToolGuardInput) (*ToolGuardDecision, error)
}

// TaskResourcePort validates and prepares resource snapshots from content/outline/worldview/etc.
type TaskResourcePort interface {
	AuthorizeResource(context.Context, identity.Principal, *ResourceRef) error
	PrepareExecution(ctx context.Context, p identity.Principal, taskKind string, res *ResourceRef) (sourceRevision int64, sourceHash string, err error)
	VerifySourceUnchanged(ctx context.Context, p identity.Principal, taskKind string, res *ResourceRef, expectedRevision int64, expectedHash string) (bool, error)
}

// RunRepository persists agent runs, nodes, executions, approvals, artifacts, and events.
type RunRepository interface {
	// Clarification mutations require an existing UoW and serialize on the Run.
	LockRun(context.Context, string, string) (*AgentRun, error)
	CreateQuestion(context.Context, *Question) error
	GetQuestion(context.Context, string, string, string) (*Question, error)
	ListOpenQuestions(context.Context, string, string) ([]Question, error)
	ListAnsweredQuestions(context.Context, string, string) ([]AnsweredQuestionView, error)
	CountQuestions(context.Context, string, string) (int, error)
	AnswerQuestion(context.Context, *Question, int64, json.RawMessage, string, string) error
	CloseQuestions(context.Context, string, string, string) error
	ResumeQuestionNode(context.Context, string, string, int64, json.RawMessage) error
	DatabaseTime(context.Context) (time.Time, error)

	// Runs
	CreateRun(ctx context.Context, tenantID string, run *AgentRun, nodes []AgentRunNode) error
	GetRun(ctx context.Context, tenantID, runID string) (*AgentRun, []AgentRunNode, error)
	GetRunOnly(ctx context.Context, tenantID, runID string) (*AgentRun, error)
	FindRunIDByNode(ctx context.Context, tenantID, nodeID string) (string, error)
	ListRunsByOwner(ctx context.Context, tenantID, ownerID, status string, query ListQuery) ([]RunSummaryView, *string, bool, error)
	ListAuditRuns(ctx context.Context, tenantID string, query ListQuery) ([]AuditRunRecord, bool, error)
	GetAuditRun(ctx context.Context, tenantID, runID string) (*AuditRunRecord, error)
	LockAndCountActiveRunsByOwner(ctx context.Context, tenantID, ownerID string) (int, error)
	UpdateRunStatus(ctx context.Context, tenantID, runID string, expectedRev int64, newStatus RunStatus) (*AgentRun, error)
	BindRunNovel(ctx context.Context, tenantID, runID, novelID string) error
	AppendUsageReceipt(ctx context.Context, tenantID, runID string, expectedRev int64, receiptID string) error
	TerminateRun(ctx context.Context, tenantID, runID string, expectedRev int64, targetStatus RunStatus, reason, errorCode string, retryable bool, receiptIDs []string) (*AgentRun, error)
	AllocateNextSeq(ctx context.Context, tenantID, runID string) (int64, error)

	// Nodes
	GetNode(ctx context.Context, tenantID, runID, nodeKey string) (*AgentRunNode, error)
	GetNodeByID(ctx context.Context, tenantID, runID, nodeID string) (*AgentRunNode, error)
	ListNodes(ctx context.Context, tenantID, runID string) ([]AgentRunNode, error)
	ListReadyNodes(ctx context.Context, tenantID, runID string, limit int) ([]AgentRunNode, error)
	ClaimNodeAttempt(ctx context.Context, tenantID, nodeID string, expectedRev int64, workerID string, leaseUntil time.Time, jobEpoch int64) (*AgentRunNode, error)
	HeartbeatNodes(ctx context.Context, tenantID string, nodeIDs []string, workerID string, leaseUntil time.Time) error
	SaveNodeCheckpoint(ctx context.Context, tenantID, nodeID string, expectedRev int64, jobEpoch, fence int64, phase NodePhase, iteration int, status NodeStatus, checkpoint json.RawMessage, errorCode *string) error
	FinishNode(ctx context.Context, tenantID, nodeID string, expectedRev int64, jobEpoch, fence int64, status NodeStatus, errorCode *string) error
	UpdateNodeStatus(ctx context.Context, tenantID, nodeID string, expectedRev int64, status NodeStatus) error

	// Executions
	CreateExecution(ctx context.Context, tenantID string, exec *AgentExecution) error
	GetExecutionByKey(ctx context.Context, tenantID, executionKey string) (*AgentExecution, error)
	GetExecutionByID(ctx context.Context, tenantID, executionID string) (*AgentExecution, error)
	DispatchExecution(ctx context.Context, tenantID, execID string, epoch, fence int64) error
	UpdateExecution(ctx context.Context, tenantID, execID string, status ExecutionStatus, resultFileID *string, resultHash *string, receipt *string, errCode *string) error

	// Approvals
	CreateApproval(ctx context.Context, tenantID string, app *AgentApproval) error
	GetApproval(ctx context.Context, tenantID, approvalID string) (*AgentApproval, *AgentExecution, error)
	ListPendingApprovals(ctx context.Context, tenantID, ownerID string, query ListQuery) ([]ApprovalView, *string, bool, error)
	DecideApproval(ctx context.Context, approval *AgentApproval, actor string, target ApprovalStatus, reason string) (*AgentApproval, error)
	NextApprovalExpiry(ctx context.Context, tenantID, runID string) (*time.Time, error)
	CloseApprovals(ctx context.Context, tenantID, runID string) ([]AgentApproval, error)

	// Artifacts
	ArtifactIDs(ctx context.Context, tenantID, runID string) ([]string, error)
	CreateArtifact(ctx context.Context, tenantID string, art *AgentArtifact) error
	GetArtifact(ctx context.Context, tenantID, artifactID string) (*AgentArtifact, error)
	ListArtifacts(ctx context.Context, tenantID, runID string, query ListQuery) ([]ArtifactView, *string, bool, error)

	SaveToolResult(ctx context.Context, run *AgentRun, nodeID, versionID, body string) (string, error)
	ReadToolResult(ctx context.Context, run *AgentRun, nodeID, ref string) (versionID, body string, err error)

	// Context Sources
	SaveContextSources(ctx context.Context, tenantID string, sources []AgentContextSource) error

	// Events
	AppendEvent(ctx context.Context, tenantID string, event *AgentRunEvent) error
	AppendEvents(ctx context.Context, tenantID string, events []*AgentRunEvent) error
	GetEventsAfter(ctx context.Context, tenantID, runID string, afterSeq int64, limit int) ([]AgentRunEvent, error)
	CheckEventCursorExpired(ctx context.Context, tenantID, runID string, cursorSeq int64) (bool, error)
}

// SubagentNodeRepository optionally inserts dynamic subagent child nodes during run execution.
type SubagentNodeRepository interface {
	InsertRunNode(ctx context.Context, tenantID string, node *AgentRunNode) error
}

// RunTelemetryRepository persists per-node token/cost attribution, context breakdown, and RSI metrics.
type RunTelemetryRepository interface {
	AddNodeUsage(ctx context.Context, tenantID, nodeID string, inputTokens, outputTokens, costMicros int64, modelUsed string) error
	UpdateRunContextAssembly(ctx context.Context, tenantID, runID, nodeID string, assembly json.RawMessage) error
	UpdateNodeRSI(ctx context.Context, tenantID, nodeID string, rounds int, scores json.RawMessage) error
}

// ContextCompileInput carries scope and token budget for layered workspace context assembly.
type ContextCompileInput struct {
	SourceRevision int64
	SourceHash     string
	MaxTokens      int
	Model          string
	TenantID       string
	OwnerUserID    string
	OwnerSessionID string
	RunID          string
	NovelID        string
	ChapterID      string
	Selection      *Selection
	TaskKind       string
	Instruction    string
	MaxChars       int
}

// ContextCompileResult contains the compiled multi-layer prompt context and redacted metadata breakdown.
type ContextCompileResult struct {
	Sources     []AgentContextSource
	ContextText string          `json:"context_text"`
	Assembly    json.RawMessage `json:"assembly"`
}

// ContextCompilerPort gathers multi-domain novel state into a budgeted dynamic prompt context.
type ContextCompilerPort interface {
	CompileRunContext(ctx context.Context, input ContextCompileInput) (*ContextCompileResult, error)
}
