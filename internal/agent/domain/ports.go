package domain

import (
	"context"
	"encoding/json"
)

// ListQuery parameters for keyset pagination.
type ListQuery struct {
	Limit      int
	BeforeTime string
	BeforeID   string
	Status     string
	TaskKind   string
	Keyword    string
	StartTime  string
	EndTime    string
}

// GovernanceRepository persists definitions, workflows, tools, and MCP servers.
// Tenant isolation is strictly enforced across all operations.
type GovernanceRepository interface {
	// Definitions
	GetDefinition(ctx context.Context, tenantID, id string) (*AgentDefinition, *DefinitionVersion, error)
	// GetDefinitionVersion reads a frozen version even after its head is retired.
	GetDefinitionVersion(ctx context.Context, tenantID, versionID string) (*DefinitionVersion, error)
	GetDefinitionByKey(ctx context.Context, tenantID, key string) (*AgentDefinition, *DefinitionVersion, error)
	ListDefinitions(ctx context.Context, tenantID string, query ListQuery) ([]DefinitionView, *string, bool, error)
	CreateDefinition(ctx context.Context, tenantID string, def *AgentDefinition, ver *DefinitionVersion) error
	UpdateDefinition(ctx context.Context, tenantID string, def *AgentDefinition, ver *DefinitionVersion, expectedRev int64) error
	DeleteDefinition(ctx context.Context, tenantID, id string, expectedRev int64) error
	ListCatalogDefinitions(ctx context.Context, tenantID string, query ListQuery) ([]CatalogDefinition, *string, bool, error)

	// Workflows
	GetWorkflow(ctx context.Context, tenantID, id string) (*AgentWorkflow, *WorkflowVersion, error)
	GetWorkflowByKey(ctx context.Context, tenantID, key string) (*AgentWorkflow, *WorkflowVersion, error)
	ListWorkflows(ctx context.Context, tenantID string, query ListQuery) ([]WorkflowView, *string, bool, error)
	CreateWorkflow(ctx context.Context, tenantID string, wf *AgentWorkflow, ver *WorkflowVersion) error
	UpdateWorkflow(ctx context.Context, tenantID string, wf *AgentWorkflow, ver *WorkflowVersion, expectedRev int64) error
	DeleteWorkflow(ctx context.Context, tenantID, id string, expectedRev int64) error
	ListCatalogWorkflows(ctx context.Context, tenantID string, query ListQuery) ([]CatalogWorkflow, *string, bool, error)

	// Tools
	GetTool(ctx context.Context, tenantID, id string) (*AgentTool, *ToolVersion, error)
	// GetToolVersion resolves the exact frozen version, never the mutable current version.
	GetToolVersion(ctx context.Context, tenantID, versionID string) (*AgentTool, *ToolVersion, error)
	GetToolByKey(ctx context.Context, tenantID, key string) (*AgentTool, *ToolVersion, error)
	ListTools(ctx context.Context, tenantID string, query ListQuery) ([]ToolView, *string, bool, error)
	CreateTool(ctx context.Context, tenantID string, tool *AgentTool, ver *ToolVersion) error
	UpdateTool(ctx context.Context, tenantID string, tool *AgentTool, ver *ToolVersion, expectedRev int64) error
	DeleteTool(ctx context.Context, tenantID, id string, expectedRev int64) error
	IsToolInUse(ctx context.Context, tenantID, id string) (bool, error)
	CheckToolVersionsExist(ctx context.Context, tenantID string, versionIDs []string) (bool, error)

	// MCP Servers
	GetMCPServer(ctx context.Context, tenantID, id string) (*MCPServer, error)
	ListMCPServers(ctx context.Context, tenantID string, query ListQuery) ([]MCPServer, *string, bool, error)
	CreateMCPServer(ctx context.Context, tenantID string, srv *MCPServer) error
	UpdateMCPServer(ctx context.Context, tenantID string, srv *MCPServer, expectedRev int64) error
	DeleteMCPServer(ctx context.Context, tenantID, id string, expectedRev int64) error
	IsMCPServerInUse(ctx context.Context, tenantID, id string) (bool, error)
	AcquireMCPTool(ctx context.Context, server *MCPServer, remoteName string, timeoutSeconds int, limits MCPToolLimits) (string, error)
	ReleaseMCPTool(ctx context.Context, tenantID, leaseID string) error
}

