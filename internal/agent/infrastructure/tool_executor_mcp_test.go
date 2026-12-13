package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/agent/infrastructure/mcpclient"
	"InkLore/internal/platform/config"
	"InkLore/internal/platform/httpguard"
)

type stubMCPResolver struct{}

func (stubMCPResolver) LookupIP(context.Context, string) ([]net.IP, error) {
	return []net.IP{net.IPv4(93, 184, 216, 34)}, nil
}

type roundTripFuncMCP func(*http.Request) (*http.Response, error)

func (f roundTripFuncMCP) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

type stubGovernanceRepo struct {
	d.GovernanceRepository
	ver      *d.ToolVersion
	srv      *d.MCPServer
	blocked  bool
	released bool
}

func (r *stubGovernanceRepo) GetToolVersion(ctx context.Context, tenantID, versionID string) (*d.AgentTool, *d.ToolVersion, error) {
	if r.ver == nil || r.ver.ID != versionID || r.ver.TenantID != tenantID {
		return nil, nil, errors.New("not found")
	}
	return &d.AgentTool{ID: r.ver.ToolID, TenantID: tenantID, ToolKey: "lore_fact", Enabled: true}, r.ver, nil
}

func (r *stubGovernanceRepo) GetMCPServer(ctx context.Context, tenantID, id string) (*d.MCPServer, error) {
	if r.srv == nil || r.srv.ID != id || r.srv.TenantID != tenantID {
		return nil, errors.New("server not found")
	}
	return r.srv, nil
}

func (r *stubGovernanceRepo) AcquireMCPTool(_ context.Context, _ *d.MCPServer, _ string, _ int, limits d.MCPToolLimits) (string, error) {
	if r.blocked || limits.PerMinute != 10 || limits.MaxConcurrent != 2 {
		return "", errors.New("denied")
	}
	return "lease", nil
}
func (r *stubGovernanceRepo) ReleaseMCPTool(_ context.Context, tenantID, leaseID string) error {
	r.released = leaseID == "lease" && tenantID == r.srv.TenantID
	return nil
}

func TestMCPSecretBoundToAudience(t *testing.T) {
	t.Setenv("INKLORE_MCP_SECRET_PEPPER", "0123456789abcdef0123456789abcdef")
	const tenant = "11111111-1111-4111-8111-111111111111"
	const server = "22222222-2222-4222-8222-222222222222"
	const endpoint = "https://mcp.lore.example/mcp"
	raw, fp, err := (MCPSecretSealer{}).SealSecret(tenant, server, endpoint, "credential")
	if err != nil || raw == "" || fp == "" || strings.Contains(raw, "credential") {
		t.Fatal("sealing failed")
	}
	for _, aad := range [][]byte{
		mcpSecretAAD(server, server, endpoint), mcpSecretAAD(tenant, tenant, endpoint), mcpSecretAAD(tenant, server, endpoint+"/other"),
		[]byte("tenant:" + tenant),
	} {
		if _, err := openAgentSecret(aad, raw); err == nil {
			t.Fatal("audience mismatch was accepted")
		}
	}
}

