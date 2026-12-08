package opsmcp

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

type Server struct {
	baseURL     string
	repoRoot    string
	client      *http.Client
	mu          sync.Mutex
	outMu       sync.Mutex
	bearerToken string
	rawCookie   string
	csrfToken   string
}

// AuthOverride injects per-request HTTP credentials (used by embedded Gin MCP transport).
type AuthOverride struct {
	Authorization string
	Cookie        string
	CSRFToken     string
}

type authCtxKey struct{}

func WithAuthOverride(ctx context.Context, auth AuthOverride) context.Context {
	return context.WithValue(ctx, authCtxKey{}, auth)
}

// SetTransport overrides the underlying HTTP RoundTripper (e.g. for in-process Gin dispatch).
func (s *Server) SetTransport(rt http.RoundTripper) {
	if s != nil && rt != nil {
		s.client.Transport = rt
	}
}

func NewServer(baseURL, repoRoot string) (*Server, error) {
	jar, err := cookiejar.New(nil)
	if err != nil {
		return nil, err
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:29080"
	}
	client := &http.Client{Timeout: 30 * time.Second, Jar: jar}
	if tr := buildHTTPTransport(); tr != nil {
		client.Transport = tr
	}
	return &Server{
		baseURL:     baseURL,
		repoRoot:    repoRoot,
		client:      client,
		bearerToken: strings.TrimSpace(os.Getenv("INKLORE_ADMIN_TOKEN")),
		rawCookie:   strings.TrimSpace(os.Getenv("INKLORE_ADMIN_COOKIE")),
	}, nil
}

func buildHTTPTransport() *http.Transport {
	caFile := strings.TrimSpace(os.Getenv("INKLORE_CA_CERT"))
	insecure := strings.EqualFold(strings.TrimSpace(os.Getenv("INKLORE_TLS_INSECURE")), "true")
	if caFile == "" && !insecure {
		return nil
	}
	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: insecure, //nolint:gosec // explicit dev opt-in via INKLORE_TLS_INSECURE
	}
	if caFile != "" {
		if pem, err := os.ReadFile(caFile); err == nil {
			pool := x509.NewCertPool()
			if pool.AppendCertsFromPEM(pem) {
				tlsCfg.RootCAs = pool
			}
		}
	}
	return &http.Transport{TLSClientConfig: tlsCfg}
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string    `json:"jsonrpc"`
	ID      any       `json:"id,omitempty"`
	Result  any       `json:"result,omitempty"`
	Error   *rpcError `json:"error,omitempty"`
}

func (s *Server) ServeStdio(ctx context.Context, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			s.writeResp(out, rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: -32700, Message: "parse error"}})
			continue
		}
		if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
			continue
		}
		s.writeResp(out, s.handle(ctx, req))
	}
	return scanner.Err()
}

// HandleJSON processes a single JSON-RPC 2.0 request or batch and returns the serialized response.
// Returns (nil, false) for notification-only payloads.
func (s *Server) HandleJSON(ctx context.Context, raw []byte) ([]byte, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: -32700, Message: "parse error"}})
		return b, true
	}
	if trimmed[0] == '[' {
		var reqs []rpcRequest
		if err := json.Unmarshal(trimmed, &reqs); err != nil || len(reqs) == 0 {
			b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: -32600, Message: "invalid request"}})
			return b, true
		}
		resps := make([]rpcResponse, 0, len(reqs))
		for _, req := range reqs {
			if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
				continue
			}
			resps = append(resps, s.handle(ctx, req))
		}
		if len(resps) == 0 {
			return nil, false
		}
		b, _ := json.Marshal(resps)
		return b, true
	}
	var req rpcRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: -32700, Message: "parse error"}})
		return b, true
	}
	if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
		return nil, false
	}
	b, _ := json.Marshal(s.handle(ctx, req))
	return b, true
}

