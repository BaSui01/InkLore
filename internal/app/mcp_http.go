package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"InkLore/internal/opsmcp"
	"InkLore/internal/platform/audit"
	platformerr "InkLore/internal/platform/errors"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/response"
	"InkLore/internal/platform/scope"

	"github.com/gin-gonic/gin"
)

type mcpPrincipalCtxKey struct{}

type ginRoundTripper struct {
	engine *gin.Engine
}

func (g ginRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	cloned := req.Clone(req.Context())
	cloned.RequestURI = cloned.URL.RequestURI()
	g.engine.ServeHTTP(rec, cloned)
	return rec.Result(), nil
}

func parseMCPOriginList(raw string) []string {
	parts := strings.Split(raw, ",")
	seen := make(map[string]bool, len(parts))
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		out = append(out, trimmed)
	}
	return out
}

func normalizeMCPOriginList(items []string) ([]string, error) {
	if len(items) > 32 {
		return nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	seen := make(map[string]bool, len(items))
	out := make([]string, 0, len(items))
	for _, raw := range items {
		trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
		if trimmed == "" {
			continue
		}
		u, err := url.Parse(trimmed)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
			return nil, platformerr.Contract(400, "platform.validation_failed", nil)
		}
		canonical := strings.ToLower(u.Scheme) + "://" + u.Host
		if !seen[canonical] {
			seen[canonical] = true
			out = append(out, canonical)
		}
	}
	return out, nil
}

func sanitizeMCPIdent(val string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(trimmed))
	for _, r := range trimmed {
		if b.Len() >= 80 {
			break
		}
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '.' || r == ':' || r == '/' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	return b.String()
}

func sanitizeMCPServerTitle(val string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == 0 || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, strings.TrimSpace(val))
	if cleaned == "" {
		return ""
	}
	runes := []rune(cleaned)
	if len(runes) > 80 {
		cleaned = string(runes[:80])
	}
	return strings.TrimSpace(cleaned)
}

func appendSafeMCPChange(changes []audit.SafeChange, field, val string) []audit.SafeChange {
	var safe string
	if field == "mcp_server" {
		safe = sanitizeMCPServerTitle(val)
	} else if field == "read_only" || field == "enabled" || field == "routing_headers" || field == "project_logs_enabled" {
		trimmed := strings.TrimSpace(val)
		if trimmed == "true" || trimmed == "false" {
			safe = trimmed
		}
	} else {
		safe = sanitizeMCPIdent(val)
	}
	if safe == "" {
		return changes
	}
	return append(changes, audit.SafeChange{Field: field, After: &safe})
}

func isMCPEndpointPath(path string) bool {
	switch path {
	case "/mcp", "/v1/mcp", "/mcp/sse", "/v1/mcp/sse", "/mcp/messages", "/v1/mcp/messages":
		return true
	default:
		return false
	}
}

func (a *App) isMCPEnabled() bool {
	if a == nil || !a.mcpEnabledInitialized.Load() {
		return true
	}
	return a.mcpEnabled.Load()
}

func (a *App) isMCPReadOnly() bool {
	if a == nil {
		return false
	}
	return a.mcpReadOnly.Load()
}

func (a *App) isMCPOriginAllowedForCORS(origin, path, host string) bool {
	if a == nil || !isMCPEndpointPath(path) || a.mcpTransportOriginCheck == nil {
		return false
	}
	return a.mcpTransportOriginCheck(origin, host)
}

