package application

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"

	"github.com/google/uuid"
)

var sanitizeKeyRe = regexp.MustCompile(`[^a-z0-9_]+`)

func mcpServerToView(srv *d.MCPServer) *d.MCPServerView {
	kind := srv.SecretKind
	if kind == "" {
		kind = d.MCPSecretKindEnvRef
	}
	hasSecret := srv.CredentialBound && kind == d.MCPSecretKindSecretStore && strings.TrimSpace(srv.EncryptedSecret) != ""
	return &d.MCPServerView{
		ID:                srv.ID,
		Revision:          srv.Revision,
		CreatedAt:         srv.CreatedAt,
		UpdatedAt:         srv.UpdatedAt,
		Title:             srv.Title,
		Endpoint:          srv.Endpoint,
		EnvRef:            srv.EnvRef,
		SecretKind:        kind,
		HasSecret:         hasSecret,
		SecretFingerprint: srv.SecretFingerprint,
		AllowedMethods:    srv.AllowedMethods,
		Enabled:           srv.Enabled,
	}
}

// CreateMCPServer validates endpoint and credential policies and registers an MCP server.
func (s *GovernanceService) CreateMCPServer(ctx context.Context, p identity.Principal, input MCPServerInput) (*d.MCPServerView, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	secretKind := strings.TrimSpace(input.SecretKind)
	if secretKind == "" {
		secretKind = d.MCPSecretKindEnvRef
	}
	if secretKind != d.MCPSecretKindEnvRef && secretKind != d.MCPSecretKindSecretStore {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid secret_kind"})
	}
	envRef := strings.TrimSpace(input.EnvRef)
	if secretKind == d.MCPSecretKindSecretStore {
		envRef = "MCP_SECRET_STORE"
	}
	if err := d.ValidateMCPServer(input.Title, input.Endpoint, envRef, input.AllowedMethods); err != nil {
		return nil, err
	}
	serverID := uuid.NewString()
	if err := s.allowlist.ValidateBinding(&d.MCPServer{TenantID: p.TenantID, ID: serverID, Endpoint: input.Endpoint, EnvRef: envRef, SecretKind: secretKind}); err != nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "endpoint is not in deployment HTTPS allowlist", "error": err.Error()})
	}

	var encryptedSecret, secretFingerprint string
	if secretKind == d.MCPSecretKindSecretStore {
		if s.mcpSealer == nil {
			return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp secret sealer is not configured"})
		}
		if strings.TrimSpace(input.Secret) == "" {
			return nil, d.ErrValidationFailed(map[string]any{"reason": "secret is required when secret_kind is secret_store"})
		}
		var err error
		encryptedSecret, secretFingerprint, err = s.mcpSealer.SealSecret(p.TenantID, serverID, input.Endpoint, input.Secret)
		if err != nil {
			return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "failed to seal mcp secret", "error": err.Error()})
		}
	}

	now := time.Now().UTC()

	srv := &d.MCPServer{
		ID:                serverID,
		TenantID:          p.TenantID,
		CreatedAt:         now,
		UpdatedAt:         now,
		Revision:          1,
		Title:             input.Title,
		Endpoint:          input.Endpoint,
		EnvRef:            envRef,
		SecretKind:        secretKind,
		CredentialBound:   true,
		EncryptedSecret:   encryptedSecret,
		SecretFingerprint: secretFingerprint,
		AllowedMethods:    input.AllowedMethods,
		Enabled:           input.Enabled,
	}

	err := s.manager.Within(ctx, func(txctx context.Context) error {
		if err := s.repo.CreateMCPServer(txctx, p.TenantID, srv); err != nil {
			return err
		}
		enabled := srv.Enabled
		return s.emitMCPAudit(txctx, p, MCPAuditEvent{
			Action:      "agent.mcp_server_created",
			ServerID:    srv.ID,
			ServerTitle: srv.Title,
			Outcome:     "succeeded",
			Revision:    srv.Revision,
			Enabled:     &enabled,
		})
	})
	if err != nil {
		return nil, err
	}

	return mcpServerToView(srv), nil
}