func (s *Server) writeResp(out io.Writer, resp rpcResponse) {
	b, err := json.Marshal(resp)
	if err != nil {
		return
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	_, _ = out.Write(append(b, '\n'))
}

var supportedProtocolVersions = []string{
	"2026-07-28",
	"2025-11-25",
	"2025-06-18",
	"2025-03-26",
	"2024-11-05",
}

func isSupportedProtocolVersion(v string) bool {
	for _, s := range supportedProtocolVersions {
		if s == v {
			return true
		}
	}
	return false
}

func extractMetaProtocolVersion(params json.RawMessage) string {
	if len(params) == 0 {
		return ""
	}
	var envelope struct {
		Meta map[string]any `json:"_meta"`
	}
	if json.Unmarshal(params, &envelope) != nil || envelope.Meta == nil {
		return ""
	}
	if v, ok := envelope.Meta["io.modelcontextprotocol/protocolVersion"].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func (s *Server) handle(ctx context.Context, req rpcRequest) rpcResponse {
	switch req.Method {
	case "server/discover":
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"resultType":        "complete",
				"supportedVersions": supportedProtocolVersions,
				"capabilities":      map[string]any{"tools": map[string]any{}},
				"_meta": map[string]any{
					"io.modelcontextprotocol/serverInfo": map[string]any{
						"name":    "inklore-ops-mcp",
						"version": "1.3.0",
					},
				},
				"instructions": "InkLore Ops & Admin MCP Server (health, logs, audit, batch CRUD for LLM/platform/agents).",
				"ttlMs":        3600000,
				"cacheScope":   "private",
			},
		}
	case "initialize":
		proto := "2026-07-28"
		var initParams struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if len(req.Params) > 0 && json.Unmarshal(req.Params, &initParams) == nil {
			if candidate := strings.TrimSpace(initParams.ProtocolVersion); isSupportedProtocolVersion(candidate) {
				proto = candidate
			}
		}
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": proto,
				"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
				"serverInfo":      map[string]any{"name": "inklore-ops-mcp", "version": "1.3.0"},
			},
		}
	case "ping":
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}
	case "tools/list":
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"tools": toolDefinitions()}}
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: -32602, Message: "invalid params"}}
		}
		text, isErr := s.callTool(ctx, params.Name, params.Arguments)
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]any{{"type": "text", "text": text}},
				"isError": isErr,
			},
		}
	default:
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: -32601, Message: "method not found"}}
	}
}

func (s *Server) callTool(ctx context.Context, name string, args map[string]any) (string, bool) {
	switch name {
	case "ops_health":
		return s.toolHealth(ctx)
	case "ops_logs":
		return s.toolLogs(ctx, args)
	case "ops_login":
		return s.toolLogin(ctx, args)
	case "admin_crud":
		return s.toolAdminCRUD(ctx, args)
	case "admin_action":
		return s.toolAdminAction(ctx, args)
	default:
		return "unknown tool: " + name, true
	}
}

func (s *Server) toolHealth(ctx context.Context) (string, bool) {
	out := map[string]any{"base_url": s.baseURL}
	for _, ep := range []string{"/healthz", "/readyz", "/v1/platform/status", "/v1/platform/secret-references"} {
		body, isErr := s.doAPI(ctx, http.MethodGet, ep, nil, nil, false)
		out[ep] = map[string]any{"error": isErr, "body": tryJSON(body)}
	}
	b, _ := json.MarshalIndent(out, "", "  ")
	return string(b), false
}

func (s *Server) toolLogs(ctx context.Context, args map[string]any) (string, bool) {
	kind := strArg(args, "kind", "all")
	lines := intArg(args, "lines", 100)
	if lines < 1 {
		lines = 100
	}
	if lines > 1000 {
		lines = 1000
	}
	grep := strings.ToLower(strings.TrimSpace(strArg(args, "grep", "")))
	result := map[string]any{}

	if kind == "local" || kind == "all" {
		localLogs := map[string]any{}
		for _, candidate := range s.discoverLogFiles(strArg(args, "file", "")) {
			tail, err := tailFile(candidate, lines, grep)
			if err != nil {
				localLogs[candidate] = err.Error()
			} else {
				localLogs[candidate] = tail
			}
		}
		result["local_files"] = localLogs
	}
	if kind == "project" || kind == "all" {
		q := url.Values{"limit": {fmt.Sprintf("%d", minInt(lines, 100))}}
		if lvl := strArg(args, "level", ""); lvl != "" {
			q.Set("level", lvl)
		}
		if p := strArg(args, "path", ""); p != "" {
			q.Set("path", p)
		}
		body, isErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/project-logs", q, nil, false)
		result["project_logs"] = map[string]any{"error": isErr, "body": tryJSON(body)}
	}
	if kind == "audit" || kind == "all" {
		q := url.Values{"limit": {fmt.Sprintf("%d", minInt(lines, 100))}}
		if act := strArg(args, "action", ""); act != "" {
			q.Set("action", act)
		}
		body, isErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/audit-events", q, nil, false)
		result["audit_events"] = map[string]any{"error": isErr, "body": tryJSON(body)}
	}
	b, _ := json.MarshalIndent(result, "", "  ")
	return string(b), false
}

