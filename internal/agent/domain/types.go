// Package domain contains domain models and invariants for agent governance.
package domain

import (
	"encoding/json"
	"strings"
	"time"
)

type TaskKind string

const (
	TaskKindChapterDraft       TaskKind = "chapter_draft"
	TaskKindChapterRewrite     TaskKind = "chapter_rewrite"
	TaskKindOutlineSuggest     TaskKind = "outline_suggest"
	TaskKindWorldviewSuggest   TaskKind = "worldview_suggest"
	TaskKindInspirationAnalyze TaskKind = "inspiration_analyze"
	TaskKindComplianceAudit    TaskKind = "compliance_audit"
	TaskKindComplianceRewrite  TaskKind = "compliance_rewrite"
)

type NodeRole string

const (
	RoleSupervisor NodeRole = "supervisor"
	RoleStructure  NodeRole = "structure"
	RoleWriter     NodeRole = "writer"
	RolePolisher   NodeRole = "polisher"
	RoleReviewer   NodeRole = "reviewer"
	RoleTool       NodeRole = "tool"
)

type WorkflowScene string

const (
	WorkflowSceneGeneral   WorkflowScene = "general"
	WorkflowSceneWorkspace WorkflowScene = "workspace"
	WorkflowSceneChapter   WorkflowScene = "chapter"
)

type SideEffect string

const (
	SideEffectReadOnly      SideEffect = "read_only"
	SideEffectTransactional SideEffect = "transactional"
	SideEffectExternal      SideEffect = "external"
)

type PublicationStatus string

const (
	PublicationStatusDraft     PublicationStatus = "draft"
	PublicationStatusPublished PublicationStatus = "published"
)

// AgentDefinition is the mutable head for an agent definition.
type AgentDefinition struct {
	ID                    string     `json:"id"`
	TenantID              string     `json:"tenant_id"`
	CreatedAt             time.Time  `json:"created_at"`
	UpdatedAt             time.Time  `json:"updated_at"`
	Revision              int64      `json:"revision"`
	DefinitionKey         string     `json:"definition_key"`
	Title                 string     `json:"title"`
	Enabled               bool       `json:"enabled"`
	NodeRole              string     `json:"node_role"`
	IsOrchestrator        bool       `json:"is_orchestrator"`
	IsDefaultOrchestrator bool       `json:"is_default_orchestrator"`
	DefaultWorkflowID     *string    `json:"default_workflow_id,omitempty"`
	CurrentVersionID      *string    `json:"current_version_id"`
	DeletedAt             *time.Time `json:"deleted_at,omitempty"`
}

// DefinitionVersion is an immutable published or draft version of an agent definition.
type DefinitionVersion struct {
	ID                string    `json:"id"`
	TenantID          string    `json:"tenant_id"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
	DefinitionID      string    `json:"definition_id"`
	Version           int       `json:"version"`
	SystemInstruction string    `json:"system_instruction"`
	ToolVersionIDs    []string  `json:"tool_version_ids"`
	TaskKinds         []string  `json:"task_kinds"`
}

// DefinitionView represents the public view conforming to API Definition schema.
type DefinitionView struct {
	ID                    string            `json:"id"`
	Revision              int64             `json:"revision"`
	CreatedAt             time.Time         `json:"created_at"`
	UpdatedAt             time.Time         `json:"updated_at"`
	DefinitionKey         string            `json:"definition_key"`
	Title                 string            `json:"title"`
	Enabled               bool              `json:"enabled"`
	NodeRole              string            `json:"node_role"`
	IsOrchestrator        bool              `json:"is_orchestrator"`
	IsDefaultOrchestrator bool              `json:"is_default_orchestrator"`
	DefaultWorkflowID     *string           `json:"default_workflow_id,omitempty"`
	CanDelegate           bool              `json:"can_delegate"`
	SystemInstruction     string            `json:"system_instruction"`
	ToolVersionIDs        []string          `json:"tool_version_ids"`
	TaskKinds             []string          `json:"task_kinds"`
	CurrentVersionID      string            `json:"current_version_id"`
	Version               int               `json:"version"`
	PublicationStatus     PublicationStatus `json:"publication_status"`
}

// AgentWorkflow is the mutable head for a workflow.
type AgentWorkflow struct {
	ID               string     `json:"id"`
	TenantID         string     `json:"tenant_id"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
	Revision         int64      `json:"revision"`
	WorkflowKey      string     `json:"workflow_key"`
	Title            string     `json:"title"`
	Enabled          bool       `json:"enabled"`
	IsDefault        bool       `json:"is_default"`
	Scene            string     `json:"scene"`
	CurrentVersionID *string    `json:"current_version_id"`
	DeletedAt        *time.Time `json:"deleted_at,omitempty"`
}