// GetMCPServer returns the registered MCP server.
func (s *GovernanceService) GetMCPServer(ctx context.Context, p identity.Principal, id string) (*d.MCPServerView, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid mcp_server_id"})
	}

	srv, err := s.repo.GetMCPServer(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}

	return mcpServerToView(srv), nil
}

// ListMCPServers returns paginated MCP server views.
func (s *GovernanceService) ListMCPServers(ctx context.Context, p identity.Principal, query d.ListQuery) (*MCPServerPage, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	items, nextCursor, hasMore, err := s.repo.ListMCPServers(ctx, p.TenantID, query)
	if err != nil {
		return nil, err
	}

	views := make([]d.MCPServerView, 0, len(items))
	for i := range items {
		views = append(views, *mcpServerToView(&items[i]))
	}

	return &MCPServerPage{
		Items:      views,
		NextCursor: nextCursor,
		HasMore:    hasMore,
	}, nil
}

// UpdateMCPServer validates allowlists and updates an MCP server CAS.
func (s *GovernanceService) UpdateMCPServer(ctx context.Context, p identity.Principal, id string, input MCPServerUpdate) (*d.MCPServerView, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid mcp_server_id"})
	}
	if input.ExpectedRevision < 1 {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "expected_revision must be >= 1"})
	}
	secretKind := strings.TrimSpace(input.SecretKind)
	if secretKind != "" && secretKind != d.MCPSecretKindEnvRef && secretKind != d.MCPSecretKindSecretStore {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid secret_kind"})
	}
	rawEnvRef := strings.TrimSpace(input.EnvRef)
	var updatedView *d.MCPServerView

	err := s.manager.Within(ctx, func(txctx context.Context) error {
		currentSrv, err := s.repo.GetMCPServer(txctx, p.TenantID, id)
		if err != nil {
			return err
		}
		if currentSrv.Revision != input.ExpectedRevision {
			return d.ErrVersionConflict(map[string]any{"expected": input.ExpectedRevision, "actual": currentSrv.Revision})
		}

		effectiveKind := secretKind
		if effectiveKind == "" {
			effectiveKind = currentSrv.SecretKind
			if effectiveKind == "" {
				effectiveKind = d.MCPSecretKindEnvRef
			}
		}

		envRef := rawEnvRef
		if effectiveKind == d.MCPSecretKindSecretStore {
			envRef = "MCP_SECRET_STORE"
		}
		if err := d.ValidateMCPServer(input.Title, input.Endpoint, envRef, input.AllowedMethods); err != nil {
			return err
		}

		if err := s.allowlist.ValidateBinding(&d.MCPServer{TenantID: p.TenantID, ID: id, Endpoint: input.Endpoint, EnvRef: envRef, SecretKind: effectiveKind}); err != nil {
			return d.ErrInvalidConfiguration(map[string]any{"reason": "MCP target or credential denied by deployment"})
		}

		if effectiveKind == d.MCPSecretKindSecretStore {
			if strings.TrimSpace(input.Secret) != "" {
				if s.mcpSealer == nil {
					return d.ErrInvalidConfiguration(map[string]any{"reason": "mcp secret sealer is not configured"})
				}
				enc, fp, sealErr := s.mcpSealer.SealSecret(p.TenantID, currentSrv.ID, input.Endpoint, input.Secret)
				if sealErr != nil {
					return d.ErrInvalidConfiguration(map[string]any{"reason": "failed to seal mcp secret", "error": sealErr.Error()})
				}
				currentSrv.EncryptedSecret = enc
				currentSrv.SecretFingerprint = fp
			} else if !currentSrv.CredentialBound || currentSrv.Endpoint != input.Endpoint || currentSrv.SecretKind != effectiveKind || strings.TrimSpace(currentSrv.EncryptedSecret) == "" {
				return d.ErrValidationFailed(map[string]any{"reason": "re-enter the credential to bind this MCP target"})
			}
		} else {
			currentSrv.EncryptedSecret = ""
			currentSrv.SecretFingerprint = ""
		}

		now := time.Now().UTC()
		currentSrv.Title = input.Title
		currentSrv.Endpoint = input.Endpoint
		currentSrv.EnvRef = envRef
		currentSrv.SecretKind = effectiveKind
		currentSrv.CredentialBound = true
		currentSrv.AllowedMethods = input.AllowedMethods
		currentSrv.Enabled = input.Enabled
		currentSrv.UpdatedAt = now

		if err := s.repo.UpdateMCPServer(txctx, p.TenantID, currentSrv, input.ExpectedRevision); err != nil {
			return err
		}
		currentSrv.Revision++
		enabled := currentSrv.Enabled
		if err := s.emitMCPAudit(txctx, p, MCPAuditEvent{
			Action:      "agent.mcp_server_updated",
			ServerID:    currentSrv.ID,
			ServerTitle: currentSrv.Title,
			Outcome:     "succeeded",
			Revision:    currentSrv.Revision,
			Enabled:     &enabled,
		}); err != nil {
			return err
		}
		updatedView = mcpServerToView(currentSrv)
		return nil
	})

	if err != nil {
		return nil, err
	}
	return updatedView, nil
}