func (s *Server) toolLogin(ctx context.Context, args map[string]any) (string, bool) {
	if tenantID := strArg(args, "switch_tenant_id", ""); tenantID != "" {
		return s.doAPI(ctx, http.MethodPost, "/v1/auth/switch-tenant", nil, map[string]any{"tenant_id": tenantID}, false)
	}
	s.mu.Lock()
	if tok := strArg(args, "bearer_token", ""); tok != "" {
		s.bearerToken = tok
		s.mu.Unlock()
		return `{"ok":true,"mode":"bearer_token"}`, false
	}
	if ck := strArg(args, "cookie", ""); ck != "" {
		s.rawCookie = ck
		s.mu.Unlock()
		return `{"ok":true,"mode":"cookie"}`, false
	}
	s.mu.Unlock()
	payload := map[string]any{
		"email":    strArg(args, "email", ""),
		"password": strArg(args, "password", ""),
		"audience": "admin",
	}
	if capID := strArg(args, "captcha_id", ""); capID != "" {
		payload["captcha_id"] = capID
		payload["captcha_answer"] = strArg(args, "captcha_answer", "")
	}
	return s.doAPI(ctx, http.MethodPost, "/v1/auth/login", nil, payload, false)
}

var resourcePaths = map[string]string{
	"llm_providers":      "/v1/llm/providers",
	"llm_models":         "/v1/llm/models",
	"llm_channels":       "/v1/llm/channels",
	"llm_keys":           "/v1/llm/keys",
	"llm_policies":       "/v1/llm/policies",
	"llm_pricing":        "/v1/llm/pricing",
	"llm_usage":          "/v1/llm/usage",
	"llm_budget":         "/v1/llm/budget",
	"llm_billing_groups": "/v1/llm/billing-groups",
	"llm_wallets":        "/v1/llm/wallets",
	"members":            "/v1/platform/members",
	"tenants":            "/v1/platform/tenants",
	"mail_settings":      "/v1/platform/mail-settings",
	"agents_definitions": "/v1/agents/definitions",
	"agents_workflows":   "/v1/agents/workflows",
	"agents_mcp_servers": "/v1/agents/mcp-servers",
	"agents_runs":        "/v1/agents/audit/runs",
}

func (s *Server) toolAdminCRUD(ctx context.Context, args map[string]any) (string, bool) {
	resource := strArg(args, "resource", "")
	base, ok := resourcePaths[resource]
	if !ok {
		return "unsupported resource: " + resource, true
	}
	action := strArg(args, "action", "list")
	id := strArg(args, "id", "")

	switch action {
	case "list":
		return s.doAPI(ctx, http.MethodGet, base, mapQuery(mapArg(args, "query")), nil, false)
	case "get":
		path := base
		if id != "" {
			path += "/" + id
		}
		return s.doAPI(ctx, http.MethodGet, path, mapQuery(mapArg(args, "query")), nil, false)
	case "create":
		return s.doAPI(ctx, http.MethodPost, base, nil, args["body"], true)
	case "update":
		path := base
		if id != "" {
			path += "/" + id
		}
		return s.doAPI(ctx, http.MethodPut, path, nil, args["body"], true)
	case "delete":
		q := mapQuery(mapArg(args, "query"))
		if rev := strArg(args, "expected_revision", ""); rev != "" {
			q.Set("expected_revision", rev)
		}
		return s.doAPI(ctx, http.MethodDelete, base+"/"+id, q, nil, true)
	case "batch_create", "batch_update", "batch_delete":
		items, ok := args["items"].([]any)
		if !ok || len(items) == 0 {
			return "items array required for batch operation", true
		}
		results := make([]map[string]any, 0, len(items))
		anyErr := false
		for i, rawItem := range items {
			item, _ := rawItem.(map[string]any)
			var resp string
			var isErr bool
			switch action {
			case "batch_create":
				resp, isErr = s.doAPI(ctx, http.MethodPost, base, nil, item, true)
			case "batch_update":
				itemID := strArg(item, "id", "")
				resp, isErr = s.doAPI(ctx, http.MethodPut, base+"/"+itemID, nil, item["body"], true)
			case "batch_delete":
				itemID := strArg(item, "id", "")
				q := url.Values{}
				if rev := strArg(item, "expected_revision", ""); rev != "" {
					q.Set("expected_revision", rev)
				}
				resp, isErr = s.doAPI(ctx, http.MethodDelete, base+"/"+itemID, q, nil, true)
			}
			if isErr {
				anyErr = true
			}
			results = append(results, map[string]any{"index": i, "error": isErr, "response": tryJSON(resp)})
		}
		b, _ := json.MarshalIndent(map[string]any{"count": len(results), "results": results}, "", "  ")
		return string(b), anyErr
	default:
		return "unsupported action: " + action, true
	}
}

