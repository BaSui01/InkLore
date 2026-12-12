package opsmcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestOpsMCPResourcePathsMatchBackendRoutes(t *testing.T) {
	t.Parallel()

	raw, err := os.ReadFile(filepath.Join("..", "..", "docs", "system-design", "api", "openapi.json"))
	if err != nil {
		t.Fatalf("read openapi.json: %v", err)
	}
	var doc struct {
		Paths map[string]any `json:"paths"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parse openapi.json: %v", err)
	}

	knownOpenAPI := make(map[string]bool, len(doc.Paths))
	knownPrefixes := make([]string, 0, len(doc.Paths))
	for oaPath := range doc.Paths {
		knownOpenAPI[oaPath] = true
		knownPrefixes = append(knownPrefixes, oaPath)
	}

	// Only explicitly tracked runtime-only routes may be absent from openapi.json.
	knownRuntimeOnlyOpenAPIGaps := map[string]bool{
		"agents_search_providers": true,
		"llm_protocols":           true,
		"mcp_keys":                true,
		"mcp_settings":            true,
		"log_settings":            true,
	}

	// Also collect mounted Gin routes from Go transport/app sources.
	internalRoot := filepath.Join("..", "..", "internal")
	err = filepath.WalkDir(internalRoot, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		if !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		slash := filepath.ToSlash(p)
		if !strings.Contains(slash, "/transport/") && !strings.Contains(slash, "/internal/app/") {
			return nil
		}
		src, readErr := os.ReadFile(p)
		if readErr != nil {
			return readErr
		}
		text := string(src)
		for _, base := range resourcePaths {
			if strings.Contains(text, `"`+base+`"`) {
				knownPrefixes = append(knownPrefixes, base)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("scan backend transport routes: %v", err)
	}

	for name, base := range resourcePaths {
		if !strings.HasPrefix(base, "/v1/") {
			t.Fatalf("resource %q path %q must start with /v1/", name, base)
		}
		foundBackend := false
		for _, mounted := range knownPrefixes {
			if mounted == base || strings.HasPrefix(mounted, base+"/") {
				foundBackend = true
				break
			}
		}
		if !foundBackend {
			t.Fatalf("resource %q (%s) has no matching path in openapi.json or backend Go transport routes", name, base)
		}
		foundOpenAPI := false
		for oaPath := range knownOpenAPI {
			if oaPath == base || strings.HasPrefix(oaPath, base+"/") {
				foundOpenAPI = true
				break
			}
		}
		if !foundOpenAPI && !knownRuntimeOnlyOpenAPIGaps[name] {
			t.Errorf("resource %q (%s) drifted from openapi.json without allowlist entry", name, base)
		}
	}
}

func TestOpsMCPActionOperationsAndReadOnlyGuards(t *testing.T) {
	t.Parallel()

	if len(adminActionOperations) == 0 {
		t.Fatalf("adminActionOperations must not be empty")
	}
	sorted := slices.Clone(adminActionOperations)
	slices.Sort(sorted)
	if !slices.Equal(adminActionOperations, sorted) {
		t.Fatalf("adminActionOperations must remain sorted alphabetically")
	}
	seen := make(map[string]bool, len(adminActionOperations))
	for _, op := range adminActionOperations {
		if seen[op] {
			t.Fatalf("duplicate admin_action operation %q", op)
		}
		seen[op] = true
	}

	// Verify toolDefinitions() schema completeness
	for _, def := range toolDefinitions() {
		name, _ := def["name"].(string)
		if name == "" || def["description"] == "" || def["inputSchema"] == nil || def["annotations"] == nil {
			t.Fatalf("incomplete tool definition: %#v", def)
		}
	}

	upstreamCalls := 0
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":"ok","data":{"items":[]}}`))
	}))
	defer stub.Close()

	rwSrv, err := NewServerWithOptions(stub.URL, "")
	if err != nil {
		t.Fatalf("NewServerWithOptions rwSrv: %v", err)
	}
	for _, op := range adminActionOperations {
		args := map[string]any{
			"operation": op,
			"id":        "11111111-1111-4111-8111-111111111111",
			"path":      "/v1/platform/status",
			"method":    "GET",
			"body":      map[string]any{"probe": true},
		}
		text, _, _ := rwSrv.toolAdminAction(context.Background(), args)
		if strings.HasPrefix(text, "unsupported operation:") {
			t.Fatalf("operation %q in adminActionOperations is unhandled in toolAdminAction", op)
		}
	}

	// mcp_keys must always stay read-only even on a read-write OpsMCP server
	before := upstreamCalls
	for _, act := range []string{"create", "update", "delete", "batch_create"} {
		_, _, isErr, unknown := rwSrv.callTool(context.Background(), "admin_crud", map[string]any{
			"resource": "mcp_keys",
			"action":   act,
			"id":       "k1",
			"items":    []any{map[string]any{"name": "k"}},
		})
		if unknown || !isErr {
			t.Fatalf("mcp_keys %s must return isErr=true, unknown=%v isErr=%v", act, unknown, isErr)
		}
	}
	if upstreamCalls != before {
		t.Fatalf("mcp_keys mutation guard must block before hitting upstream API")
	}

	// WithReadOnly(true) must block mutating CRUD and actions before hitting upstream API
	roSrv, err := NewServerWithOptions(stub.URL, "", WithReadOnly(true))
	if err != nil {
		t.Fatalf("NewServerWithOptions roSrv: %v", err)
	}
	beforeRO := upstreamCalls
	for _, act := range []string{"create", "update", "delete", "batch_create", "batch_update", "batch_delete"} {
		_, _, isErr, unknown := roSrv.callTool(context.Background(), "admin_crud", map[string]any{
			"resource": "llm_providers",
			"action":   act,
			"id":       "p1",
		})
		if unknown || !isErr {
			t.Fatalf("read-only server must reject admin_crud %s", act)
		}
	}
	for _, mutOp := range []string{"wallet_adjust", "logs_purge", "member_reset_password", "agent_run_force_cancel"} {
		_, _, isErr, unknown := roSrv.callTool(context.Background(), "admin_action", map[string]any{
			"operation": mutOp,
			"id":        "11111111-1111-4111-8111-111111111111",
		})
		if unknown || !isErr {
			t.Fatalf("read-only server must reject admin_action %s", mutOp)
		}
	}
	if upstreamCalls != beforeRO {
		t.Fatalf("read-only guard must block mutations before calling upstream HTTP API (calls=%d)", upstreamCalls-beforeRO)
	}
}
