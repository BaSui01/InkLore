package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"InkLore/internal/opsmcp"
)

func main() {
	defaultTransport := strings.TrimSpace(os.Getenv("INKLORE_MCP_TRANSPORT"))
	if defaultTransport == "" {
		defaultTransport = "stdio"
	}
	defaultAddr := strings.TrimSpace(os.Getenv("INKLORE_MCP_ADDR"))
	if defaultAddr == "" {
		defaultAddr = "127.0.0.1:29081"
	}
	defaultAPIURL := strings.TrimSpace(os.Getenv("INKLORE_API_URL"))
	defaultRepoRoot := strings.TrimSpace(os.Getenv("INKLORE_REPO_ROOT"))
	defaultAllowedOrigins := strings.TrimSpace(os.Getenv("INKLORE_MCP_ALLOWED_ORIGINS"))
	defaultReadOnly := strings.EqualFold(strings.TrimSpace(os.Getenv("INKLORE_MCP_READ_ONLY")), "true")
	defaultRoutingHeaders := strings.EqualFold(strings.TrimSpace(os.Getenv("INKLORE_MCP_ROUTING_HEADERS")), "true")

	transportMode := flag.String("transport", defaultTransport, "MCP transport mode: stdio or http")
	listenAddr := flag.String("addr", defaultAddr, "HTTP listen address when -transport=http (recommended localhost only)")
	apiURL := flag.String("api-url", defaultAPIURL, "InkLore API base URL (overrides INKLORE_API_URL)")
	repoRoot := flag.String("repo-root", defaultRepoRoot, "InkLore repository root for local log discovery")
	allowedOrigins := flag.String("allowed-origins", defaultAllowedOrigins, "Comma-separated Origin allowlist for Streamable HTTP")
	readOnly := flag.Bool("read-only", defaultReadOnly, "Forbid mutating operations. agent_run_inspect remains available with paginated, redacted audit data")
	routingHeaders := flag.Bool("routing-headers", defaultRoutingHeaders, "Include MCP 2026-07-28 opt-in x-mcp-header parameter annotations")
	showVersion := flag.Bool("version", false, "Print server name, version, and supported MCP protocol versions")
	flag.Parse()

	if *showVersion {
		fmt.Printf("%s %s (MCP %s)\n", opsmcp.ServerName, opsmcp.ServerVersion, opsmcp.LatestProtocolVersion)
		return
	}

	root := strings.TrimSpace(*repoRoot)
	if root == "" {
		root, _ = os.Getwd()
	}

	srv, err := opsmcp.NewServerWithOptions(*apiURL, root,
		opsmcp.WithReadOnly(*readOnly),
		opsmcp.WithRoutingHeaders(*routingHeaders),
	)
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "inklore-ops-mcp init error: %v\n", err)
		os.Exit(1)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	switch strings.ToLower(strings.TrimSpace(*transportMode)) {
	case "stdio":
		if err := srv.ServeStdio(ctx, os.Stdin, os.Stdout); err != nil && !errors.Is(err, context.Canceled) {
			_, _ = fmt.Fprintf(os.Stderr, "inklore-ops-mcp error: %v\n", err)
			os.Exit(1)
		}

	case "http":
		var origins []string
		for _, o := range strings.Split(*allowedOrigins, ",") {
			if trimmed := strings.TrimSpace(o); trimmed != "" {
				origins = append(origins, trimmed)
			}
		}
		httpTransport := opsmcp.NewHTTPTransport(srv, opsmcp.WithAllowedOrigins(origins...))
		mux := http.NewServeMux()
		mux.HandleFunc("/mcp", httpTransport.HandleStreamable)
		mux.HandleFunc("/v1/mcp", httpTransport.HandleStreamable)
		mux.HandleFunc("/mcp/sse", httpTransport.HandleLegacySSE("/mcp/messages"))
		mux.HandleFunc("/mcp/messages", httpTransport.HandleLegacyMessages)
		mux.HandleFunc("/v1/mcp/sse", httpTransport.HandleLegacySSE("/v1/mcp/messages"))
		mux.HandleFunc("/v1/mcp/messages", httpTransport.HandleLegacyMessages)

		httpSrv := &http.Server{
			Addr:              *listenAddr,
			Handler:           mux,
			ReadHeaderTimeout: 10 * time.Second,
		}
		errCh := make(chan error, 1)
		go func() {
			_, _ = fmt.Fprintf(os.Stderr, "%s %s listening on http://%s/mcp (MCP %s)\n",
				opsmcp.ServerName, opsmcp.ServerVersion, *listenAddr, opsmcp.LatestProtocolVersion)
			if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- err
			}
			close(errCh)
		}()

		select {
		case err := <-errCh:
			if err != nil {
				_, _ = fmt.Fprintf(os.Stderr, "inklore-ops-mcp http error: %v\n", err)
				os.Exit(1)
			}
		case <-ctx.Done():
			shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer shutdownCancel()
			_ = httpSrv.Shutdown(shutdownCtx)
		}

	default:
		_, _ = fmt.Fprintf(os.Stderr, "unsupported transport %q (expected stdio or http)\n", *transportMode)
		os.Exit(2)
	}
}
