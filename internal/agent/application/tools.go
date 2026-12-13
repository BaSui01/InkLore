package application

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"

	"github.com/google/uuid"
)

var toolExecutionStatusBindings sync.Map // *GovernanceService -> func(context.Context, string, d.ToolView) string

// SetToolExecutionStatus binds a live worker's capability projection to Admin
// responses. An unbound service always reports not_bound. Attach only after the
// Scheduler and its tool executor are successfully assembled in the app root.
func (s *GovernanceService) SetToolExecutionStatus(status func(context.Context, string, d.ToolView) string) {
	if s == nil {
		return
	}
	if status == nil {
		toolExecutionStatusBindings.Delete(s)
		return
	}
	toolExecutionStatusBindings.Store(s, status)
}

func (s *GovernanceService) executionStatus(ctx context.Context, tenantID string, view d.ToolView) string {
	if s != nil {
		if bound, ok := toolExecutionStatusBindings.Load(s); ok {
			if status := bound.(func(context.Context, string, d.ToolView) string)(ctx, tenantID, view); status == d.ToolExecutionAvailable {
				return status
			}
		}
	}
	return d.ToolExecutionNotBound
}

// ListBuiltinTools projects only registered Go handlers. Availability additionally
// requires a compatible enabled current version for this Admin tenant; a missing
// registration is not_bound, while storage failures fail the entire response.
func (s *GovernanceService) ListBuiltinTools(ctx context.Context, p identity.Principal) ([]d.BuiltinTool, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if s.builtinTools == nil {
		return []d.BuiltinTool{}, nil
	}
	tools := s.builtinTools.BuiltinTools()
	for i := range tools {
		tools[i].ExecutionStatus = d.ToolExecutionNotBound
		tool, version, err := s.repo.GetToolByKey(ctx, p.TenantID, tools[i].ToolKey)
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, ctxErr
			}
			var contractErr *pe.AppError
			if errors.As(err, &contractErr) && contractErr.HTTPStatus == 404 && contractErr.Code == "platform.resource_not_found" {
				continue
			}
			return nil, err
		}
		if tool == nil || version == nil || tool.DeletedAt != nil || tool.CurrentVersionID == nil ||
			tool.TenantID != p.TenantID || version.TenantID != p.TenantID ||
			tool.ToolKey != tools[i].ToolKey || version.ToolID != tool.ID || version.ID != *tool.CurrentVersionID {
			continue
		}
		tools[i].ExecutionStatus = s.executionStatus(ctx, p.TenantID, d.ToolView{
			ToolKey: tool.ToolKey, Enabled: tool.Enabled, CurrentVersionID: version.ID,
			InputSchema: version.InputSchema, OutputSchema: version.OutputSchema, SideEffect: version.SideEffect,
			ApprovalRequired: version.ApprovalRequired, TimeoutSeconds: version.TimeoutSeconds,
			MCPServerID: version.MCPServerID, RemoteToolName: version.RemoteToolName,
		})
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return tools, nil
}

// GetTool returns the tool and its current version.
func (s *GovernanceService) GetTool(ctx context.Context, p identity.Principal, id string) (*d.ToolView, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid tool_id"})
	}

	tool, ver, err := s.repo.GetTool(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}

	return &d.ToolView{
		ID:               tool.ID,
		Revision:         tool.Revision,
		CreatedAt:        tool.CreatedAt,
		UpdatedAt:        tool.UpdatedAt,
		ToolKey:          tool.ToolKey,
		Title:            tool.Title,
		Enabled:          tool.Enabled,
		ExecutionStatus:  s.executionStatus(ctx, p.TenantID, d.ToolView{ToolKey: tool.ToolKey, Enabled: tool.Enabled, CurrentVersionID: ver.ID, InputSchema: ver.InputSchema, OutputSchema: ver.OutputSchema, SideEffect: ver.SideEffect, ApprovalRequired: ver.ApprovalRequired, TimeoutSeconds: ver.TimeoutSeconds, MCPServerID: ver.MCPServerID, RemoteToolName: ver.RemoteToolName}),
		InputSchema:      ver.InputSchema,
		OutputSchema:     ver.OutputSchema,
		SideEffect:       ver.SideEffect,
		ApprovalRequired: ver.ApprovalRequired,
		TimeoutSeconds:   ver.TimeoutSeconds,
		MCPServerID:      ver.MCPServerID,
		RemoteToolName:   ver.RemoteToolName,
		CurrentVersionID: ver.ID,
		Version:          ver.Version,
	}, nil
}