func (s *Server) toolAdminAction(ctx context.Context, args map[string]any) (string, bool) {
	op := strArg(args, "operation", "")
	id := strArg(args, "id", "")
	switch op {
	case "upstream_models":
		return s.doAPI(ctx, http.MethodPost, "/v1/llm/upstream-models", nil, args["body"], false)
	case "channel_test":
		return s.doAPI(ctx, http.MethodPost, "/v1/llm/channels/test", nil, args["body"], false)
	case "pricing_preview":
		if args["body"] == nil {
			return "body required for pricing_preview", true
		}
		return s.doAPI(ctx, http.MethodPost, "/v1/llm/pricing/preview", nil, args["body"], false)
	case "wallet_adjust":
		if id == "" {
			return "id (user_id) required for wallet_adjust", true
		}
		if args["body"] == nil {
			return "body required for wallet_adjust", true
		}
		return s.doAPI(ctx, http.MethodPost, "/v1/llm/wallets/"+url.PathEscape(id)+"/adjust", nil, args["body"], true)
	case "models_batch":
		if args["body"] == nil {
			return "body required for models_batch", true
		}
		return s.doAPI(ctx, http.MethodPost, "/v1/llm/models/batch", nil, args["body"], true)
	case "member_reset_password":
		return s.doAPI(ctx, http.MethodPost, "/v1/platform/members/"+id+"/reset-password", nil, args["body"], true)
	case "member_revoke_sessions":
		return s.doAPI(ctx, http.MethodPost, "/v1/platform/members/"+id+"/revoke-sessions", nil, args["body"], true)
	case "mail_test":
		return s.doAPI(ctx, http.MethodPost, "/v1/platform/mail-settings/test", nil, args["body"], false)
	case "audit_export":
		return s.doAPI(ctx, http.MethodGet, "/v1/platform/audit-events/export", mapQuery(mapArg(args, "query")), nil, false)
	case "raw_request":
		method := strings.ToUpper(strArg(args, "method", http.MethodGet))
		path := strArg(args, "path", "")
		if !strings.HasPrefix(path, "/v1/") {
			return "path must start with /v1/", true
		}
		idemp := boolArg(args, "idempotent", method == http.MethodPost || method == http.MethodPut || method == http.MethodDelete)
		return s.doAPI(ctx, method, path, mapQuery(mapArg(args, "query")), args["body"], idemp)
	default:
		return "unsupported operation: " + op, true
	}
}

func (s *Server) discoverLogFiles(explicit string) []string {
	if explicit != "" {
		if filepath.IsAbs(explicit) {
			return []string{explicit}
		}
		return []string{filepath.Join(s.repoRoot, explicit)}
	}
	var found []string
	seen := map[string]bool{}
	add := func(p string) {
		if p == "" || seen[p] {
			return
		}
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			seen[p] = true
			found = append(found, p)
		}
	}
	if envLog := strings.TrimSpace(os.Getenv("LOG_FILE")); envLog != "" {
		add(envLog)
	}
	add(filepath.Join(s.repoRoot, "air.log"))
	for _, pat := range []string{filepath.Join(s.repoRoot, "logs", "*.log"), filepath.Join(s.repoRoot, "*.log")} {
		matches, _ := filepath.Glob(pat)
		for _, m := range matches {
			add(m)
		}
	}
	return found
}

func tailFile(path string, maxLines int, grep string) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	ring := make([]string, 0, maxLines)
	for scanner.Scan() {
		line := scanner.Text()
		if grep != "" && !strings.Contains(strings.ToLower(line), grep) {
			continue
		}
		if len(ring) >= maxLines {
			ring = append(ring[1:], line)
		} else {
			ring = append(ring, line)
		}
	}
	return ring, scanner.Err()
}