// Binding maps data from an upstream node into a target parameter.
type Binding struct {
	TargetParameter string `json:"target_parameter"`
	SourceNode      string `json:"source_node"`
	SourcePointer   string `json:"source_pointer"`
}

// ManifestNode defines a single step/node inside a workflow DAG.
type ManifestNode struct {
	NodeKey             string    `json:"node_key"`
	Role                string    `json:"role"`
	DependsOn           []string  `json:"depends_on"`
	Required            bool      `json:"required"`
	DefinitionVersionID *string   `json:"definition_version_id,omitempty"`
	ToolVersionID       *string   `json:"tool_version_id,omitempty"`
	InputBindings       []Binding `json:"input_bindings"`
}

// WorkflowManifest represents the workflow graph definition.
type WorkflowManifest struct {
	Nodes []ManifestNode `json:"nodes"`
}

// WorkflowVersion is an immutable version of a workflow.
type WorkflowVersion struct {
	ID           string           `json:"id"`
	TenantID     string           `json:"tenant_id"`
	CreatedAt    time.Time        `json:"created_at"`
	UpdatedAt    time.Time        `json:"updated_at"`
	WorkflowID   string           `json:"workflow_id"`
	Version      int              `json:"version"`
	Manifest     WorkflowManifest `json:"manifest"`
	ManifestHash string           `json:"manifest_hash"`
}

// WorkflowView represents the public view conforming to API Workflow schema.
type WorkflowView struct {
	ID               string           `json:"id"`
	Revision         int64            `json:"revision"`
	CreatedAt        time.Time        `json:"created_at"`
	UpdatedAt        time.Time        `json:"updated_at"`
	WorkflowKey      string           `json:"workflow_key"`
	Title            string           `json:"title"`
	Enabled          bool             `json:"enabled"`
	IsDefault        bool             `json:"is_default"`
	Scene            string           `json:"scene"`
	Manifest         WorkflowManifest `json:"manifest"`
	CurrentVersionID string           `json:"current_version_id"`
	Version          int              `json:"version"`
	ManifestHash     string           `json:"manifest_hash"`
}

// AgentTool is the mutable head for a tool.
type AgentTool struct {
	ID               string     `json:"id"`
	TenantID         string     `json:"tenant_id"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
	Revision         int64      `json:"revision"`
	ToolKey          string     `json:"tool_key"`
	Title            string     `json:"title"`
	Enabled          bool       `json:"enabled"`
	CurrentVersionID *string    `json:"current_version_id"`
	DeletedAt        *time.Time `json:"deleted_at,omitempty"`
}

// ToolVersion is an immutable version of a tool.
type ToolVersion struct {
	ID                string          `json:"id"`
	TenantID          string          `json:"tenant_id"`
	CreatedAt         time.Time       `json:"created_at"`
	UpdatedAt         time.Time       `json:"updated_at"`
	ToolID            string          `json:"tool_id"`
	Version           int             `json:"version"`
	InputSchema       json.RawMessage `json:"input_schema"`
	OutputSchema      json.RawMessage `json:"output_schema"`
	SideEffect        string          `json:"side_effect"`
	ApprovalRequired  bool            `json:"approval_required"`
	TimeoutSeconds    int             `json:"timeout_seconds"`
	MCPServerID       *string         `json:"mcp_server_id,omitempty"`
	MCPServerRevision int64           `json:"-"`
	RemoteToolName    *string         `json:"remote_tool_name,omitempty"`
	// Description is model-facing guidance (e.g. a remote MCP tool's own
	// description); it is frozen with the version and not part of the API.
	Description string `json:"-"`
}

// ToolView represents the public view conforming to API Tool schema.
type ToolView struct {
	CreatedAt        time.Time       `json:"created_at"`
	UpdatedAt        time.Time       `json:"updated_at"`
	MCPServerID      *string         `json:"mcp_server_id"`
	RemoteToolName   *string         `json:"remote_tool_name"`
	ID               string          `json:"id"`
	ToolKey          string          `json:"tool_key"`
	Title            string          `json:"title"`
	SideEffect       string          `json:"side_effect"`
	CurrentVersionID string          `json:"current_version_id"`
	InputSchema      json.RawMessage `json:"input_schema"`
	OutputSchema     json.RawMessage `json:"output_schema"`
	Revision         int64           `json:"revision"`
	TimeoutSeconds   int             `json:"timeout_seconds"`
	Version          int             `json:"version"`
	Enabled          bool            `json:"enabled"`
	// ExecutionStatus is a live runtime projection, not a persisted configuration flag.
	// "not_bound" means no executable worker/handler is attached to this tool.
	ExecutionStatus  string `json:"execution_status"`
	ApprovalRequired bool   `json:"approval_required"`
	// Description carries the frozen version's model-facing guidance.
	Description string `json:"-"`
}

// ToolExecutionNotBound denotes absence of a compatible, live worker capability.
const (
	ToolExecutionNotBound  = "not_bound"
	ToolExecutionAvailable = "available"
)

const (
	MCPSecretKindEnvRef      = "env_ref"
	MCPSecretKindSecretStore = "secret_store"
)

// MCPServer represents a registered MCP endpoint.
type MCPServer struct {
	ID                string     `json:"id"`
	TenantID          string     `json:"tenant_id"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
	Revision          int64      `json:"revision"`
	Title             string     `json:"title"`
	Endpoint          string     `json:"endpoint"`
	EnvRef            string     `json:"env_ref"`
	SecretKind        string     `json:"secret_kind"`
	EncryptedSecret   string     `json:"-"`
	CredentialBound   bool       `json:"-"`
	SecretFingerprint string     `json:"secret_fingerprint,omitempty"`
	AllowedMethods    []string   `json:"allowed_methods"`
	Enabled           bool       `json:"enabled"`
	DeletedAt         *time.Time `json:"deleted_at,omitempty"`
}

