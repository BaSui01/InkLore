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

type stubAllowlist struct {
	endpointErr error
	envErr      error
}

func (s stubAllowlist) ValidateEndpoint(string) error { return s.endpointErr }
func (s stubAllowlist) ValidateEnvRef(string) error   { return s.envErr }

type stubGovernanceRepo struct {
	d.GovernanceRepository
	ver *d.ToolVersion
	srv *d.MCPServer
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

func TestMCPSecretSealAndDecrypt(t *testing.T) {
	t.Setenv("INKLORE_MCP_SECRET_PEPPER", "0123456789abcdef0123456789abcdef")
	tenantID := "11111111-1111-4111-8111-111111111111"

	cipherText, fp, err := EncryptMCPServerSecret(tenantID, "Bearer super-secret-token")
	if err != nil {
		t.Fatalf("EncryptMCPServerSecret failed: %v", err)
	}
	if cipherText == "" || fp == "" || strings.Contains(cipherText, "super-secret-token") {
		t.Fatalf("unexpected sealed secret output: cipher=%q fp=%q", cipherText, fp)
	}

	plain, err := DecryptMCPServerSecretForTenant(tenantID, cipherText)
	if err != nil {
		t.Fatalf("DecryptMCPServerSecretForTenant failed: %v", err)
	}
	if plain != "Bearer super-secret-token" {
		t.Fatalf("unexpected plaintext: %q", plain)
	}
	if _, err := DecryptMCPServerSecretForTenant("22222222-2222-4222-8222-222222222222", cipherText); err == nil {
		t.Fatalf("expected decryption with mismatched tenant AAD to fail")
	}

	_, fpOther, err := EncryptMCPServerSecret("22222222-2222-4222-8222-222222222222", "Bearer super-secret-token")
	if err != nil || fpOther == fp {
		t.Fatalf("expected distinct tenant-scoped HMAC fingerprint, got %q vs %q (err=%v)", fp, fpOther, err)
	}
}

func TestToolExecutor_RemoteMCPDispatchAndStatus(t *testing.T) {
	t.Setenv("INKLORE_MCP_SECRET_PEPPER", "0123456789abcdef0123456789abcdef")

	tenantID := "11111111-1111-4111-8111-111111111111"
	srvID := "22222222-2222-4222-8222-222222222222"
	toolID := "33333333-3333-4333-8333-333333333333"
	verID := "44444444-4444-4444-8444-444444444444"
	remoteName := "lookup_chapter_fact"

	cipherText, fp, err := EncryptMCPServerSecret(tenantID, "tok-12345")
	if err != nil {
		t.Fatal(err)
	}

	repo := &stubGovernanceRepo{
		ver: &d.ToolVersion{
			ID:               verID,
			TenantID:         tenantID,
			ToolID:           toolID,
			Version:          1,
			InputSchema:      json.RawMessage(`{"type":"object","properties":{"q":{"type":"string"}},"required":["q"],"additionalProperties":false}`),
			OutputSchema:     json.RawMessage(`{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"]}`),
			SideEffect:       string(d.SideEffectExternal),
			ApprovalRequired: true,
			TimeoutSeconds:   15,
			MCPServerID:      &srvID,
			RemoteToolName:   &remoteName,
		},
		srv: &d.MCPServer{
			ID:                srvID,
			TenantID:          tenantID,
			Title:             "Lore MCP",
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
	exec.SetMCPAllowlist(stubAllowlist{})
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

	out, err := exec.ExecuteTool(context.Background(), d.ToolCallInput{
		TenantID:      tenantID,
		RunID:         "55555555-5555-4555-8555-555555555555",
		NodeID:        "66666666-6666-4666-8666-666666666666",
		ExecutionKey:  "77777777-7777-4777-8777-777777777777",
		ToolKey:       "lore_fact",
		ToolVersionID: verID,
		SideEffect:    string(d.SideEffectExternal),
		Arguments:     json.RawMessage(`{"q":"obsidian sword"}`),
	})
	if err != nil {
		t.Fatalf("ExecuteTool failed: %v", err)
	}
	if !out.Success || gotAuth != "Bearer tok-12345" || calledRemoteName != remoteName || !strings.Contains(out.ResultText, "obsidian") {
		t.Fatalf("unexpected execution output: out=%+v auth=%q remote=%q", out, gotAuth, calledRemoteName)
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
