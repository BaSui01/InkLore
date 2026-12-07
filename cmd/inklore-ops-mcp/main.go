package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"InkLore/internal/opsmcp"
)

func main() {
	baseURL := os.Getenv("INKLORE_API_URL")
	repoRoot := os.Getenv("INKLORE_REPO_ROOT")
	if repoRoot == "" {
		repoRoot, _ = os.Getwd()
	}
	srv, err := opsmcp.NewServer(baseURL, repoRoot)
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "inklore-ops-mcp init error: %v\n", err)
		os.Exit(1)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := srv.ServeStdio(ctx, os.Stdin, os.Stdout); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "inklore-ops-mcp error: %v\n", err)
		os.Exit(1)
	}
}