// MCPDeploymentAllowlistPort validates external MCP endpoint URLs and environment references against deployment policies.
type MCPDeploymentAllowlistPort interface {
	ValidateBinding(server *MCPServer) error
	ToolLimits(server *MCPServer, remoteName, sideEffect string) (MCPToolLimits, error)
}

type MCPToolLimits struct {
	MaxConcurrent int
	PerMinute     int
}

// MCPSecretSealerPort seals plaintext MCP credentials into AES-256-GCM ciphertext.
type MCPSecretSealerPort interface {
	SealSecret(tenantID, serverID, endpoint, plaintext string) (ciphertext string, fingerprint string, err error)
}

// RemoteMCPToolSpec describes a tool discovered from an external MCP server.
type RemoteMCPToolSpec struct {
	Name         string          `json:"name"`
	Title        string          `json:"title,omitempty"`
	Description  string          `json:"description,omitempty"`
	InputSchema  json.RawMessage `json:"input_schema"`
	OutputSchema json.RawMessage `json:"output_schema,omitempty"`
	Annotations  map[string]any  `json:"annotations,omitempty"`
}

// RemoteMCPResourceSpec describes a resource discovered from an external MCP server.
type RemoteMCPResourceSpec struct {
	URI         string `json:"uri"`
	Name        string `json:"name"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	MimeType    string `json:"mime_type,omitempty"`
}

// MCPDiscoveryResult captures protocol era, capabilities, and remote tools/resources of an MCP server.
type MCPDiscoveryResult struct {
	ProtocolVersion string                  `json:"protocol_version"`
	Era             string                  `json:"era"`
	Capabilities    map[string]any          `json:"capabilities,omitempty"`
	ServerInfo      map[string]any          `json:"server_info,omitempty"`
	Tools           []RemoteMCPToolSpec     `json:"tools"`
	Resources       []RemoteMCPResourceSpec `json:"resources,omitempty"`
}

// MCPServerInspectorPort probes an external MCP server for tools and resources.
type MCPServerInspectorPort interface {
	DiscoverServer(ctx context.Context, srv *MCPServer) (*MCPDiscoveryResult, error)
}

// CreatorPreferenceRepository persists per-creator default model/thinking preferences across agent definitions.
type CreatorPreferenceRepository interface {
	ListCreatorAgentPreferences(ctx context.Context, tenantID, ownerUserID string) ([]CreatorAgentPreference, error)
	ReplaceCreatorAgentPreferences(ctx context.Context, tenantID, ownerUserID string, items []CreatorAgentPreference) error
}

// CreatorWorkspacePreferenceRepository extends preference persistence with workspace & novel-level inheritance.
type CreatorWorkspacePreferenceRepository interface {
	GetCreatorWorkspacePreferences(ctx context.Context, tenantID, ownerUserID, scopeKey string) (*CreatorWorkspacePreferences, error)
	SaveCreatorWorkspacePreferences(ctx context.Context, tenantID, ownerUserID string, prefs CreatorWorkspacePreferences) error
	ListCreatorNovelAgentPreferences(ctx context.Context, tenantID, ownerUserID, novelID string) ([]CreatorAgentPreference, error)
	ReplaceCreatorNovelAgentPreferences(ctx context.Context, tenantID, ownerUserID, novelID string, items []CreatorAgentPreference) error
}

// ModelPreferenceValidator verifies that user-configured models exist, are enabled, and support saved capabilities.
type ModelPreferenceValidator interface {
	ValidateModelPreference(ctx context.Context, tenantID, modelID, expectedModelType, reasoningEffort, serviceTier string) error
}