// DeleteMCPServer soft-deletes an MCP server after verifying it is not in use by tools.
func (s *GovernanceService) DeleteMCPServer(ctx context.Context, p identity.Principal, id string, expectedRevision int64) (*d.Deleted, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid mcp_server_id"})
	}
	if expectedRevision < 1 {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "expected_revision must be >= 1"})
	}

	err := s.manager.Within(ctx, func(txctx context.Context) error {
		srv, getErr := s.repo.GetMCPServer(txctx, p.TenantID, id)
		if getErr != nil {
			return getErr
		}
		if srv.Revision != expectedRevision {
			return d.ErrVersionConflict(map[string]any{"expected": expectedRevision, "actual": srv.Revision})
		}
		inUse, err := s.repo.IsMCPServerInUse(txctx, p.TenantID, id)
		if err != nil {
			return err
		}
		if inUse {
			return d.ErrResourceInUse(map[string]any{"reason": "mcp server is currently referenced by tools"})
		}
		if err := s.repo.DeleteMCPServer(txctx, p.TenantID, id, expectedRevision); err != nil {
			return err
		}
		return s.emitMCPAudit(txctx, p, MCPAuditEvent{
			Action:      "agent.mcp_server_deleted",
			ServerID:    id,
			ServerTitle: srv.Title,
			Outcome:     "succeeded",
			Revision:    expectedRevision + 1,
		})
	})
	if err != nil {
		return nil, err
	}

	return &d.Deleted{
		ID:       id,
		Revision: expectedRevision + 1,
		Deleted:  true,
	}, nil
}

// DiscoverMCPServer probes an external MCP server (2026-07-28 + legacy fallback) for tools and resources.
func (s *GovernanceService) DiscoverMCPServer(ctx context.Context, p identity.Principal, id string) (*d.MCPDiscoveryResult, error) {
	if err := s.AuthorizeAdmin(p, false); err != nil {
		return nil, err
	}
	if !scope.ValidID(id) {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "invalid mcp_server_id"})
	}
	if s.mcpInspector == nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp inspector is not configured"})
	}
	srv, err := s.repo.GetMCPServer(ctx, p.TenantID, id)
	if err != nil {
		return nil, err
	}
	if !srv.Enabled || !srv.CredentialBound || srv.TenantID != p.TenantID {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp server is disabled"})
	}
	res, discErr := s.mcpInspector.DiscoverServer(ctx, srv)
	outcome := "succeeded"
	if discErr != nil {
		outcome = "failed"
	}
	_ = s.manager.Within(ctx, func(txctx context.Context) error {
		return s.emitMCPAudit(txctx, p, MCPAuditEvent{
			Action:      "agent.mcp_server_discovered",
			ServerID:    srv.ID,
			ServerTitle: srv.Title,
			Outcome:     outcome,
			Revision:    srv.Revision,
		})
	})
	return res, discErr
}