func TestMCPDeploymentAdmission(t *testing.T) {
	s := &d.MCPServer{TenantID: "11111111-1111-4111-8111-111111111111", Endpoint: "https://mcp.lore.example/mcp", EnvRef: "MCP_NOVEL_LOOKUP", SecretKind: d.MCPSecretKindEnvRef, Enabled: true, CredentialBound: true}
	closed, err := NewDeploymentAllowlist(nil)
	if err != nil || closed.ValidateBinding(s) == nil {
		t.Fatal("empty deployment did not disable external MCP")
	}
	cfg := &config.Config{}
	target := config.MCPDeploymentTarget{TenantID: s.TenantID, Endpoint: s.Endpoint, EnvRef: s.EnvRef, Tools: map[string]config.MCPToolPolicy{"lookup": {SideEffect: "read_only", MaxConcurrent: 1, PerMinute: 5}}}
	cfg.MCPServer.AllowedTargets = []config.MCPDeploymentTarget{target}
	al, err := NewDeploymentAllowlist(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := al.ToolLimits(s, "lookup", "read_only"); err != nil {
		t.Fatal(err)
	}
	if _, err := al.ToolLimits(s, "lookup", "external"); err == nil {
		t.Fatal("tool policy mismatch was accepted")
	}
	if _, err := al.ToolLimits(s, "write", "read_only"); err == nil {
		t.Fatal("unknown tool was accepted")
	}
	t.Setenv(s.EnvRef, "")
	if _, err := resolveMCPServerAuthHeader(s, al); err == nil {
		t.Fatal("empty credential was accepted")
	}
	t.Setenv(s.EnvRef, "deployment-secret")
	if _, err := resolveMCPServerAuthHeader(s, al); err != nil {
		t.Fatal(err)
	}
	s.Endpoint += "/other"
	if _, err := resolveMCPServerAuthHeader(s, al); err == nil {
		t.Fatal("audience mismatch was accepted")
	}
	target.Endpoint = s.Endpoint
	cfg.MCPServer.AllowedTargets = append(cfg.MCPServer.AllowedTargets, target)
	if _, err := NewDeploymentAllowlist(cfg); err == nil {
		t.Fatal("duplicate deployment credential was accepted")
	}
}

func TestToolExecutor_RemoteMCPDispatchAndStatus(t *testing.T) {
	t.Setenv("INKLORE_MCP_SECRET_PEPPER", "0123456789abcdef0123456789abcdef")

	tenantID := "11111111-1111-4111-8111-111111111111"
	srvID := "22222222-2222-4222-8222-222222222222"
	toolID := "33333333-3333-4333-8333-333333333333"
	verID := "44444444-4444-4444-8444-444444444444"
	remoteName := "lookup_chapter_fact"

	cipherText, fp, err := (MCPSecretSealer{}).SealSecret(tenantID, srvID, "https://mcp.lore.example/mcp", "tok-12345")
	if err != nil {
		t.Fatal(err)
	}

	repo := &stubGovernanceRepo{
		ver: &d.ToolVersion{
			ID:                verID,
			TenantID:          tenantID,
			ToolID:            toolID,
			Version:           1,
			InputSchema:       json.RawMessage(`{"type":"object","properties":{"q":{"type":"string"}},"required":["q"],"additionalProperties":false}`),
			OutputSchema:      json.RawMessage(`{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"]}`),
			SideEffect:        string(d.SideEffectExternal),
			ApprovalRequired:  true,
			TimeoutSeconds:    15,
			MCPServerID:       &srvID,
			MCPServerRevision: 2,
			RemoteToolName:    &remoteName,
		},
		srv: &d.MCPServer{
			ID:                srvID,
			TenantID:          tenantID,
			Title:             "Lore MCP",
			Revision:          2,
			CredentialBound:   true,
			Endpoint:          "https://mcp.lore.example/mcp",
			EnvRef:            "MCP_SECRET_STORE",
			SecretKind:        d.MCPSecretKindSecretStore,
			EncryptedSecret:   cipherText,
			SecretFingerprint: fp,
			AllowedMethods:    []string{"tools/list", "tools/call"},
			Enabled:           true,
		},
	}

	var gotAuth string
	var calledRemoteName string
	rt := roundTripFuncMCP(func(r *http.Request) (*http.Response, error) {
		gotAuth = r.Header.Get("Authorization")
		rec := httptest.NewRecorder()
		var req struct {
			ID     any            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		rec.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "server/discover":
			_ = json.NewEncoder(rec).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  map[string]any{"supportedVersions": []string{mcpclient.ModernProtocolVersion}},
			})
		case "tools/call":
			calledRemoteName, _ = req.Params["name"].(string)
			_ = json.NewEncoder(rec).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"content":           []map[string]any{{"type": "text", "text": "fact found"}},
					"structuredContent": map[string]any{"summary": "Chapter 3 sword is obsidian"},
					"isError":           false,
				},
			})
		}
		return rec.Result(), nil
	})

	exec := NewToolExecutor(repo)
	cfg := &config.Config{}
	cfg.MCPServer.AllowedTargets = []config.MCPDeploymentTarget{{TenantID: tenantID, Endpoint: repo.srv.Endpoint, Tools: map[string]config.MCPToolPolicy{remoteName: {SideEffect: "external", MaxConcurrent: 2, PerMinute: 10}}}}
	al, err := NewDeploymentAllowlist(cfg)
	if err != nil {
		t.Fatal(err)
	}
	exec.SetMCPAllowlist(al)
	exec.SetMCPHTTPPolicy(httpguard.Policy{Timeout: 10 * time.Second, Resolver: stubMCPResolver{}})
	exec.SetMCPTransport(rt)

	// External side effect without approval_required must not be reported runnable.
	invalidView := d.ToolView{
		ID:               toolID,
		ToolKey:          "lore_fact",
		Enabled:          true,
		CurrentVersionID: verID,
		SideEffect:       string(d.SideEffectExternal),
		ApprovalRequired: false,
		TimeoutSeconds:   15,
		MCPServerID:      &srvID,
		RemoteToolName:   &remoteName,
	}
	if status := exec.ToolExecutionStatus(context.Background(), tenantID, invalidView); status != d.ToolExecutionNotBound {
		t.Fatalf("expected %q for unapproved external MCP tool, got %q", d.ToolExecutionNotBound, status)
	}

	validView := invalidView
	validView.ApprovalRequired = true
	if status := exec.ToolExecutionStatus(context.Background(), tenantID, validView); status != d.ToolExecutionAvailable {
		t.Fatalf("expected %q for valid MCP tool, got %q", d.ToolExecutionAvailable, status)
	}

	input := d.ToolCallInput{
		TenantID:      tenantID,
		RunID:         "55555555-5555-4555-8555-555555555555",
		NodeID:        "66666666-6666-4666-8666-666666666666",
		ExecutionKey:  "77777777-7777-4777-8777-777777777777",
		ToolKey:       "lore_fact",
		ToolVersionID: verID,
		SideEffect:    string(d.SideEffectExternal),
		Arguments:     json.RawMessage(`{"q":"obsidian sword"}`),
	}
	repo.srv.Revision++
	if _, err := exec.ExecuteTool(context.Background(), input); err == nil || gotAuth != "" {
		t.Fatal("stale tool dispatched")
	}
	repo.srv.Revision--
	repo.blocked = true
	if _, err := exec.ExecuteTool(context.Background(), input); err == nil || gotAuth != "" {
		t.Fatal("denied quota reached transport")
	}
	repo.blocked = false
	out, err := exec.ExecuteTool(context.Background(), input)
	if !repo.released {
		t.Fatal("tool did not release concurrency lease")
	}
	if err != nil {
		t.Fatalf("ExecuteTool failed: %v", err)
	}
	if !out.Success || gotAuth != "Bearer tok-12345" || calledRemoteName != remoteName || !strings.Contains(out.ResultText, "obsidian") {
		t.Fatal("unexpected MCP dispatch or result")
	}

	// Verify 32KiB output truncation guard.
	oversized := strings.Repeat("x", maxToolPayload+100)
	truncOut, err := normalizeRemoteToolOutput(map[string]any{"summary": oversized}, json.RawMessage(`{"type":"object","additionalProperties":true}`))
	if err != nil {
		t.Fatalf("normalizeRemoteToolOutput oversized error: %v", err)
	}
	if len(truncOut) > maxToolPayload || !strings.Contains(string(truncOut), `"truncated":true`) {
		t.Fatalf("expected truncated payload <= %d bytes, got %d (%s)", maxToolPayload, len(truncOut), string(truncOut))
	}
}