// MCPServerView conforms to API MCPServer schema.
type MCPServerView struct {
	ID                string    `json:"id"`
	Revision          int64     `json:"revision"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
	Title             string    `json:"title"`
	Endpoint          string    `json:"endpoint"`
	EnvRef            string    `json:"env_ref"`
	SecretKind        string    `json:"secret_kind"`
	HasSecret         bool      `json:"has_secret"`
	SecretFingerprint string    `json:"secret_fingerprint,omitempty"`
	AllowedMethods    []string  `json:"allowed_methods"`
	Enabled           bool      `json:"enabled"`
}

// SubagentDelegationToolKey is the builtin tool enabling a lead node to invoke a subagent definition.
const (
	SubagentDelegationToolKey      = "delegate_subagent"
	SubagentDelegationInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"agent_key":{"type":"string","minLength":1,"maxLength":80},"task_prompt":{"type":"string","minLength":1,"maxLength":4000},"context_summary":{"type":"string","maxLength":4000}},"required":["agent_key","task_prompt"]}`
	SubagentDelegationOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"status":{"type":"string","enum":["succeeded","failed","blocked","cancelled","unknown"]},"agent_key":{"type":"string"},"sub_node_id":{"type":"string"},"artifact_id":{"type":"string"},"model_used":{"type":"string"},"summary":{"type":"string"},"error_code":{"type":"string"},"skipped_duplicate":{"type":"boolean"}},"required":["status","agent_key"]}`

	// SubagentListToolKey is the builtin orchestration tool enabling a lead node to inspect available specialist subagents.
	SubagentListToolKey      = "list_subagents"
	SubagentListInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"role_filter":{"type":"string","description":"可选按角色筛选（如 architect/planner/archivist/writer/polisher/reviewer）"}}}`
	SubagentListOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"count":{"type":"integer"},"subagents":{"type":"array","items":{"type":"object","additionalProperties":false,"properties":{"agent_key":{"type":"string"},"title":{"type":"string"},"node_role":{"type":"string"},"task_kinds":{"type":"array","items":{"type":"string"}}},"required":["agent_key","title","node_role","task_kinds"]}}},"required":["ok","count","subagents"]}`
)

// IsValidReasoningEffort checks whether effort is empty or a supported reasoning level.
func IsValidReasoningEffort(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", "off", "minimal", "low", "medium", "high", "xhigh", "max":
		return true
	default:
		return false
	}
}

// IsValidServiceTier checks whether tier is empty or a supported service tier.
func IsValidServiceTier(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", "standard", "fast", "ultrafast":
		return true
	default:
		return false
	}
}

// CatalogDefinition represents creator-safe definition metadata.
type CatalogDefinition struct {
	ID                    string   `json:"id"`
	DefinitionKey         string   `json:"definition_key"`
	Title                 string   `json:"title"`
	VersionID             string   `json:"version_id"`
	TaskKinds             []string `json:"task_kinds"`
	NodeRole              string   `json:"node_role"`
	IsOrchestrator        bool     `json:"is_orchestrator"`
	IsDefaultOrchestrator bool     `json:"is_default_orchestrator"`
	DefaultWorkflowID     *string  `json:"default_workflow_id,omitempty"`
	CanDelegate           bool     `json:"can_delegate"`
}

// CatalogWorkflowNode describes a node inside a creator-safe catalog workflow.
type CatalogWorkflowNode struct {
	NodeKey         string   `json:"node_key"`
	Role            string   `json:"role"`
	DefinitionID    string   `json:"definition_id,omitempty"`
	DefinitionKey   string   `json:"definition_key,omitempty"`
	DefinitionTitle string   `json:"definition_title,omitempty"`
	DependsOn       []string `json:"depends_on"`
	Required        bool     `json:"required"`
}

// CatalogWorkflow represents creator-safe workflow metadata.
type CatalogWorkflow struct {
	ID          string                `json:"id"`
	WorkflowKey string                `json:"workflow_key"`
	Title       string                `json:"title"`
	VersionID   string                `json:"version_id"`
	NodeCount   int                   `json:"node_count"`
	IsDefault   bool                  `json:"is_default"`
	Scene       string                `json:"scene"`
	TaskKinds   []string              `json:"task_kinds,omitempty"`
	Nodes       []CatalogWorkflowNode `json:"nodes,omitempty"`
}

// CreatorAgentPreference stores per-creator default model and thinking preferences for one agent definition.
type CreatorAgentPreference struct {
	DefinitionID    string    `json:"definition_id"`
	ModelID         *string   `json:"model_id,omitempty"`
	ThinkingEnabled *bool     `json:"thinking_enabled,omitempty"`
	ReasoningEffort string    `json:"reasoning_effort,omitempty"`
	ServiceTier     string    `json:"service_tier,omitempty"`
	Temperature     *float64  `json:"temperature,omitempty"`
	UpdatedAt       time.Time `json:"updated_at,omitempty"`
}

const (
	DefaultChapterMinWords    = 1500
	DefaultChapterTargetWords = 2500
	DefaultChapterMaxWords    = 4000
)

// CreatorWorkspacePreferences stores global or novel-scoped workspace defaults for a creator.
type CreatorWorkspacePreferences struct {
	ScopeKey           string    `json:"scope_key"`
	LeadModelID        *string   `json:"lead_model_id,omitempty"`
	DecisionModelID    *string   `json:"decision_model_id,omitempty"`
	ThinkingEnabled    *bool     `json:"thinking_enabled,omitempty"`
	ReasoningEffort    string    `json:"reasoning_effort,omitempty"`
	ServiceTier        string    `json:"service_tier,omitempty"`
	Temperature        *float64  `json:"temperature,omitempty"`
	ApprovalMode       string    `json:"approval_mode,omitempty"`
	WebSearchEnabled   *bool     `json:"web_search_enabled,omitempty"`
	McpEnabled         *bool     `json:"mcp_enabled,omitempty"`
	MaxBudgetMicros    *int64    `json:"max_budget_micros,omitempty"`
	ChapterMinWords    *int      `json:"chapter_min_words,omitempty"`
	ChapterTargetWords *int      `json:"chapter_target_words,omitempty"`
	ChapterMaxWords    *int      `json:"chapter_max_words,omitempty"`
	UpdatedAt          time.Time `json:"updated_at,omitempty"`
}

// CreatorPreferencesBundle represents the resolved global + novel-scoped preference view.
type CreatorPreferencesBundle struct {
	NovelID            string                      `json:"novel_id,omitempty"`
	Items              []CreatorAgentPreference    `json:"items"`
	Workspace          CreatorWorkspacePreferences `json:"workspace"`
	EffectiveItems     []CreatorAgentPreference    `json:"effective_items"`
	EffectiveWorkspace CreatorWorkspacePreferences `json:"effective_workspace"`
}

// Deleted confirms deletion of a resource.
type Deleted struct {
	ID       string `json:"id"`
	Revision int64  `json:"revision"`
	Deleted  bool   `json:"deleted"`
}