// DiscoverMCPServerForSync loads an enabled MCP server and fetches remote tools outside any DB transaction.
func (s *GovernanceService) DiscoverMCPServerForSync(ctx context.Context, p identity.Principal, id string) (*d.MCPServer, *d.MCPDiscoveryResult, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, nil, err
	}
	if !scope.ValidID(id) {
		return nil, nil, d.ErrValidationFailed(map[string]any{"reason": "invalid mcp_server_id"})
	}
	if s.mcpInspector == nil {
		return nil, nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp inspector is not configured"})
	}
	srv, err := s.repo.GetMCPServer(ctx, p.TenantID, id)
	if err != nil {
		return nil, nil, err
	}
	if !srv.Enabled || !srv.CredentialBound || srv.TenantID != p.TenantID {
		return nil, nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp server is disabled"})
	}
	if !slices.Contains(srv.AllowedMethods, "tools/list") {
		return nil, nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp server does not allow tools/list"})
	}
	disc, err := s.mcpInspector.DiscoverServer(ctx, srv)
	if err != nil {
		return nil, nil, err
	}
	return srv, disc, nil
}

// SyncMCPServerTools discovers remote MCP tools and freezes selected tools into tenant agent_tools.
func (s *GovernanceService) SyncMCPServerTools(ctx context.Context, p identity.Principal, id string, input MCPSyncToolsInput) (*MCPSyncToolsResult, error) {
	srv, disc, err := s.DiscoverMCPServerForSync(ctx, p, id)
	if err != nil {
		return nil, err
	}
	return s.SyncMCPServerToolsWithDiscovery(ctx, p, srv, disc, input)
}

