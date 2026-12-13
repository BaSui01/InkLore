package domain

import (
	"context"
	"encoding/json"
	"time"
)

// AuditRunView is an explicit allowlist. Owner prompts, resources, question
// answers, event payloads and model routing must never enter this projection.
type AuditRunView struct {
	ID         string    `json:"id"`
	Revision   int64     `json:"revision"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
	Kind       string    `json:"kind"`
	TaskKind   string    `json:"task_kind"`
	Status     RunStatus `json:"status"`
	NodeCount  int       `json:"node_count"`
	DurationMS int64     `json:"duration_ms"`
	CostMicros *int64    `json:"cost_micros"`
	ErrorCode  *string   `json:"error_code"`
}

// AuditRunNodeSummary exposes only redacted runtime metrics & RSI scores per node.
type AuditRunNodeSummary struct {
	ID           string          `json:"id"`
	NodeKey      string          `json:"node_key"`
	Role         string          `json:"role"`
	ParentNodeID *string         `json:"parent_node_id,omitempty"`
	Status       RunStatus       `json:"status"`
	Phase        NodePhase       `json:"phase"`
	ModelID      *string         `json:"model_id,omitempty"`
	ModelUsed    string          `json:"model_used,omitempty"`
	InputTokens  int64           `json:"input_tokens"`
	OutputTokens int64           `json:"output_tokens"`
	CostMicros   int64           `json:"cost_micros"`
	RSIRounds    int             `json:"rsi_rounds"`
	RSIScores    json.RawMessage `json:"rsi_scores,omitempty"`
	Iteration    int             `json:"iteration"`
	Attempt      int             `json:"attempt"`
	ErrorCode    *string         `json:"error_code,omitempty"`
	StartedAt    *time.Time      `json:"started_at,omitempty"`
	FinishedAt   *time.Time      `json:"finished_at,omitempty"`
}

// AuditRunEventSummary exposes only redacted operational event metadata.
type AuditRunEventSummary struct {
	NodeID     string   `json:"node_id,omitempty"`
	ApprovalID string   `json:"approval_id,omitempty"`
	DecidedBy  string   `json:"decided_by,omitempty"`
	Decision   string   `json:"decision,omitempty"`
	Confidence *float64 `json:"confidence,omitempty"`

	Seq          int64     `json:"seq"`
	EventName    string    `json:"event_name"`
	OccurredAt   time.Time `json:"occurred_at"`
	ToolKey      string    `json:"tool_key,omitempty"`
	Success      *bool     `json:"success,omitempty"`
	DurationMS   *int64    `json:"duration_ms,omitempty"`
	ResourceType string    `json:"resource_type,omitempty"`
	Action       string    `json:"action,omitempty"`
	ModelUsed    string    `json:"model_used,omitempty"`
	InputTokens  *int64    `json:"input_tokens,omitempty"`
	OutputTokens *int64    `json:"output_tokens,omitempty"`
	CostMicros   *int64    `json:"cost_micros,omitempty"`
	RSIRound     *int      `json:"rsi_round,omitempty"`
	RSIScore     *int      `json:"rsi_score,omitempty"`
	ErrorCode    string    `json:"error_code,omitempty"`
}

// AuditArtifact and AuditExecution intentionally contain no snippets, arguments,
// output previews, author requests or untrusted free text from model reviews.
type AuditArtifact struct {
	ID            string `json:"id"`
	NodeID        string `json:"node_id"`
	ContentHash   string `json:"content_hash"`
	QualityStatus string `json:"quality_status,omitempty"`
	QualityHash   string `json:"quality_hash,omitempty"`
	SourceCount   int64  `json:"source_count"`
}

type AuditExecution struct {
	ID            string     `json:"id"`
	NodeID        string     `json:"node_id"`
	ToolKey       string     `json:"tool_key"`
	ToolVersionID string     `json:"tool_version_id"`
	Iteration     int        `json:"iteration"`
	CallIndex     int        `json:"call_index"`
	ArgumentsHash string     `json:"arguments_hash"`
	ResultHash    *string    `json:"result_hash,omitempty"`
	Status        string     `json:"status"`
	ApprovalID    *string    `json:"approval_id,omitempty"`
	DecidedBy     *string    `json:"decided_by,omitempty"`
	DecidedAt     *time.Time `json:"decided_at,omitempty"`
	Decision      *string    `json:"decision,omitempty"`
}

type AuditEventQuery struct {
	AfterSeq int64 `json:"after_seq"`
	Limit    int   `json:"-"`
}

// AuditRunDetailView represents the redacted drill-down projection for Admin Console.
type AuditRunDetailView struct {
	Artifacts       []AuditArtifact        `json:"artifacts"`
	Executions      []AuditExecution       `json:"executions"`
	HasMore         bool                   `json:"has_more"`
	NextCursor      *string                `json:"next_cursor"`
	Run             AuditRunView           `json:"run"`
	ContextAssembly json.RawMessage        `json:"context_assembly,omitempty"`
	ReceiptCount    int                    `json:"receipt_count"`
	Nodes           []AuditRunNodeSummary  `json:"nodes"`
	Events          []AuditRunEventSummary `json:"events"`
}

// AuditRunDetailRecord carries internal receipt count before computing redacted detail.
type AuditRunDetailRecord struct {
	Artifacts       []AuditArtifact
	Executions      []AuditExecution
	HasMore         bool
	Run             AuditRunRecord
	ContextAssembly json.RawMessage
	Nodes           []AuditRunNodeSummary
	Events          []AuditRunEventSummary
}

// AuditRunRecord is internal; receipt identifiers are never serialized.
type AuditRunRecord struct {
	View       AuditRunView
	ReceiptIDs []string
}

type AuditRunPage struct {
	Items      []AuditRunView `json:"items"`
	NextCursor *string        `json:"next_cursor"`
	HasMore    bool           `json:"has_more"`
}

type AuditRunRepository interface {
	ListAuditRuns(context.Context, string, ListQuery) ([]AuditRunRecord, bool, error)
	GetAuditRun(context.Context, string, string) (*AuditRunRecord, error)
}

type AuditRunDetailRepository interface {
	GetAuditRunDetail(context.Context, string, string, AuditEventQuery) (*AuditRunDetailRecord, error)
}

// RunUsagePort delegates billing reads to the owning LLM domain. Missing
// receipts must fail rather than be represented as a free invocation.
type RunUsagePort interface {
	SumReceiptCostMicros(context.Context, string, []string) (int64, error)
}