func (s *Server) doAPI(ctx context.Context, method, path string, query url.Values, body any, idempotent bool) (string, bool) {
	u := s.baseURL + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err.Error(), true
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, reader)
	if err != nil {
		return err.Error(), true
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if idempotent {
		req.Header.Set("Idempotency-Key", uuid.NewString())
	}
	if auth, ok := ctx.Value(authCtxKey{}).(AuthOverride); ok {
		if auth.Authorization != "" {
			req.Header.Set("Authorization", auth.Authorization)
		}
		if auth.Cookie != "" {
			req.Header.Set("Cookie", auth.Cookie)
		}
		if auth.CSRFToken != "" {
			req.Header.Set("X-CSRF-Token", auth.CSRFToken)
		}
	} else {
		s.mu.Lock()
		if s.bearerToken != "" {
			req.Header.Set("Authorization", "Bearer "+s.bearerToken)
		}
		if s.rawCookie != "" {
			req.Header.Set("Cookie", s.rawCookie)
		}
		if s.csrfToken != "" {
			req.Header.Set("X-CSRF-Token", s.csrfToken)
		}
		s.mu.Unlock()
	}

	resp, err := s.client.Do(req)
	if err != nil {
		return err.Error(), true
	}
	defer func() { _ = resp.Body.Close() }()
	for _, ck := range resp.Cookies() {
		if strings.Contains(strings.ToLower(ck.Name), "csrf") && ck.Value != "" {
			s.mu.Lock()
			s.csrfToken = ck.Value
			s.mu.Unlock()
		}
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return string(raw), resp.StatusCode >= 400
}

func toolDefinitions() []map[string]any {
	resources := make([]string, 0, len(resourcePaths))
	for k := range resourcePaths {
		resources = append(resources, k)
	}
	slices.Sort(resources)
	return []map[string]any{
		{"name": "ops_health", "description": "Check InkLore API /healthz, /readyz, /v1/platform/status, and /v1/platform/secret-references.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}}},
		{"name": "ops_logs", "description": "Read local InkLore log files (LOG_FILE, logs/*.log, air.log), /v1/platform/project-logs, and /v1/platform/audit-events.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"kind": map[string]any{"type": "string", "enum": []string{"local", "project", "audit", "all"}}, "file": map[string]any{"type": "string"}, "lines": map[string]any{"type": "integer"}, "grep": map[string]any{"type": "string"}, "level": map[string]any{"type": "string"}, "path": map[string]any{"type": "string"}, "action": map[string]any{"type": "string"}}}},
		{"name": "ops_login", "description": "Authenticate Admin Console session via bearer_token, cookie, /v1/auth/login, or switch tenant.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"bearer_token": map[string]any{"type": "string"}, "cookie": map[string]any{"type": "string"}, "email": map[string]any{"type": "string"}, "password": map[string]any{"type": "string"}, "captcha_id": map[string]any{"type": "string"}, "captcha_answer": map[string]any{"type": "string"}, "switch_tenant_id": map[string]any{"type": "string"}}}},
		{"name": "admin_crud", "description": "Unified single & batch CRUD for all InkLore Admin resources (LLM catalog, billing groups, wallets, members, tenants, mail settings, agent catalog).", "inputSchema": map[string]any{"type": "object", "required": []string{"resource", "action"}, "properties": map[string]any{"resource": map[string]any{"type": "string", "enum": resources}, "action": map[string]any{"type": "string", "enum": []string{"list", "get", "create", "update", "delete", "batch_create", "batch_update", "batch_delete"}}, "id": map[string]any{"type": "string"}, "expected_revision": map[string]any{"type": "string"}, "query": map[string]any{"type": "object"}, "body": map[string]any{"type": "object"}, "items": map[string]any{"type": "array", "items": map[string]any{"type": "object"}}}}},
		{"name": "admin_action", "description": "Execute Admin operational actions (upstream_models, channel_test, pricing_preview, wallet_adjust, models_batch, member_reset_password, member_revoke_sessions, mail_test, audit_export, raw_request).", "inputSchema": map[string]any{"type": "object", "required": []string{"operation"}, "properties": map[string]any{"operation": map[string]any{"type": "string", "enum": []string{"upstream_models", "channel_test", "pricing_preview", "wallet_adjust", "models_batch", "member_reset_password", "member_revoke_sessions", "mail_test", "audit_export", "raw_request"}}, "id": map[string]any{"type": "string"}, "method": map[string]any{"type": "string"}, "path": map[string]any{"type": "string"}, "query": map[string]any{"type": "object"}, "body": map[string]any{"type": "object"}, "idempotent": map[string]any{"type": "boolean"}}}},
	}
}

func strArg(m map[string]any, key, def string) string {
	if v, ok := m[key].(string); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}
func intArg(m map[string]any, key string, def int) int {
	if v, ok := m[key].(float64); ok {
		return int(v)
	}
	return def
}
func boolArg(m map[string]any, key string, def bool) bool {
	if v, ok := m[key].(bool); ok {
		return v
	}
	return def
}
func mapArg(m map[string]any, key string) map[string]any {
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	return nil
}
func mapQuery(m map[string]any) url.Values {
	q := url.Values{}
	for k, v := range m {
		if v != nil {
			q.Set(k, fmt.Sprintf("%v", v))
		}
	}
	return q
}
func tryJSON(s string) any {
	var v any
	if json.Unmarshal([]byte(s), &v) == nil {
		return v
	}
	return s
}
func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