// ListTools returns paginated tool views.
func (s *GovernanceService) ListTools(ctx context.Context, p identity.Principal, query d.ListQuery) (*ToolPage, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	items, nextCursor, hasMore, err := s.repo.ListTools(ctx, p.TenantID, query)
	if err != nil {
		return nil, err
	}
	for i := range items {
		items[i].ExecutionStatus = s.executionStatus(ctx, p.TenantID, items[i])
	}
	return &ToolPage{
		Items:      items,
		NextCursor: nextCursor,
		HasMore:    hasMore,
	}, nil
}

// CreateTool validates schemas and creates a versioned tenant tool (builtin binding or MCP binding).
func (s *GovernanceService) CreateTool(ctx context.Context, p identity.Principal, input ToolInput) (*d.ToolView, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if err := d.ValidateTool(input.ToolKey, input.Title, input.InputSchema, input.OutputSchema, input.SideEffect, input.ApprovalRequired, input.TimeoutSeconds, input.MCPServerID, input.RemoteToolName); err != nil {
		return nil, err
	}
	revision, bindErr := s.mcpToolRevision(ctx, p.TenantID, input.MCPServerID, input.RemoteToolName, input.SideEffect)
	if bindErr != nil {
		return nil, bindErr
	}

	now := time.Now().UTC()
	toolID := uuid.NewString()
	verID := uuid.NewString()
	tool := &d.AgentTool{
		ID:               toolID,
		TenantID:         p.TenantID,
		CreatedAt:        now,
		UpdatedAt:        now,
		Revision:         1,
		ToolKey:          input.ToolKey,
		Title:            input.Title,
		Enabled:          input.Enabled,
		CurrentVersionID: &verID,
	}
	ver := &d.ToolVersion{
		ID:                verID,
		TenantID:          p.TenantID,
		CreatedAt:         now,
		UpdatedAt:         now,
		ToolID:            toolID,
		Version:           1,
		InputSchema:       input.InputSchema,
		OutputSchema:      input.OutputSchema,
		SideEffect:        input.SideEffect,
		ApprovalRequired:  input.ApprovalRequired,
		TimeoutSeconds:    input.TimeoutSeconds,
		MCPServerID:       input.MCPServerID,
		MCPServerRevision: revision,
		RemoteToolName:    input.RemoteToolName,
	}
	if err := s.manager.Within(ctx, func(txctx context.Context) error {
		return s.repo.CreateTool(txctx, p.TenantID, tool, ver)
	}); err != nil {
		return nil, err
	}

	view := d.ToolView{
		ID:               tool.ID,
		Revision:         tool.Revision,
		CreatedAt:        tool.CreatedAt,
		UpdatedAt:        tool.UpdatedAt,
		ToolKey:          tool.ToolKey,
		Title:            tool.Title,
		Enabled:          tool.Enabled,
		InputSchema:      ver.InputSchema,
		OutputSchema:     ver.OutputSchema,
		SideEffect:       ver.SideEffect,
		ApprovalRequired: ver.ApprovalRequired,
		TimeoutSeconds:   ver.TimeoutSeconds,
		MCPServerID:      ver.MCPServerID,
		RemoteToolName:   ver.RemoteToolName,
		CurrentVersionID: ver.ID,
		Version:          ver.Version,
	}
	view.ExecutionStatus = s.executionStatus(ctx, p.TenantID, view)
	return &view, nil
}