// registerMCPRoutes mounts MCP Streamable HTTP (2026-07-28 + dual-era 2025-03-26..2025-11-25),
// deprecated HTTP+SSE (2024-11-05), and runtime Ops MCP configuration endpoints on the Gin router.
func (a *App) registerMCPRoutes(engine *gin.Engine) error {
	repoRoot, _ := os.Getwd()

	initialRoutingHeaders := strings.EqualFold(strings.TrimSpace(os.Getenv("INKLORE_MCP_ROUTING_HEADERS")), "true")
	initialReadOnly := true
	initialEnabled := false
	initialRev := 0
	var initialExtraOrigins []string

	if a.db == nil {
		initialEnabled = true
		initialReadOnly = false
	} else {
		var row struct {
			Enabled        bool   `gorm:"column:enabled"`
			ReadOnly       bool   `gorm:"column:read_only"`
			RoutingHeaders bool   `gorm:"column:routing_headers"`
			AllowedOrigins string `gorm:"column:allowed_origins"`
			Revision       int    `gorm:"column:revision"`
		}
		res := a.db.Raw("SELECT enabled, read_only, routing_headers, allowed_origins, revision FROM platform_mcp_settings WHERE id = 1").Scan(&row)
		if res.Error != nil {
			logger.FromContext(context.Background()).Error("mcp_settings_startup_load_failed", "domain", "mcp", "error", res.Error.Error())
		} else if res.RowsAffected > 0 {
			initialEnabled = row.Enabled
			initialReadOnly = row.ReadOnly
			initialRoutingHeaders = row.RoutingHeaders
			initialExtraOrigins = parseMCPOriginList(row.AllowedOrigins)
			initialRev = row.Revision
		}
	}
	a.mcpSettingsMu.Lock()
	a.mcpEnabled.Store(initialEnabled)
	a.mcpReadOnly.Store(initialReadOnly)
	a.mcpSettingsRev = initialRev
	a.mcpEnabledInitialized.Store(true)
	a.mcpSettingsMu.Unlock()

	var srvOpts []opsmcp.ServerOption
	if initialReadOnly {
		srvOpts = append(srvOpts, opsmcp.WithReadOnly(true))
	}
	if initialRoutingHeaders {
		srvOpts = append(srvOpts, opsmcp.WithRoutingHeaders(true))
	}
	if a.platform != nil && a.platform.Audit != nil && a.platform.UoW != nil {
		auditStore := a.platform.Audit
		uowMgr := a.platform.UoW
		srvOpts = append(srvOpts, opsmcp.WithAuditHook(func(ctx context.Context, ev opsmcp.OpsAuditEvent) {
			principal, ok := ctx.Value(mcpPrincipalCtxKey{}).(identity.Principal)
			if !ok || !scope.ValidID(principal.TenantID) || !scope.ValidID(principal.UserID) {
				return
			}
			requestID, traceID := correlation(ctx)
			outcome := "succeeded"
			if ev.Denied {
				outcome = "denied"
			} else if ev.IsError {
				outcome = "failed"
			}
			var resourceID *string
			if scope.ValidID(ev.TargetID) {
				target := ev.TargetID
				resourceID = &target
			}
			var changes []audit.SafeChange
			if scope.ValidID(principal.SessionID) {
				sid := principal.SessionID
				changes = append(changes, audit.SafeChange{Field: "session_id", After: &sid})
			}
			changes = appendSafeMCPChange(changes, "mcp_tool", ev.ToolName)
			if ev.Operation != "" {
				changes = appendSafeMCPChange(changes, "mcp_operation", ev.Operation)
			} else if ev.Action != "" {
				changes = appendSafeMCPChange(changes, "mcp_operation", ev.Action)
			}
			if ev.Resource != "" {
				changes = appendSafeMCPChange(changes, "mcp_resource", ev.Resource)
			}
			changes = appendSafeMCPChange(changes, "read_only", strconv.FormatBool(ev.ReadOnly))

			audience := principal.Audience
			if audience != "admin" && audience != "creator" && audience != "system" {
				audience = "admin"
			}
			if logErr := uowMgr.Within(ctx, func(txCtx context.Context) error {
				_, err := auditStore.Append(txCtx, audit.Record{
					TenantID:    principal.TenantID,
					ActorID:     &principal.UserID,
					Audience:    audience,
					Action:      audit.ActionOpsMCPToolCalled,
					Outcome:     outcome,
					ResourceID:  resourceID,
					RequestID:   requestID,
					TraceID:     traceID,
					SafeChanges: changes,
				})
				return err
			}); logErr != nil {
				logger.FromContext(ctx).Warn("opsmcp_audit_append_failed", "domain", "mcp", "tool", ev.ToolName, "error", logErr.Error())
			}
			logger.FromContext(ctx).Info("opsmcp_tool_called",
				"domain", "mcp",
				"operation", "MCP "+ev.ToolName,
				"mcp_tool", ev.ToolName,
				"mcp_resource", ev.Resource,
				"outcome", outcome,
			)
		}))
	}
	srv, err := opsmcp.NewServerWithOptions("http://in-process.local", repoRoot, srvOpts...)
	if err != nil {
		return err
	}
	srv.SetTransport(ginRoundTripper{engine: engine})
	var opts []opsmcp.HTTPTransportOption
	if a.platform != nil && a.platform.AdminOrigin != "" {
		opts = append(opts, opsmcp.WithAllowedOrigins(a.platform.AdminOrigin))
	}
	transport := opsmcp.NewHTTPTransport(srv, opts...)
	transport.SetExtraAllowedOrigins(initialExtraOrigins)
	a.mcpTransportOriginCheck = transport.IsOriginAllowed

	guard := func(h http.HandlerFunc) gin.HandlerFunc {
		return func(c *gin.Context) {
			principal, ok := a.authenticate(c, "admin")
			if !ok {
				return
			}
			isSuperAdmin := slices.Contains(principal.GlobalRoles, "super_admin")
			isOperator := isSuperAdmin || slices.Contains(principal.Roles, "operator")
			if a.platform != nil && a.platform.Identity != nil {
				current, authErr := a.platform.Identity.Authorize(c.Request.Context(), principal, "operator", "auditor")
				if authErr != nil {
					response.Fail(c, authErr)
					return
				}
				principal = current
				isSuperAdmin = slices.Contains(principal.GlobalRoles, "super_admin")
				_, opErr := a.platform.Identity.Authorize(c.Request.Context(), principal, "operator")
				isOperator = isSuperAdmin || (opErr == nil)
			}
			if !a.mcpEnabled.Load() {
				if a.platform != nil && a.platform.Audit != nil && a.platform.UoW != nil {
					requestID, traceID := response.IDs(c)
					if traceID == "" {
						_, traceID = correlation(c.Request.Context())
					}
					if !scope.ValidID(requestID) {
						requestID, _ = correlation(c.Request.Context())
					}
					_ = a.platform.UoW.Within(c.Request.Context(), func(txCtx context.Context) error {
						var changes []audit.SafeChange
						if scope.ValidID(principal.SessionID) {
							sid := principal.SessionID
							changes = append(changes, audit.SafeChange{Field: "session_id", After: &sid})
						}
						changes = appendSafeMCPChange(changes, "mcp_operation", "transport_disabled")
						_, appendErr := a.platform.Audit.Append(txCtx, audit.Record{
							TenantID:    principal.TenantID,
							ActorID:     &principal.UserID,
							Audience:    "admin",
							Action:      audit.ActionOpsMCPToolCalled,
							Outcome:     "denied",
							RequestID:   requestID,
							TraceID:     traceID,
							SafeChanges: changes,
						})
						return appendErr
					})
				}
				response.Fail(c, platformerr.Contract(503, "platform.dependency_unavailable", nil))
				return
			}
			ctx := context.WithValue(c.Request.Context(), mcpPrincipalCtxKey{}, principal)
			ctx = opsmcp.WithAuthOverride(ctx, opsmcp.AuthOverride{
				ReadOnly:     !isOperator,
				IsSuperAdmin: isSuperAdmin,
				OwnerKey:     principal.TenantID + ":" + principal.UserID + ":" + principal.SessionID,
			})
			c.Request = c.Request.WithContext(ctx)
			h(c.Writer, c.Request)
		}
	}

	// Runtime configuration API for embedded project Ops MCP server.
	buildSettingsResponse := func(enabled, readOnly, routingHeaders bool, allowedOrigins []string, revision int, updatedAt *time.Time) gin.H {
		if allowedOrigins == nil {
			allowedOrigins = []string{}
		}
		runtimeOrigins := transport.ExtraAllowedOrigins()
		if runtimeOrigins == nil {
			runtimeOrigins = []string{}
		}
		return gin.H{
			"enabled":                     enabled,
			"read_only":                   readOnly,
			"routing_headers":             routingHeaders,
			"allowed_origins":             allowedOrigins,
			"revision":                    revision,
			"updated_at":                  updatedAt,
			"runtime_enabled":             a.mcpEnabled.Load(),
			"runtime_read_only":           srv.ReadOnly(),
			"runtime_routing_headers":     srv.RoutingHeaders(),
			"runtime_allowed_origins":     runtimeOrigins,
			"server_name":                 opsmcp.ServerName,
			"server_version":              opsmcp.ServerVersion,
			"latest_protocol_version":     opsmcp.LatestProtocolVersion,
			"supported_protocol_versions": opsmcp.SupportedProtocolVersions(),
			"endpoints":                   []string{"/mcp", "/v1/mcp", "/mcp/sse", "/v1/mcp/sse"},
			"tools":                       srv.ToolCatalog(),
			"resources":                   srv.ResourceNames(),
		}
	}

	engine.GET("/v1/platform/mcp-settings", func(c *gin.Context) {
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		enabled := a.mcpEnabled.Load()
		readOnly := srv.ReadOnly()
		routingHeaders := srv.RoutingHeaders()
		allowedOrigins := transport.ExtraAllowedOrigins()
		revision := 1
		var updatedAt *time.Time

		err := a.platform.UoW.Within(c.Request.Context(), func(ctx context.Context) error {
			current, err := a.platform.Identity.Authorize(ctx, principal, "operator", "auditor")
			if err != nil {
				return err
			}
			if current.Audience != "admin" {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
			db, err := a.platform.UoW.Require(ctx)
			if err != nil {
				return err
			}
			var row struct {
				Enabled        bool      `gorm:"column:enabled"`
				ReadOnly       bool      `gorm:"column:read_only"`
				RoutingHeaders bool      `gorm:"column:routing_headers"`
				AllowedOrigins string    `gorm:"column:allowed_origins"`
				Revision       int       `gorm:"column:revision"`
				UpdatedAt      time.Time `gorm:"column:updated_at"`
			}
			res := db.Raw("SELECT enabled, read_only, routing_headers, allowed_origins, revision, updated_at FROM platform_mcp_settings WHERE id = 1").Scan(&row)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected > 0 {
				enabled = row.Enabled
				readOnly = row.ReadOnly
				routingHeaders = row.RoutingHeaders
				allowedOrigins = parseMCPOriginList(row.AllowedOrigins)
				revision = row.Revision
				ts := row.UpdatedAt.UTC()
				updatedAt = &ts
			}
			return nil
		})
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, http.StatusOK, buildSettingsResponse(enabled, readOnly, routingHeaders, allowedOrigins, revision, updatedAt))
	})

	engine.PUT("/v1/platform/mcp-settings", func(c *gin.Context) {
		var wire struct {
			Enabled          *bool    `json:"enabled"`
			ReadOnly         *bool    `json:"read_only"`
			RoutingHeaders   *bool    `json:"routing_headers"`
			AllowedOrigins   []string `json:"allowed_origins"`
			ExpectedRevision int      `json:"expected_revision"`
		}
		if err := httpguard.DecodeJSON(c, &wire); err != nil {
			response.Fail(c, err)
			return
		}
		if wire.Enabled == nil || wire.ReadOnly == nil || wire.RoutingHeaders == nil || wire.ExpectedRevision < 1 {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}
		normalizedOrigins, originErr := normalizeMCPOriginList(wire.AllowedOrigins)
		if originErr != nil {
			response.Fail(c, originErr)
			return
		}
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		if principal.MCPKeyID != "" {
			response.Fail(c, platformerr.Contract(403, "auth.forbidden", nil))
			return
		}
		if !a.sessionOrigin(c, "admin", false) {
			return
		}
		if err := a.platform.Identity.ValidateCSRF(c.Request.Context(), principal, c.GetHeader("X-CSRF-Token")); err != nil {
			response.Fail(c, err)
			return
		}
		body, err := json.Marshal(wire)
		if err != nil {
			response.Fail(c, err)
			return
		}
		requestID, traceID := response.IDs(c)
		originsJoined := strings.Join(normalizedOrigins, ",")
		result, err := a.platform.Idempotency.Execute(
			c.Request.Context(),
			idempotency.Request{
				TenantID:  principal.TenantID,
				ActorID:   principal.UserID,
				Method:    http.MethodPut,
				Path:      "/v1/platform/mcp-settings",
				Key:       c.GetHeader("Idempotency-Key"),
				Body:      body,
				RequestID: requestID,
				TraceID:   traceID,
			},
			func(ctx context.Context) error {
				current, err := a.platform.Identity.Authorize(ctx, principal, "super_admin")
				if err != nil {
					return err
				}
				if current.Audience != "admin" {
					return platformerr.Contract(403, "auth.forbidden", nil)
				}
				return nil
			},
			func(ctx context.Context) (idempotency.CommandOutcome, error) {
				db, err := a.platform.UoW.Require(ctx)
				if err != nil {
					return idempotency.CommandOutcome{}, err
				}
				res := db.Exec(
					`UPDATE platform_mcp_settings
					 SET enabled = ?, read_only = ?, routing_headers = ?, allowed_origins = ?, revision = revision + 1, updated_by = ?, updated_at = clock_timestamp()
					 WHERE id = 1 AND revision = ?`,
					*wire.Enabled, *wire.ReadOnly, *wire.RoutingHeaders, originsJoined, principal.UserID, wire.ExpectedRevision,
				)
				if res.Error != nil {
					return idempotency.CommandOutcome{}, res.Error
				}
				if res.RowsAffected == 0 {
					return idempotency.CommandOutcome{}, platformerr.Contract(409, "platform.version_conflict", nil)
				}
				newRev := wire.ExpectedRevision + 1
				enabledVal := strconv.FormatBool(*wire.Enabled)
				readOnlyVal := strconv.FormatBool(*wire.ReadOnly)
				routingHeadersVal := strconv.FormatBool(*wire.RoutingHeaders)
				revVal := strconv.Itoa(newRev)
				if a.platform.Audit != nil {
					if _, err := a.platform.Audit.Append(ctx, audit.Record{
						TenantID:  principal.TenantID,
						ActorID:   &principal.UserID,
						Audience:  principal.Audience,
						Action:    audit.ActionMCPSettingsUpdated,
						Outcome:   "succeeded",
						RequestID: requestID,
						TraceID:   traceID,
						SafeChanges: []audit.SafeChange{
							{Field: "enabled", After: &enabledVal},
							{Field: "read_only", After: &readOnlyVal},
							{Field: "routing_headers", After: &routingHeadersVal},
							{Field: "revision", After: &revVal},
						},
					}); err != nil {
						return idempotency.CommandOutcome{}, err
					}
				}
				// Build payload using post-commit target values; apply runtime state only after Execute returns 200.
				now := time.Now().UTC()
				payload := buildSettingsResponse(*wire.Enabled, *wire.ReadOnly, *wire.RoutingHeaders, normalizedOrigins, newRev, &now)
				payload["runtime_enabled"] = *wire.Enabled
				payload["runtime_read_only"] = *wire.ReadOnly
				payload["runtime_routing_headers"] = *wire.RoutingHeaders
				payload["runtime_allowed_origins"] = normalizedOrigins
				raw, err := json.Marshal(payload)
				return idempotency.CommandOutcome{Commit: true, Result: idempotency.Result{Status: http.StatusOK, Body: raw}}, err
			},
		)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if result.Status == http.StatusOK && !result.Replay {
			newRev := wire.ExpectedRevision + 1
			a.mcpSettingsMu.Lock()
			if newRev > a.mcpSettingsRev {
				a.mcpSettingsRev = newRev
				a.mcpEnabled.Store(*wire.Enabled)
				a.mcpReadOnly.Store(*wire.ReadOnly)
				srv.SetReadOnly(*wire.ReadOnly)
				srv.SetRoutingHeaders(*wire.RoutingHeaders)
				transport.SetExtraAllowedOrigins(normalizedOrigins)
			}
			a.mcpSettingsMu.Unlock()
			logger.FromContext(c.Request.Context()).Info("mcp_settings_updated",
				"domain", "mcp",
				"operation", "PUT /v1/platform/mcp-settings",
				"enabled", *wire.Enabled,
				"read_only", *wire.ReadOnly,
				"routing_headers", *wire.RoutingHeaders,
			)
		}
		for key, value := range result.Headers() {
			c.Header(key, value)
		}
		c.Data(result.Status, "application/json; charset=utf-8", result.Body)
	})

	// Admin MCP API keys (hashed at rest in DB; plaintext secret returned once on creation and never persisted in idempotency logs).
	engine.GET("/v1/platform/mcp-keys", func(c *gin.Context) {
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		items, err := a.platform.Identity.ListMCPKeys(c.Request.Context(), principal)
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, http.StatusOK, gin.H{"items": items})
	})

	engine.POST("/v1/platform/mcp-keys", func(c *gin.Context) {
		var wire struct {
			Name          string `json:"name"`
			ReadOnly      bool   `json:"read_only"`
			ExpiresInDays int    `json:"expires_in_days"`
		}
		if err := httpguard.DecodeJSON(c, &wire); err != nil {
			response.Fail(c, err)
			return
		}
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		if !a.sessionOrigin(c, "admin", false) {
			return
		}
		if err := a.platform.Identity.ValidateCSRF(c.Request.Context(), principal, c.GetHeader("X-CSRF-Token")); err != nil {
			response.Fail(c, err)
			return
		}
		requestID, traceID := response.IDs(c)
		var created identity.CreatedMCPAPIKey
		createErr := a.platform.UoW.Within(c.Request.Context(), func(txCtx context.Context) error {
			res, err := a.platform.Identity.CreateMCPKey(txCtx, principal, identity.CreateMCPAPIKeyInput{
				Name:          wire.Name,
				ReadOnly:      wire.ReadOnly,
				ExpiresInDays: wire.ExpiresInDays,
			})
			if err != nil {
				return err
			}
			if a.platform.Audit != nil {
				ro := strconv.FormatBool(res.Key.ReadOnly)
				name := sanitizeMCPServerTitle(res.Key.Name)
				var changes []audit.SafeChange
				if name != "" {
					changes = append(changes, audit.SafeChange{Field: "mcp_server", After: &name})
				}
				changes = append(changes, audit.SafeChange{Field: "read_only", After: &ro})
				if _, appendErr := a.platform.Audit.Append(txCtx, audit.Record{
					TenantID:    principal.TenantID,
					ActorID:     &principal.UserID,
					Audience:    principal.Audience,
					Action:      audit.ActionMCPKeyCreated,
					Outcome:     "succeeded",
					ResourceID:  &res.Key.ID,
					RequestID:   requestID,
					TraceID:     traceID,
					SafeChanges: changes,
				}); appendErr != nil {
					return appendErr
				}
			}
			created = res
			return nil
		})
		if createErr != nil {
			response.Fail(c, createErr)
			return
		}
		response.OK(c, http.StatusCreated, created)
	})

	engine.DELETE("/v1/platform/mcp-keys/:id", func(c *gin.Context) {
		keyID := strings.TrimSpace(c.Param("id"))
		if !scope.ValidID(keyID) {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		if !a.sessionOrigin(c, "admin", false) {
			return
		}
		if err := a.platform.Identity.ValidateCSRF(c.Request.Context(), principal, c.GetHeader("X-CSRF-Token")); err != nil {
			response.Fail(c, err)
			return
		}
		requestID, traceID := response.IDs(c)
		result, err := a.platform.Idempotency.Execute(
			c.Request.Context(),
			idempotency.Request{
				TenantID:  principal.TenantID,
				ActorID:   principal.UserID,
				Method:    http.MethodDelete,
				Path:      "/v1/platform/mcp-keys/" + keyID,
				Key:       c.GetHeader("Idempotency-Key"),
				Body:      json.RawMessage("{}"),
				RequestID: requestID,
				TraceID:   traceID,
			},
			func(ctx context.Context) error {
				current, err := a.platform.Identity.Authorize(ctx, principal, "operator")
				if err != nil {
					return err
				}
				if current.Audience != "admin" {
					return platformerr.Contract(403, "auth.forbidden", nil)
				}
				return nil
			},
			func(ctx context.Context) (idempotency.CommandOutcome, error) {
				revoked, err := a.platform.Identity.RevokeMCPKey(ctx, principal, keyID)
				if err != nil {
					return idempotency.CommandOutcome{}, err
				}
				if a.platform.Audit != nil {
					op := "key_revoked"
					if _, err := a.platform.Audit.Append(ctx, audit.Record{
						TenantID:   principal.TenantID,
						ActorID:    &principal.UserID,
						Audience:   principal.Audience,
						Action:     audit.ActionMCPKeyRevoked,
						Outcome:    "succeeded",
						ResourceID: &keyID,
						RequestID:  requestID,
						TraceID:    traceID,
						SafeChanges: []audit.SafeChange{
							{Field: "mcp_operation", After: &op},
						},
					}); err != nil {
						return idempotency.CommandOutcome{}, err
					}
				}
				raw, err := json.Marshal(gin.H{"revoked": revoked})
				return idempotency.CommandOutcome{Commit: true, Result: idempotency.Result{Status: http.StatusOK, Body: raw}}, err
			},
		)
		if err != nil {
			response.Fail(c, err)
			return
		}
		for key, value := range result.Headers() {
			c.Header(key, value)
		}
		c.Data(result.Status, "application/json; charset=utf-8", result.Body)
	})

	// Streamable HTTP (latest MCP spec)
	for _, path := range []string{"/mcp", "/v1/mcp"} {
		engine.POST(path, guard(transport.HandleStreamable))
		engine.GET(path, guard(transport.HandleStreamable))
		engine.DELETE(path, guard(transport.HandleStreamable))
	}

	// Legacy HTTP+SSE (2024-11-05 MCP spec)
	engine.GET("/mcp/sse", guard(transport.HandleLegacySSE("/mcp/messages")))
	engine.POST("/mcp/messages", guard(transport.HandleLegacyMessages))
	engine.GET("/v1/mcp/sse", guard(transport.HandleLegacySSE("/v1/mcp/messages")))
	engine.POST("/v1/mcp/messages", guard(transport.HandleLegacyMessages))
	return nil
}