// SyncMCPServerToolsWithDiscovery persists pre-discovered remote MCP tools inside a single DB transaction.
func (s *GovernanceService) SyncMCPServerToolsWithDiscovery(ctx context.Context, p identity.Principal, srv *d.MCPServer, disc *d.MCPDiscoveryResult, input MCPSyncToolsInput) (*MCPSyncToolsResult, error) {
	if err := s.AuthorizeAdmin(p, true); err != nil {
		return nil, err
	}
	if srv == nil || disc == nil {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "mcp server discovery payload required"})
	}
	if !srv.Enabled || !srv.CredentialBound || srv.TenantID != p.TenantID {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp server is disabled"})
	}
	if !slices.Contains(srv.AllowedMethods, "tools/list") {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp server does not allow tools/list"})
	}

	timeout := input.TimeoutSeconds
	if timeout <= 0 {
		timeout = 30
	}
	if timeout > 120 {
		timeout = 120
	}
	sideEffect := strings.TrimSpace(input.SideEffect)
	if sideEffect == "" {
		sideEffect = string(d.SideEffectExternal)
	}
	approvalRequired := sideEffect == string(d.SideEffectExternal)
	if input.ApprovalRequired != nil {
		approvalRequired = *input.ApprovalRequired
	}
	if sideEffect == string(d.SideEffectExternal) {
		approvalRequired = true
	}

	filterSet := map[string]bool{}
	for _, n := range input.ToolNames {
		if trimmed := strings.TrimSpace(n); trimmed != "" {
			filterSet[trimmed] = true
		}
	}

	prefix := sanitizeToolKeySegment(input.ToolKeyPrefix)
	if prefix == "" {
		prefix = "mcp"
	}

	var synced []d.ToolView
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		current, err := s.repo.GetMCPServer(txctx, p.TenantID, srv.ID)
		if err != nil {
			return err
		}
		if current.Revision != srv.Revision {
			return d.ErrVersionConflict(map[string]any{"reason": "MCP server changed during discovery"})
		}
		for _, rt := range disc.Tools {
			if len(filterSet) > 0 && !filterSet[rt.Name] {
				continue
			}
			if _, err := s.allowlist.ToolLimits(current, rt.Name, sideEffect); err != nil {
				return d.ErrInvalidConfiguration(map[string]any{"reason": "MCP tool or side effect denied by deployment"})
			}
			toolKey := buildSyncedToolKey(prefix, rt.Name)
			title := strings.TrimSpace(rt.Title)
			if title == "" {
				title = rt.Name
			}
			title = truncateUTF8ByBytes(title, 120)
			inSchema := rt.InputSchema
			if len(inSchema) == 0 {
				inSchema = json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`)
			} else {
				inSchema = ensureStrictObjectSchema(inSchema)
			}
			outSchema := rt.OutputSchema
			if len(outSchema) == 0 {
				outSchema = json.RawMessage(`{"type":"object","additionalProperties":false}`)
			} else {
				outSchema = ensureStrictObjectSchema(outSchema)
			}
			srvID := srv.ID
			remoteName := rt.Name
			description := truncateUTF8ByRunes(strings.TrimSpace(rt.Description), 4000)
			if err := d.ValidateTool(toolKey, title, inSchema, outSchema, sideEffect, approvalRequired, timeout, &srvID, &remoteName); err != nil {
				return err
			}
			now := time.Now().UTC()
			existingTool, existingVer, getErr := s.repo.GetToolByKey(txctx, p.TenantID, toolKey)
			if getErr == nil && existingTool != nil && existingVer != nil {
				if existingVer.MCPServerID == nil || *existingVer.MCPServerID != srv.ID {
					return d.ErrResourceInUse(map[string]any{"reason": "tool_key is already owned by a builtin or different MCP server", "tool_key": toolKey})
				}
				verID := uuid.NewString()
				ver := &d.ToolVersion{
					ID:                verID,
					TenantID:          p.TenantID,
					CreatedAt:         now,
					UpdatedAt:         now,
					ToolID:            existingTool.ID,
					Version:           existingVer.Version + 1,
					InputSchema:       inSchema,
					OutputSchema:      outSchema,
					SideEffect:        sideEffect,
					ApprovalRequired:  approvalRequired,
					TimeoutSeconds:    timeout,
					MCPServerID:       &srvID,
					MCPServerRevision: srv.Revision,
					RemoteToolName:    &remoteName,
					Description:       description,
				}
				existingTool.Title = title
				existingTool.Enabled = input.Enabled
				existingTool.CurrentVersionID = &verID
				existingTool.UpdatedAt = now
				if err := s.repo.UpdateTool(txctx, p.TenantID, existingTool, ver, existingTool.Revision); err != nil {
					return err
				}
				synced = append(synced, d.ToolView{
					ID:               existingTool.ID,
					Revision:         existingTool.Revision + 1,
					CreatedAt:        existingTool.CreatedAt,
					UpdatedAt:        now,
					ToolKey:          existingTool.ToolKey,
					Title:            existingTool.Title,
					Enabled:          existingTool.Enabled,
					ExecutionStatus:  s.executionStatus(txctx, p.TenantID, d.ToolView{ToolKey: existingTool.ToolKey, Enabled: existingTool.Enabled, CurrentVersionID: ver.ID, InputSchema: ver.InputSchema, OutputSchema: ver.OutputSchema, SideEffect: ver.SideEffect, ApprovalRequired: ver.ApprovalRequired, TimeoutSeconds: ver.TimeoutSeconds, MCPServerID: ver.MCPServerID, RemoteToolName: ver.RemoteToolName}),
					InputSchema:      ver.InputSchema,
					OutputSchema:     ver.OutputSchema,
					SideEffect:       ver.SideEffect,
					ApprovalRequired: ver.ApprovalRequired,
					TimeoutSeconds:   ver.TimeoutSeconds,
					MCPServerID:      ver.MCPServerID,
					RemoteToolName:   ver.RemoteToolName,
					CurrentVersionID: ver.ID,
					Version:          ver.Version,
				})
				continue
			}

			toolID := uuid.NewString()
			verID := uuid.NewString()
			tool := &d.AgentTool{
				ID:               toolID,
				TenantID:         p.TenantID,
				CreatedAt:        now,
				UpdatedAt:        now,
				Revision:         1,
				ToolKey:          toolKey,
				Title:            title,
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
				InputSchema:       inSchema,
				OutputSchema:      outSchema,
				SideEffect:        sideEffect,
				ApprovalRequired:  approvalRequired,
				TimeoutSeconds:    timeout,
				MCPServerID:       &srvID,
				MCPServerRevision: srv.Revision,
				RemoteToolName:    &remoteName,
				Description:       description,
			}
			if err := s.repo.CreateTool(txctx, p.TenantID, tool, ver); err != nil {
				return err
			}
			synced = append(synced, d.ToolView{
				ID:               tool.ID,
				Revision:         tool.Revision,
				CreatedAt:        tool.CreatedAt,
				UpdatedAt:        tool.UpdatedAt,
				ToolKey:          tool.ToolKey,
				Title:            tool.Title,
				Enabled:          tool.Enabled,
				ExecutionStatus:  s.executionStatus(txctx, p.TenantID, d.ToolView{ToolKey: tool.ToolKey, Enabled: tool.Enabled, CurrentVersionID: ver.ID, InputSchema: ver.InputSchema, OutputSchema: ver.OutputSchema, SideEffect: ver.SideEffect, ApprovalRequired: ver.ApprovalRequired, TimeoutSeconds: ver.TimeoutSeconds, MCPServerID: ver.MCPServerID, RemoteToolName: ver.RemoteToolName}),
				InputSchema:      ver.InputSchema,
				OutputSchema:     ver.OutputSchema,
				SideEffect:       ver.SideEffect,
				ApprovalRequired: ver.ApprovalRequired,
				TimeoutSeconds:   ver.TimeoutSeconds,
				MCPServerID:      ver.MCPServerID,
				RemoteToolName:   ver.RemoteToolName,
				CurrentVersionID: ver.ID,
				Version:          ver.Version,
			})
		}
		syncedCount := len(synced)
		return s.emitMCPAudit(txctx, p, MCPAuditEvent{
			Action:      "agent.mcp_server_tools_synced",
			ServerID:    srv.ID,
			ServerTitle: srv.Title,
			Outcome:     "succeeded",
			Revision:    srv.Revision,
			SyncedCount: &syncedCount,
		})
	})
	if err != nil {
		return nil, err
	}

	return &MCPSyncToolsResult{
		MCPServerID:     srv.ID,
		ProtocolVersion: disc.ProtocolVersion,
		SyncedCount:     len(synced),
		Tools:           synced,
	}, nil
}

func sanitizeToolKeySegment(raw string) string {
	lower := strings.ToLower(strings.TrimSpace(raw))
	cleaned := sanitizeKeyRe.ReplaceAllString(lower, "_")
	cleaned = strings.Trim(cleaned, "_")
	return cleaned
}

func buildSyncedToolKey(prefix, remoteName string) string {
	seg := sanitizeToolKeySegment(remoteName)
	if seg == "" {
		seg = "tool"
	}
	key := prefix + "_" + seg
	if key[0] < 'a' || key[0] > 'z' {
		key = "t_" + key
	}
	if len(key) > 64 {
		key = key[:64]
	}
	return key
}

// truncateUTF8ByRunes keeps at most maxRunes characters.
func truncateUTF8ByRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if maxRunes <= 0 || len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}

func truncateUTF8ByBytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	var b strings.Builder
	for _, r := range s {
		rl := utf8.RuneLen(r)
		if rl < 0 || b.Len()+rl > maxBytes {
			break
		}
		b.WriteRune(r)
	}
	return b.String()
}

func ensureStrictObjectSchema(raw json.RawMessage) json.RawMessage {
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed == nil {
		return raw
	}
	if typ, ok := parsed["type"].(string); ok && typ == "object" {
		if addl, has := parsed["additionalProperties"]; !has || addl == true {
			parsed["additionalProperties"] = false
			if encoded, err := json.Marshal(parsed); err == nil {
				return encoded
			}
		}
	}
	return raw
}