// UpdateTool creates a new immutable ToolVersion and advances current_version_id with CAS.
func (s *GovernanceService) UpdateTool(ctx context.Context, p identity.Principal, id string, input ToolUpdate) (*d.ToolView, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid tool_id"})
	}
	if input.ExpectedRevision < 1 {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "expected_revision must be >= 1"})
	}
	if err := d.ValidateTool(input.ToolKey, input.Title, input.InputSchema, input.OutputSchema, input.SideEffect, input.ApprovalRequired, input.TimeoutSeconds, input.MCPServerID, input.RemoteToolName); err != nil {
		return nil, err
	}
	revision, bindErr := s.mcpToolRevision(ctx, p.TenantID, input.MCPServerID, input.RemoteToolName, input.SideEffect)
	if bindErr != nil {
		return nil, bindErr
	}

	var out *d.ToolView
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		curTool, curVer, err := s.repo.GetTool(txctx, p.TenantID, id)
		if err != nil {
			return err
		}
		if curTool.Revision != input.ExpectedRevision {
			return d.ErrVersionConflict(map[string]any{"expected": input.ExpectedRevision, "actual": curTool.Revision})
		}
		now := time.Now().UTC()
		verID := uuid.NewString()
		ver := &d.ToolVersion{
			ID:                verID,
			TenantID:          p.TenantID,
			CreatedAt:         now,
			UpdatedAt:         now,
			ToolID:            curTool.ID,
			Version:           curVer.Version + 1,
			InputSchema:       input.InputSchema,
			OutputSchema:      input.OutputSchema,
			SideEffect:        input.SideEffect,
			ApprovalRequired:  input.ApprovalRequired,
			TimeoutSeconds:    input.TimeoutSeconds,
			MCPServerID:       input.MCPServerID,
			MCPServerRevision: revision,
			RemoteToolName:    input.RemoteToolName,
		}
		curTool.Title = input.Title
		curTool.Enabled = input.Enabled
		curTool.CurrentVersionID = &verID
		curTool.UpdatedAt = now
		if err := s.repo.UpdateTool(txctx, p.TenantID, curTool, ver, input.ExpectedRevision); err != nil {
			return err
		}
		view := d.ToolView{
			ID:               curTool.ID,
			Revision:         curTool.Revision + 1,
			CreatedAt:        curTool.CreatedAt,
			UpdatedAt:        now,
			ToolKey:          curTool.ToolKey,
			Title:            curTool.Title,
			Enabled:          curTool.Enabled,
			InputSchema:      ver.InputSchema,
			OutputSchema:     ver.OutputSchema,
			SideEffect:       ver.SideEffect,
			ApprovalRequired: ver.ApprovalRequired,
			TimeoutSeconds:   ver.TimeoutSeconds,
			MCPServerID:      ver.MCPServerID,
			RemoteToolName:   ver.RemoteToolName,
			CurrentVersionID: ver.ID,
			Version:          ver.Version,
		}
		view.ExecutionStatus = s.executionStatus(txctx, p.TenantID, view)
		out = &view
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *GovernanceService) mcpToolRevision(ctx context.Context, tenantID string, serverID, remoteName *string, sideEffect string) (int64, error) {
	if serverID == nil {
		return 0, nil
	}
	srv, err := s.repo.GetMCPServer(ctx, tenantID, strings.TrimSpace(*serverID))
	if err != nil {
		return 0, err
	}
	if srv == nil || !srv.CredentialBound || srv.Revision < 1 || srv.TenantID != tenantID || remoteName == nil {
		return 0, d.ErrInvalidConfiguration(map[string]any{"reason": "MCP server requires a current credential binding"})
	}
	if _, err := s.allowlist.ToolLimits(srv, *remoteName, sideEffect); err != nil {
		return 0, d.ErrInvalidConfiguration(map[string]any{"reason": "MCP tool or side effect denied by deployment"})
	}
	return srv.Revision, nil
}
