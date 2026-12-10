package application

import (
	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/uow"
	"context"
	"errors"
)

// MCPAuditEvent captures sanitized external MCP server administration & discovery actions.
type MCPAuditEvent struct {
	Action      string
	ServerID    string
	ServerTitle string
	Outcome     string
	Revision    int64
	Enabled     *bool
	SyncedCount *int
}

// GovernanceService coordinates administrative governance and creator catalog queries.
type GovernanceService struct {
	repo         d.GovernanceRepository
	allowlist    d.MCPDeploymentAllowlistPort
	manager      *uow.Manager
	builtinTools d.BuiltinToolCatalogPort
	mcpSealer    d.MCPSecretSealerPort
	mcpInspector d.MCPServerInspectorPort
	mcpAuditHook func(ctx context.Context, p identity.Principal, ev MCPAuditEvent) error
	searchRepo   d.SearchProviderRepository
	searchSealer d.WebSearchKeySealerPort
	searchTester d.WebSearchTesterPort
}

// NewGovernanceService constructs the service.
func NewGovernanceService(repo d.GovernanceRepository, allowlist d.MCPDeploymentAllowlistPort, manager *uow.Manager) (*GovernanceService, error) {
	if repo == nil {
		return nil, errors.New("agent governance: repository required")
	}
	if allowlist == nil {
		return nil, errors.New("agent governance: allowlist required")
	}
	if manager == nil {
		return nil, errors.New("agent governance: uow manager required")
	}
	return &GovernanceService{
		repo:      repo,
		allowlist: allowlist,
		manager:   manager,
	}, nil
}

func (s *GovernanceService) SetBuiltinToolCatalog(catalog d.BuiltinToolCatalogPort) {
	s.builtinTools = catalog
}

func (s *GovernanceService) SetMCPSecretSealer(sealer d.MCPSecretSealerPort) {
	s.mcpSealer = sealer
}

func (s *GovernanceService) SetMCPInspector(inspector d.MCPServerInspectorPort) {
	s.mcpInspector = inspector
}

func (s *GovernanceService) SetMCPAuditHook(hook func(ctx context.Context, p identity.Principal, ev MCPAuditEvent) error) {
	s.mcpAuditHook = hook
}

func (s *GovernanceService) emitMCPAudit(ctx context.Context, p identity.Principal, ev MCPAuditEvent) error {
	if s.mcpAuditHook == nil {
		return nil
	}
	return s.mcpAuditHook(ctx, p, ev)
}

// AuthorizeAdmin verifies that the principal is an authenticated administrator
// with the necessary roles (operator or global super_admin for write; operator, auditor, or super_admin for read).
func (s *GovernanceService) AuthorizeAdmin(p identity.Principal, write bool) error {
	if p.Audience != "admin" {
		return d.ErrForbidden()
	}
	for _, gr := range p.GlobalRoles {
		if gr == "super_admin" {
			return nil
		}
	}
	hasRole := false
	for _, r := range p.Roles {
		if r == "operator" {
			hasRole = true
			break
		}
		if !write && r == "auditor" {
			hasRole = true
			break
		}
	}
	if !hasRole {
		return d.ErrForbidden()
	}
	return nil
}

// AuthorizeCreator verifies that the principal has access to catalog endpoints.
func (s *GovernanceService) AuthorizeCreator(p identity.Principal) error {
	if p.Audience == "creator" {
		for _, r := range p.Roles {
			if r == "creator" {
				return nil
			}
		}
	} else if p.Audience == "admin" {
		for _, r := range p.Roles {
			if r == "operator" || r == "auditor" {
				return nil
			}
		}
	}
	return d.ErrForbidden()
}
