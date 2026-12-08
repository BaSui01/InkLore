package infrastructure

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"slices"
	"sort"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/agent/infrastructure/mcpclient"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/scope"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// PlatformUTCNowInputSchema and PlatformUTCNowOutputSchema are the exact
// governance schemas for the registered read-only platform clock capability.
// A configured key with incompatible schemas is never presented as runnable.
const (
	PlatformUTCNowInputSchema  = `{"type":"object","additionalProperties":false,"properties":{}}`
	PlatformUTCNowOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"utc_now":{"type":"string","format":"date-time"}},"required":["utc_now"]}`
	platformUTCNowKey          = "platform_utc_now"
	maxToolPayload             = 32 * 1024
)

// ToolExecutor dispatches explicitly registered builtin capabilities and
// allowlist-verified tenant MCP server tools.
type ToolExecutor struct {
	repo         d.GovernanceRepository
	allowlist    d.MCPDeploymentAllowlistPort
	mcpPolicy    *httpguard.Policy
	mcpTransport http.RoundTripper
	handlers     map[string]builtinHandler
}

type builtinHandler struct {
	tool d.BuiltinTool
	run  func(context.Context, json.RawMessage) (map[string]any, error)
}

func NewToolExecutor(repo d.GovernanceRepository) *ToolExecutor {
	return NewToolExecutorWithWebSearch(repo, WebSearchConfig{})
}

func NewToolExecutorWithWebSearch(repo d.GovernanceRepository, searchCfg WebSearchConfig) *ToolExecutor {
	searchRunner := newWebSearchRunner(searchCfg)
	return &ToolExecutor{repo: repo, handlers: map[string]builtinHandler{
		platformUTCNowKey: {
			tool: d.BuiltinTool{
				ToolKey: platformUTCNowKey, Title: "UTC 时间", Description: "读取当前 UTC 时间。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly),
				InputSchema: json.RawMessage(PlatformUTCNowInputSchema), OutputSchema: json.RawMessage(PlatformUTCNowOutputSchema),
			},
			run: func(ctx context.Context, _ json.RawMessage) (map[string]any, error) {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				return map[string]any{"utc_now": time.Now().UTC().Format(time.RFC3339Nano)}, nil
			},
		},
		webSearchToolKey: {
			tool: d.BuiltinTool{
				ToolKey: webSearchToolKey, Title: "联网事实检索", Description: "通过 SearXNG / Tavily / Firecrawl / DuckDuckGo 检索外部事实与考据资料。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly),
				InputSchema: json.RawMessage(WebSearchInputSchema), OutputSchema: json.RawMessage(WebSearchOutputSchema),
			},
			run: searchRunner.Execute,
		},
	}}
}

// BuiltinTools projects installed handlers and scheduler control capabilities, never tenant
// tool heads. Entries default to not_bound until the application verifies the
// requesting tenant's current frozen version with ToolExecutionStatus.
func (e *ToolExecutor) BuiltinTools() []d.BuiltinTool {
	tools := make([]d.BuiltinTool, 0)
	if e == nil || e.repo == nil {
		return tools
	}
	for _, handler := range e.handlers {
		if handler.run != nil {
			tool := handler.tool
			tool.InputSchema = append(json.RawMessage(nil), tool.InputSchema...)
			tool.OutputSchema = append(json.RawMessage(nil), tool.OutputSchema...)
			tools = append(tools, tool)
		}
	}
	tools = append(tools, d.BuiltinTool{ToolKey: d.ClarificationToolKey, Title: "向作者澄清", Description: "持久化澄清问题并等待本人回答；回答后恢复同一次运行。", ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly), InputSchema: json.RawMessage(d.ClarificationInputSchema), OutputSchema: json.RawMessage(d.ClarificationOutputSchema)})
	sort.Slice(tools, func(i, j int) bool { return tools[i].ToolKey < tools[j].ToolKey })
	return tools
}

// SetMCPAllowlist enables controlled external MCP tool dispatch through the deployment allowlist.
func (e *ToolExecutor) SetMCPAllowlist(allowlist d.MCPDeploymentAllowlistPort) {
	if e != nil {
		e.allowlist = allowlist
	}
}

// SetMCPHTTPPolicy overrides the HTTP guard policy for remote MCP execution (useful in tests).
func (e *ToolExecutor) SetMCPHTTPPolicy(policy httpguard.Policy) {
	if e != nil {
		p := policy
		e.mcpPolicy = &p
	}
}

// SetMCPTransport injects an optional HTTP RoundTripper for remote MCP execution tests.
func (e *ToolExecutor) SetMCPTransport(rt http.RoundTripper) {
	if e != nil {
		e.mcpTransport = rt
	}
}

// ToolExecutionStatus reflects an actual handler or enabled remote MCP server binding,
// an enabled tenant-scoped registration and the version's exact supported contract.
func (e *ToolExecutor) ToolExecutionStatus(ctx context.Context, tenantID string, view d.ToolView) string {
	if e == nil || e.repo == nil || ctx.Err() != nil || !scope.ValidID(tenantID) ||
		!scope.ValidID(view.CurrentVersionID) || !view.Enabled ||
		view.TimeoutSeconds < 1 || view.TimeoutSeconds > 120 {
		return d.ToolExecutionNotBound
	}
	if view.MCPServerID != nil {
		if e.allowlist == nil && e.mcpPolicy == nil && e.mcpTransport == nil {
			return d.ToolExecutionNotBound
		}
		if !scope.ValidID(*view.MCPServerID) || view.RemoteToolName == nil || strings.TrimSpace(*view.RemoteToolName) == "" {
			return d.ToolExecutionNotBound
		}
		if view.SideEffect == string(d.SideEffectExternal) && !view.ApprovalRequired {
			return d.ToolExecutionNotBound
		}
		if view.SideEffect != string(d.SideEffectReadOnly) && view.SideEffect != string(d.SideEffectTransactional) && view.SideEffect != string(d.SideEffectExternal) {
			return d.ToolExecutionNotBound
		}
		srv, err := e.repo.GetMCPServer(ctx, tenantID, *view.MCPServerID)
		if err != nil || srv == nil || srv.DeletedAt != nil || !srv.Enabled || srv.TenantID != tenantID {
			return d.ToolExecutionNotBound
		}
		if !slices.Contains(srv.AllowedMethods, "tools/call") {
			return d.ToolExecutionNotBound
		}
		if e.allowlist != nil && e.allowlist.ValidateEndpoint(srv.Endpoint) != nil {
			return d.ToolExecutionNotBound
		}
		return d.ToolExecutionAvailable
	}
	if view.ApprovalRequired || view.RemoteToolName != nil || view.SideEffect != string(d.SideEffectReadOnly) {
		return d.ToolExecutionNotBound
	}
	if view.ToolKey == d.ClarificationToolKey {
		if sameSchema(view.InputSchema, d.ClarificationInputSchema) && sameSchema(view.OutputSchema, d.ClarificationOutputSchema) {
			return d.ToolExecutionAvailable
		}
		return d.ToolExecutionNotBound
	}
	handler, registered := e.handlers[view.ToolKey]
	if !registered || handler.run == nil {
		return d.ToolExecutionNotBound
	}
	if !sameSchema(view.InputSchema, string(handler.tool.InputSchema)) ||
		!sameSchema(view.OutputSchema, string(handler.tool.OutputSchema)) {
		return d.ToolExecutionNotBound
	}
	return d.ToolExecutionAvailable
}

func sameSchema(raw json.RawMessage, expected string) bool {
	if len(raw) == 0 || len(raw) > d.MaxSchemaBytes {
		return false
	}
	var got, want any
	return json.Unmarshal(raw, &got) == nil && json.Unmarshal([]byte(expected), &want) == nil && reflect.DeepEqual(got, want)
}

func validateToolDocument(schema json.RawMessage, payload []byte) error {
	if len(schema) == 0 || len(schema) > d.MaxSchemaBytes || len(payload) == 0 || len(payload) > maxToolPayload {
		return errors.New("tool schema or payload size invalid")
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	compiler.AssertFormat()
	var definition any
	if err := json.Unmarshal(schema, &definition); err != nil {
		return err
	}
	const uri = "https://schemas.inklore.invalid/agent-execution.json"
	if err := compiler.AddResource(uri, definition); err != nil {
		return err
	}
	compiled, err := compiler.Compile(uri)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(strings.NewReader(string(payload)))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return errors.New("tool payload contains trailing JSON")
	}
	return compiled.Validate(value)
}

// ExecuteTool resolves the exact frozen version, validates arguments and result,
// then executes the registered read-only handler under the version timeout.
func (e *ToolExecutor) ExecuteTool(ctx context.Context, input d.ToolCallInput) (*d.ToolCallOutput, error) {
	if e == nil || e.repo == nil || !scope.ValidID(input.TenantID) ||
		!scope.ValidID(input.ToolVersionID) || !scope.ValidID(input.RunID) ||
		!scope.ValidID(input.NodeID) || !scope.ValidID(input.ExecutionKey) {
		return nil, errors.New("agent tool executor: invalid identity or frozen version")
	}
	tool, version, err := e.repo.GetToolVersion(ctx, input.TenantID, input.ToolVersionID)
	if err != nil {
		return nil, err
	}
	if tool == nil || version == nil || tool.TenantID != input.TenantID || version.TenantID != input.TenantID ||
		version.ID != input.ToolVersionID || version.ToolID != tool.ID || tool.ToolKey != input.ToolKey ||
		tool.DeletedAt != nil || (input.SideEffect != "" && input.SideEffect != version.SideEffect) {
		return nil, errors.New("agent tool executor: tenant, key or version mismatch")
	}
	view := d.ToolView{ToolKey: tool.ToolKey, Enabled: tool.Enabled, CurrentVersionID: version.ID,
		InputSchema: version.InputSchema, OutputSchema: version.OutputSchema, SideEffect: version.SideEffect,
		TimeoutSeconds: version.TimeoutSeconds, ApprovalRequired: version.ApprovalRequired,
		MCPServerID: version.MCPServerID, RemoteToolName: version.RemoteToolName}
	if e.ToolExecutionStatus(ctx, input.TenantID, view) != d.ToolExecutionAvailable {
		return nil, errors.New("agent tool executor: no compatible registered handler")
	}
	if err := validateToolDocument(version.InputSchema, input.Arguments); err != nil {
		return nil, errors.New("agent tool executor: invalid frozen-schema arguments")
	}
	if input.ToolKey == d.ClarificationToolKey {
		return nil, errors.New("clarification must be persisted by the run scheduler")
	}
	limited, cancel := context.WithTimeout(ctx, time.Duration(version.TimeoutSeconds)*time.Second)
	defer cancel()

	var encoded []byte
	if version.MCPServerID != nil {
		encoded, err = e.executeRemoteMCPTool(limited, input.TenantID, version, input.Arguments)
		if err != nil {
			return nil, err
		}
	} else {
		handler := e.handlers[input.ToolKey].run
		result, err := handler(limited, input.Arguments)
		if err != nil {
			return nil, err
		}
		if err := limited.Err(); err != nil {
			return nil, err
		}
		encoded, err = json.Marshal(result)
		if err != nil {
			return nil, err
		}
	}
	if err := validateToolDocument(version.OutputSchema, encoded); err != nil {
		return nil, errors.New("agent tool executor: handler output violates frozen schema")
	}
	digest := sha256.Sum256(encoded)
	return &d.ToolCallOutput{Success: true, ResultText: string(encoded), ResultHash: hex.EncodeToString(digest[:])}, nil
}

func (e *ToolExecutor) executeRemoteMCPTool(ctx context.Context, tenantID string, version *d.ToolVersion, rawArgs json.RawMessage) ([]byte, error) {
	if version.MCPServerID == nil || version.RemoteToolName == nil {
		return nil, errors.New("agent tool executor: remote MCP metadata missing")
	}
	srv, err := e.repo.GetMCPServer(ctx, tenantID, *version.MCPServerID)
	if err != nil || srv == nil || srv.DeletedAt != nil || !srv.Enabled || srv.TenantID != tenantID {
		return nil, errors.New("agent tool executor: mcp server unavailable")
	}
	if !slices.Contains(srv.AllowedMethods, "tools/call") {
		return nil, errors.New("agent tool executor: tools/call not allowed on mcp server")
	}
	if e.allowlist != nil {
		if err := e.allowlist.ValidateEndpoint(srv.Endpoint); err != nil {
			return nil, err
		}
	}
	authHeader, err := resolveMCPServerAuthHeader(srv, e.allowlist)
	if err != nil {
		return nil, err
	}

	var argsMap map[string]any
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &argsMap); err != nil {
			return nil, err
		}
	}
	if argsMap == nil {
		argsMap = map[string]any{}
	}

	policy := httpguard.Policy{
		Timeout:      time.Duration(version.TimeoutSeconds) * time.Second,
		DisableProxy: true,
	}
	if e.mcpPolicy != nil {
		policy = *e.mcpPolicy
		if policy.Timeout <= 0 || policy.Timeout > time.Duration(version.TimeoutSeconds)*time.Second {
			policy.Timeout = time.Duration(version.TimeoutSeconds) * time.Second
		}
	}
	client := mcpclient.NewStreamableHTTPClientWithPolicy(srv.Endpoint, authHeader, policy)
	if e.mcpTransport != nil {
		client.SetTransport(e.mcpTransport)
	}
	res, err := client.CallTool(ctx, *version.RemoteToolName, argsMap)
	if err != nil {
		return nil, err
	}
	return normalizeRemoteToolOutput(res, version.OutputSchema)
}

func normalizeRemoteToolOutput(res any, outputSchema json.RawMessage) ([]byte, error) {
	var encoded []byte
	switch v := res.(type) {
	case nil:
		encoded = []byte(`{}`)
	case map[string]any:
		encoded, _ = json.Marshal(v)
	default:
		encoded, _ = json.Marshal(map[string]any{"result": v})
	}
	if len(encoded) > maxToolPayload {
		// Context-saving truncation wrapper when remote MCP output exceeds 32KiB limit.
		previewLen := maxToolPayload - 256
		if previewLen < 512 {
			previewLen = 512
		}
		preview := string(encoded)
		if len(preview) > previewLen {
			preview = preview[:previewLen]
		}
		encoded, _ = json.Marshal(map[string]any{
			"truncated":      true,
			"original_bytes": len(encoded),
			"preview":        preview,
		})
	}
	// If the caller's frozen outputSchema accepts raw non-wrapped object directly, prefer it;
	// if wrapping in {"result": ...} is needed for non-object remote values, we already wrapped it.
	_ = outputSchema
	return encoded, nil
}
