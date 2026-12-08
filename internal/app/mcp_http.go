package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"

	"InkLore/internal/opsmcp"
	"InkLore/internal/platform/audit"
	"InkLore/internal/platform/identity"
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

// registerMCPRoutes mounts MCP Streamable HTTP (2026-07-28 + dual-era 2025-03-26..2025-11-25)
// and deprecated HTTP+SSE (2024-11-05) endpoints directly on the Gin router.
func (a *App) registerMCPRoutes(engine *gin.Engine) error {
	repoRoot, _ := os.Getwd()
	var srvOpts []opsmcp.ServerOption
	if strings.EqualFold(strings.TrimSpace(os.Getenv("INKLORE_MCP_ROUTING_HEADERS")), "true") {
		srvOpts = append(srvOpts, opsmcp.WithRoutingHeaders(true))
	}
	if a.platform != nil && a.platform.Audit != nil {
		auditStore := a.platform.Audit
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
				changes = []audit.SafeChange{{Field: "session_id", After: &sid}}
			}
			audience := principal.Audience
			if audience != "admin" && audience != "creator" && audience != "system" {
				audience = "admin"
			}
			_, _ = auditStore.Append(ctx, audit.Record{
				TenantID:    principal.TenantID,
				ActorID:     &principal.UserID,
				Audience:    audience,
				Action:      "platform.opsmcp_tool_called",
				Outcome:     outcome,
				ResourceID:  resourceID,
				RequestID:   requestID,
				TraceID:     traceID,
				SafeChanges: changes,
			})
		}))
	}
	srv, err := opsmcp.NewServerWithOptions("http://in-process.local", repoRoot, srvOpts...)
	if err != nil {
		return err
	}
	srv.SetTransport(ginRoundTripper{engine: engine})
	var opts []opsmcp.HTTPTransportOption
	if a.platform != nil {
		opts = append(opts, opsmcp.WithAllowedOrigins(a.platform.AdminOrigin, a.platform.CreatorOrigin))
	}
	transport := opsmcp.NewHTTPTransport(srv, opts...)

	guard := func(h http.HandlerFunc) gin.HandlerFunc {
		return func(c *gin.Context) {
			principal, ok := a.authenticate(c, "admin")
			if !ok {
				return
			}
			isOperator := slices.Contains(principal.Roles, "operator")
			if a.platform != nil && a.platform.Identity != nil {
				current, authErr := a.platform.Identity.Authorize(c.Request.Context(), principal, "operator", "auditor")
				if authErr != nil {
					response.Fail(c, authErr)
					return
				}
				principal = current
				_, opErr := a.platform.Identity.Authorize(c.Request.Context(), principal, "operator")
				isOperator = (opErr == nil)
			}
			ctx := context.WithValue(c.Request.Context(), mcpPrincipalCtxKey{}, principal)
			ctx = opsmcp.WithAuthOverride(ctx, opsmcp.AuthOverride{ReadOnly: !isOperator})
			c.Request = c.Request.WithContext(ctx)
			h(c.Writer, c.Request)
		}
	}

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
