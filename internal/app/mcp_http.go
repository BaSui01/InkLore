package app

import (
	"net/http"
	"net/http/httptest"
	"os"

	"InkLore/internal/opsmcp"

	"github.com/gin-gonic/gin"
)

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

// registerMCPRoutes mounts both MCP Streamable HTTP (2025-03-26 / 2025-06-18)
// and legacy HTTP+SSE (2024-11-05) endpoints directly on the Gin router.
func (a *App) registerMCPRoutes(engine *gin.Engine) error {
	repoRoot, _ := os.Getwd()
	srv, err := opsmcp.NewServer("http://in-process.local", repoRoot)
	if err != nil {
		return err
	}
	srv.SetTransport(ginRoundTripper{engine: engine})
	transport := opsmcp.NewHTTPTransport(srv)

	guard := func(h http.HandlerFunc) gin.HandlerFunc {
		return func(c *gin.Context) {
			if _, ok := a.authenticate(c, "admin"); !ok {
				return
			}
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
