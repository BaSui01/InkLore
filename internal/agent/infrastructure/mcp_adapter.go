package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/agent/infrastructure/mcpclient"
	"InkLore/internal/platform/httpguard"
)

// MCPSecretSealer implements d.MCPSecretSealerPort using AES-256-GCM.
type MCPSecretSealer struct{}

func (MCPSecretSealer) SealSecret(tenantID, plaintext string) (string, string, error) {
	return EncryptMCPServerSecret(tenantID, plaintext)
}

// MCPServerInspector implements d.MCPServerInspectorPort via dual-era mcpclient.
type MCPServerInspector struct {
	allowlist d.MCPDeploymentAllowlistPort
	policy    httpguard.Policy
	transport http.RoundTripper
}

func NewMCPServerInspector(allowlist d.MCPDeploymentAllowlistPort) *MCPServerInspector {
	return &MCPServerInspector{
		allowlist: allowlist,
		policy: httpguard.Policy{
			Timeout:      20 * time.Second,
			DisableProxy: true,
			AllowFakeIP:  isDevFakeIPAllowed(),
			RequireHTTPS: true,
		},
	}
}

func NewMCPServerInspectorWithPolicy(allowlist d.MCPDeploymentAllowlistPort, policy httpguard.Policy) *MCPServerInspector {
	return &MCPServerInspector{
		allowlist: allowlist,
		policy:    policy,
	}
}

// SetTransport injects an optional HTTP RoundTripper for discovery tests.
func (i *MCPServerInspector) SetTransport(rt http.RoundTripper) {
	if i != nil {
		i.transport = rt
	}
}

func (i *MCPServerInspector) DiscoverServer(ctx context.Context, srv *d.MCPServer) (*d.MCPDiscoveryResult, error) {
	if srv == nil {
		return nil, errors.New("mcp inspector: server required")
	}
	if i.allowlist != nil {
		if err := i.allowlist.ValidateEndpoint(srv.Endpoint); err != nil {
			return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "endpoint not in allowlist", "error": err.Error()})
		}
	}
	authHeader, err := resolveMCPServerAuthHeader(srv, i.allowlist)
	if err != nil {
		return nil, d.ErrInvalidConfiguration(map[string]any{"reason": "mcp credential resolution failed", "error": err.Error()})
	}

	client := mcpclient.NewStreamableHTTPClientWithPolicy(srv.Endpoint, authHeader, i.policy)
	if i.transport != nil {
		client.SetTransport(i.transport)
	}
	info, err := client.Discover(ctx)
	if err != nil {
		return nil, err
	}

	out := &d.MCPDiscoveryResult{
		ProtocolVersion: info.ProtocolVersion,
		Era:             info.Era,
		Capabilities:    info.Capabilities,
		ServerInfo:      info.ServerInfo,
		Tools:           []d.RemoteMCPToolSpec{},
	}

	if slices.Contains(srv.AllowedMethods, "tools/list") {
		rawTools, err := client.ListTools(ctx)
		if err != nil {
			return nil, err
		}
		out.Tools = parseRemoteTools(rawTools)
	}
	if slices.Contains(srv.AllowedMethods, "resources/list") {
		if rawRes, err := client.ListResources(ctx); err == nil {
			out.Resources = parseRemoteResources(rawRes)
		}
	}
	return out, nil
}

func parseRemoteTools(raw any) []d.RemoteMCPToolSpec {
	m, ok := raw.(map[string]any)
	if !ok {
		return []d.RemoteMCPToolSpec{}
	}
	items, _ := m["tools"].([]any)
	out := make([]d.RemoteMCPToolSpec, 0, len(items))
	for _, it := range items {
		tm, ok := it.(map[string]any)
		if !ok {
			continue
		}
		name, _ := tm["name"].(string)
		if strings.TrimSpace(name) == "" {
			continue
		}
		title, _ := tm["title"].(string)
		desc, _ := tm["description"].(string)
		inSchema := json.RawMessage(`{"type":"object","properties":{}}`)
		if rawIn, ok := tm["inputSchema"]; ok && rawIn != nil {
			if b, err := json.Marshal(rawIn); err == nil && len(b) > 0 {
				inSchema = b
			}
		}
		var outSchema json.RawMessage
		if rawOut, ok := tm["outputSchema"]; ok && rawOut != nil {
			if b, err := json.Marshal(rawOut); err == nil && len(b) > 0 {
				outSchema = b
			}
		}
		ann, _ := tm["annotations"].(map[string]any)
		out = append(out, d.RemoteMCPToolSpec{
			Name:         name,
			Title:        title,
			Description:  desc,
			InputSchema:  inSchema,
			OutputSchema: outSchema,
			Annotations:  ann,
		})
	}
	return out
}

func parseRemoteResources(raw any) []d.RemoteMCPResourceSpec {
	m, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	items, _ := m["resources"].([]any)
	out := make([]d.RemoteMCPResourceSpec, 0, len(items))
	for _, it := range items {
		rm, ok := it.(map[string]any)
		if !ok {
			continue
		}
		uri, _ := rm["uri"].(string)
		if strings.TrimSpace(uri) == "" {
			continue
		}
		name, _ := rm["name"].(string)
		title, _ := rm["title"].(string)
		desc, _ := rm["description"].(string)
		mime, _ := rm["mimeType"].(string)
		out = append(out, d.RemoteMCPResourceSpec{
			URI:         uri,
			Name:        name,
			Title:       title,
			Description: desc,
			MimeType:    mime,
		})
	}
	return out
}

func mcpHTTPPolicyForTimeout(timeoutSeconds int, allowFakeIP bool, rt http.RoundTripper) httpguard.Policy {
	if timeoutSeconds <= 0 {
		timeoutSeconds = 30
	}
	_ = rt
	return httpguard.Policy{
		Timeout:      time.Duration(timeoutSeconds) * time.Second,
		DisableProxy: true,
		AllowFakeIP:  allowFakeIP,
		RequireHTTPS: true,
	}
}
