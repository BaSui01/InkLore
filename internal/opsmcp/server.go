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
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

type Server struct {
	baseURL        string
	repoRoot       string
	client         *http.Client
	mu             sync.Mutex
	outMu          sync.Mutex
	bearerToken    string
	rawCookie      string
	csrfToken      string
	readOnly       bool
	routingHeaders bool
	auditHook      AuditHook

	inflightMu sync.Mutex
	inflight   map[string]context.CancelFunc
}

// OpsAuditEvent records a sanitized summary of an Ops MCP tool invocation.
type OpsAuditEvent struct {
	ToolName  string
	Resource  string
	Action    string
	Operation string
	TargetID  string
	IsError   bool
	Denied    bool
	ReadOnly  bool
}

// AuditHook receives sanitized Ops MCP tool invocation records.
type AuditHook func(ctx context.Context, ev OpsAuditEvent)

// ServerOption configures optional behavior on an opsmcp.Server.
type ServerOption func(*Server)

// WithReadOnly blocks mutating tool invocations and exposes read-only mode.
func WithReadOnly(readOnly bool) ServerOption {
	return func(s *Server) {
		if s != nil {
			s.readOnly = readOnly
		}
	}
}

// WithAuditHook registers a callback invoked after every known tool call.
func WithAuditHook(hook AuditHook) ServerOption {
	return func(s *Server) {
		if s != nil {
			s.auditHook = hook
		}
	}
}

// WithRoutingHeaders enables MCP 2026-07-28 opt-in x-mcp-header parameter routing annotations.
func WithRoutingHeaders(enabled bool) ServerOption {
	return func(s *Server) {
		if s != nil {
			s.routingHeaders = enabled
		}
	}
}

// AuthOverride injects per-request HTTP credentials (used by embedded Gin MCP transport).
type AuthOverride struct {
	Authorization string
	Cookie        string
	CSRFToken     string
	ReadOnly      bool
}

type authCtxKey struct{}
type traceCtxKey struct{}

type traceMetadata struct {
	TraceParent string
	TraceState  string
	Baggage     string
}

func WithAuthOverride(ctx context.Context, auth AuthOverride) context.Context {
	return context.WithValue(ctx, authCtxKey{}, auth)
}

func withTraceMetadata(ctx context.Context, meta requestMeta) context.Context {
	if meta.TraceParent == "" && meta.TraceState == "" && meta.Baggage == "" {
		return ctx
	}
	return context.WithValue(ctx, traceCtxKey{}, traceMetadata{
		TraceParent: meta.TraceParent,
		TraceState:  meta.TraceState,
		Baggage:     meta.Baggage,
	})
}

// SetTransport overrides the underlying HTTP RoundTripper (e.g. for in-process Gin dispatch).
func (s *Server) SetTransport(rt http.RoundTripper) {
	if s != nil && rt != nil {
		s.client.Transport = rt
	}
}

// SetReadOnly configures server-wide read-only enforcement.
func (s *Server) SetReadOnly(readOnly bool) {
	if s != nil {
		s.readOnly = readOnly
	}
}

// SetAuditHook sets the sanitized tool invocation audit callback.
func (s *Server) SetAuditHook(hook AuditHook) {
	if s != nil {
		s.auditHook = hook
	}
}

// SetRoutingHeaders toggles MCP 2026-07-28 x-mcp-header routing annotations.
func (s *Server) SetRoutingHeaders(enabled bool) {
	if s != nil {
		s.routingHeaders = enabled
	}
}

func NewServer(baseURL, repoRoot string) (*Server, error) {
	return NewServerWithOptions(baseURL, repoRoot)
}

// NewServerWithOptions constructs an Ops MCP server with optional RBAC, audit, and routing-header behavior.
func NewServerWithOptions(baseURL, repoRoot string, opts ...ServerOption) (*Server, error) {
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
	srv := &Server{
		baseURL:     baseURL,
		repoRoot:    repoRoot,
		client:      client,
		bearerToken: strings.TrimSpace(os.Getenv("INKLORE_ADMIN_TOKEN")),
		rawCookie:   strings.TrimSpace(os.Getenv("INKLORE_ADMIN_COOKIE")),
		inflight:    make(map[string]context.CancelFunc),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(srv)
		}
	}
	return srv, nil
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
	Data    any    `json:"data,omitempty"`
}

type rpcResponse struct {
	JSONRPC string    `json:"jsonrpc"`
	ID      any       `json:"id,omitempty"`
	Result  any       `json:"result,omitempty"`
	Error   *rpcError `json:"error,omitempty"`
}

type rpcNotification struct {
	JSONRPC string `json:"jsonrpc"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

func canonicalIDKey(id any) (string, bool) {
	if id == nil {
		return "", false
	}
	b, err := json.Marshal(id)
	if err != nil {
		return "", false
	}
	return string(b), true
}

func (s *Server) registerInflight(id any, cancel context.CancelFunc) string {
	key, ok := canonicalIDKey(id)
	if !ok {
		return ""
	}
	s.inflightMu.Lock()
	s.inflight[key] = cancel
	s.inflightMu.Unlock()
	return key
}

func (s *Server) unregisterInflight(key string) {
	if key == "" {
		return
	}
	s.inflightMu.Lock()
	delete(s.inflight, key)
	s.inflightMu.Unlock()
}

func (s *Server) cancelInflight(params json.RawMessage) {
	var p struct {
		RequestID any `json:"requestId"`
	}
	if json.Unmarshal(params, &p) != nil || p.RequestID == nil {
		return
	}
	key, ok := canonicalIDKey(p.RequestID)
	if !ok {
		return
	}
	s.inflightMu.Lock()
	cancel, exists := s.inflight[key]
	if exists {
		delete(s.inflight, key)
	}
	s.inflightMu.Unlock()
	if exists && cancel != nil {
		cancel()
	}
}

func (s *Server) ServeStdio(ctx context.Context, in io.Reader, out io.Writer) error {
	serveCtx, cancelAll := context.WithCancel(ctx)
	defer cancelAll()

	var wg sync.WaitGroup
	defer wg.Wait()

	var stdioLegacyProto string
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		select {
		case <-serveCtx.Done():
			return serveCtx.Err()
		default:
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			s.writeJSONLine(out, rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: errCodeParseError, Message: "parse error"}})
			continue
		}
		if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
			if req.Method == "notifications/cancelled" {
				s.cancelInflight(req.Params)
			}
			continue
		}
		if req.ID == nil {
			s.writeJSONLine(out, rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: errCodeInvalidRequest, Message: "request id must not be null"}})
			continue
		}

		// Dual-era stdio: remember negotiated legacy protocol version on initialize for subsequent
		// requests without _meta, while modern requests with _meta remain completely stateless.
		defaultProto := stdioLegacyProto
		if req.Method == "initialize" {
			var initParams struct {
				ProtocolVersion string `json:"protocolVersion"`
			}
			if len(req.Params) > 0 && json.Unmarshal(req.Params, &initParams) == nil {
				if candidate := strings.TrimSpace(initParams.ProtocolVersion); isLegacyProtocolVersion(candidate) {
					stdioLegacyProto = candidate
				}
			}
		}

		reqCtx, cancelReq := context.WithCancel(serveCtx)
		key := s.registerInflight(req.ID, cancelReq)

		if req.Method == "subscriptions/listen" {
			wg.Add(1)
			go func(r rpcRequest, rCtx context.Context, k string, cancel context.CancelFunc) {
				defer wg.Done()
				defer cancel()
				defer s.unregisterInflight(k)
				s.serveStdioSubscription(rCtx, out, r)
			}(req, reqCtx, key, cancelReq)
			continue
		}

		wg.Add(1)
		go func(r rpcRequest, rCtx context.Context, k string, cancel context.CancelFunc, fallbackProto string) {
			defer wg.Done()
			defer cancel()
			defer s.unregisterInflight(k)
			resp := s.handleWithProto(rCtx, r, fallbackProto)
			if rCtx.Err() != nil && serveCtx.Err() == nil {
				// Request was explicitly cancelled via notifications/cancelled; do not emit response.
				return
			}
			s.writeJSONLine(out, resp)
		}(req, reqCtx, key, cancelReq, defaultProto)
	}
	return scanner.Err()
}

func (s *Server) serveStdioSubscription(ctx context.Context, out io.Writer, req rpcRequest) {
	if errResp := validateRequestMetaForProto(req, ""); errResp != nil {
		s.writeJSONLine(out, *errResp)
		return
	}
	ack := buildSubscriptionAckNotification(req.ID, req.Params)
	s.writeJSONLine(out, ack)
	<-ctx.Done()
	s.writeJSONLine(out, rpcResponse{
		JSONRPC: "2.0",
		ID:      req.ID,
		Result:  wrapCompleteResult(map[string]any{"cancelled": true}),
	})
}

// HandleJSON processes a single JSON-RPC 2.0 request or batch and returns the serialized response.
// Returns (nil, false) for notification-only payloads.
func (s *Server) HandleJSON(ctx context.Context, raw []byte) ([]byte, bool) {
	return s.HandleJSONWithProto(ctx, raw, "")
}

// HandleJSONWithProto processes JSON-RPC 2.0 payloads with an optional transport-declared protocol version.
func (s *Server) HandleJSONWithProto(ctx context.Context, raw []byte, transportProto string) ([]byte, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: errCodeParseError, Message: "parse error"}})
		return b, true
	}
	if trimmed[0] == '[' {
		var reqs []rpcRequest
		if err := json.Unmarshal(trimmed, &reqs); err != nil || len(reqs) == 0 {
			b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: errCodeInvalidRequest, Message: "invalid request"}})
			return b, true
		}
		resps := make([]rpcResponse, 0, len(reqs))
		for _, req := range reqs {
			if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
				continue
			}
			resps = append(resps, s.handleWithProto(ctx, req, transportProto))
		}
		if len(resps) == 0 {
			return nil, false
		}
		b, _ := json.Marshal(resps)
		return b, true
	}
	var req rpcRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: errCodeParseError, Message: "parse error"}})
		return b, true
	}
	if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
		return nil, false
	}
	if req.ID == nil {
		b, _ := json.Marshal(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: errCodeInvalidRequest, Message: "request id must not be null"}})
		return b, true
	}
	b, _ := json.Marshal(s.handleWithProto(ctx, req, transportProto))
	return b, true
}

func (s *Server) writeJSONLine(out io.Writer, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	_, _ = out.Write(append(b, '\n'))
}

func validateRequestMetaForProto(req rpcRequest, transportProto string) *rpcResponse {
	meta := parseRequestMeta(req.Params)
	if meta.HasProtocolVersion && !isSupportedProtocolVersion(meta.ProtocolVersion) {
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error: &rpcError{
				Code:    errCodeUnsupportedProtocol,
				Message: "Unsupported protocol version",
				Data: map[string]any{
					"supported": supportedProtocolVersions,
					"requested": meta.ProtocolVersion,
				},
			},
		}
	}
	effectiveProto := meta.ProtocolVersion
	if effectiveProto == "" {
		effectiveProto = transportProto
	}
	if req.Method != "initialize" && isModernProtocolVersion(effectiveProto) {
		if !meta.HasProtocolVersion || !meta.HasClientCapabilities {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error: &rpcError{
					Code:    errCodeInvalidParams,
					Message: "missing required _meta fields (io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities)",
				},
			}
		}
	}
	return nil
}

func (s *Server) handle(ctx context.Context, req rpcRequest) rpcResponse {
	return s.handleWithProto(ctx, req, "")
}

func (s *Server) handleWithProto(ctx context.Context, req rpcRequest, transportProto string) rpcResponse {
	if errResp := validateRequestMetaForProto(req, transportProto); errResp != nil {
		return *errResp
	}

	meta := parseRequestMeta(req.Params)
	effectiveProto := meta.ProtocolVersion
	if effectiveProto == "" {
		effectiveProto = transportProto
	}
	ctx = withTraceMetadata(ctx, meta)

	switch req.Method {
	case "server/discover":
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(LatestProtocolVersion, map[string]any{
				"supportedVersions": supportedProtocolVersions,
				"capabilities": map[string]any{
					"tools":       map[string]any{"listChanged": false},
					"resources":   map[string]any{"listChanged": false, "subscribe": false},
					"prompts":     map[string]any{"listChanged": false},
					"completions": map[string]any{},
				},
				"instructions": "InkLore Ops & Admin MCP Server (health, logs, audit, ops configuration resources/prompts, single & batch CRUD for LLM/platform/agents).",
				"ttlMs":        3600000,
				"cacheScope":   "private",
			}),
		}

	case "initialize":
		proto := LatestProtocolVersion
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
			Result: formatResultForProto(proto, map[string]any{
				"protocolVersion": proto,
				"capabilities": map[string]any{
					"tools":       map[string]any{"listChanged": false},
					"resources":   map[string]any{"listChanged": false, "subscribe": isLegacyProtocolVersion(proto)},
					"prompts":     map[string]any{"listChanged": false},
					"completions": map[string]any{},
					"logging":     map[string]any{},
				},
				"serverInfo":   serverInfoPayload(),
				"instructions": "InkLore Ops & Admin MCP Server (health, logs, audit, ops configuration resources/prompts, single & batch CRUD for LLM/platform/agents).",
			}),
		}

	case "ping":
		if isModernProtocolVersion(effectiveProto) {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeMethodNotFound, Message: "method not found"}}
		}
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: formatResultForProto(effectiveProto, map[string]any{})}

	case "logging/setLevel":
		if isModernProtocolVersion(effectiveProto) {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeMethodNotFound, Message: "method not found"}}
		}
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: formatResultForProto(effectiveProto, map[string]any{})}

	case "resources/subscribe", "resources/unsubscribe":
		if isModernProtocolVersion(effectiveProto) {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeMethodNotFound, Message: "method not found"}}
		}
		var params struct {
			URI string `json:"uri"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.URI) == "" {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: "invalid params: uri required"}}
		}
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: formatResultForProto(effectiveProto, map[string]any{})}

	case "completion/complete":
		var params struct {
			Ref struct {
				Type string `json:"type"`
				Name string `json:"name"`
				URI  string `json:"uri"`
			} `json:"ref"`
			Argument struct {
				Name  string `json:"name"`
				Value string `json:"value"`
			} `json:"argument"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: "invalid params"}}
		}
		refName := params.Ref.Name
		if refName == "" {
			refName = params.Ref.URI
		}
		values := completeArgument(params.Ref.Type, refName, params.Argument.Name, params.Argument.Value)
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"completion": map[string]any{
					"values":  values,
					"total":   len(values),
					"hasMore": false,
				},
			}),
		}

	case "tools/list":
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"tools":      toolDefinitionsForConfig(effectiveProto, s.routingHeaders),
				"ttlMs":      300000,
				"cacheScope": "public",
			}),
		}

	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: "invalid params"}}
		}
		text, structured, isErr, unknownTool := s.callTool(ctx, params.Name, params.Arguments)
		if unknownTool {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: text}}
		}
		if s.auditHook != nil {
			readOnly := s.isReadOnly(ctx)
			s.auditHook(ctx, OpsAuditEvent{
				ToolName:  params.Name,
				Resource:  strArg(params.Arguments, "resource", ""),
				Action:    strArg(params.Arguments, "action", ""),
				Operation: strArg(params.Arguments, "operation", ""),
				TargetID:  strArg(params.Arguments, "id", ""),
				IsError:   isErr,
				Denied:    isErr && readOnly && isMutatingToolCall(params.Name, params.Arguments),
				ReadOnly:  readOnly,
			})
		}
		res := map[string]any{
			"content": []map[string]any{{"type": "text", "text": text}},
			"isError": isErr,
		}
		if structured != nil && supportsStructuredContent(effectiveProto) {
			res["structuredContent"] = structured
		}
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  formatResultForProto(effectiveProto, res),
		}

	case "resources/list":
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"resources":  resourceDefinitions(),
				"ttlMs":      300000,
				"cacheScope": "public",
			}),
		}

	case "resources/templates/list":
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"resourceTemplates": resourceTemplateDefinitions(),
				"ttlMs":             300000,
				"cacheScope":        "public",
			}),
		}

	case "resources/read":
		var params struct {
			URI string `json:"uri"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.URI) == "" {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: "invalid params: uri required"}}
		}
		text, mimeType, ttlMs, cacheScope, found := s.readResource(ctx, params.URI)
		if !found {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: resourceNotFoundCode(effectiveProto), Message: "resource not found: " + params.URI}}
		}
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"contents": []map[string]any{{
					"uri":      params.URI,
					"mimeType": mimeType,
					"text":     text,
				}},
				"ttlMs":      ttlMs,
				"cacheScope": cacheScope,
			}),
		}

	case "prompts/list":
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"prompts":    promptDefinitions(),
				"ttlMs":      300000,
				"cacheScope": "public",
			}),
		}

	case "prompts/get":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: "invalid params: name required"}}
		}
		desc, msgs, err := buildPrompt(params.Name, params.Arguments)
		if err != nil {
			return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeInvalidParams, Message: err.Error()}}
		}
		return rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: formatResultForProto(effectiveProto, map[string]any{
				"description": desc,
				"messages":    msgs,
			}),
		}

	default:
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: errCodeMethodNotFound, Message: "method not found"}}
	}
}

func buildSubscriptionAckNotification(subID any, params json.RawMessage) rpcNotification {
	// The server currently supports static tool/resource/prompt catalogs; acknowledge an empty
	// supported subset per MCP 2026-07-28 subscriptions/listen rules.
	_ = params
	return rpcNotification{
		JSONRPC: "2.0",
		Method:  "notifications/subscriptions/acknowledged",
		Params: map[string]any{
			"_meta": map[string]any{
				metaKeySubscriptionID: subID,
			},
			"notifications": map[string]any{},
		},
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

// tailStructuredLogFile reads local slog JSON or text logs, filtering by level & grep
// and projecting JSON lines into compact diagnostic maps to save MCP context.
func tailStructuredLogFile(path string, maxLines int, grep, levelFilter string) ([]any, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	ring := make([]any, 0, maxLines)
	wantLvl := strings.ToUpper(strings.TrimSpace(levelFilter))
	for scanner.Scan() {
		line := scanner.Text()
		if grep != "" && !strings.Contains(strings.ToLower(line), grep) {
			continue
		}
		var obj map[string]any
		if strings.HasPrefix(strings.TrimSpace(line), "{") && json.Unmarshal([]byte(line), &obj) == nil {
			rowLvl := strings.ToUpper(fmt.Sprintf("%v", obj["level"]))
			if wantLvl != "" && rowLvl != wantLvl {
				continue
			}
			compactObj := make(map[string]any, 10)
			for _, k := range []string{"time", "level", "msg", "domain", "operation", "error", "error_code", "status", "duration_ms", "request_id", "trace_id"} {
				if v, ok := obj[k]; ok && v != nil && fmt.Sprintf("%v", v) != "" {
					compactObj[k] = v
				}
			}
			if len(compactObj) == 0 {
				compactObj = obj
			}
			if len(ring) >= maxLines {
				ring = append(ring[1:], compactObj)
			} else {
				ring = append(ring, compactObj)
			}
			continue
		}
		if wantLvl != "" && !strings.Contains(strings.ToUpper(line), wantLvl) {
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
	if tm, ok := ctx.Value(traceCtxKey{}).(traceMetadata); ok {
		if tm.TraceParent != "" {
			req.Header.Set("traceparent", tm.TraceParent)
		}
		if tm.TraceState != "" {
			req.Header.Set("tracestate", tm.TraceState)
		}
		if tm.Baggage != "" {
			req.Header.Set("baggage", tm.Baggage)
		}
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

func (s *Server) isReadOnly(ctx context.Context) bool {
	if s != nil && s.readOnly {
		return true
	}
	if auth, ok := ctx.Value(authCtxKey{}).(AuthOverride); ok && auth.ReadOnly {
		return true
	}
	return false
}

func (s *Server) findToolDefinition(name string) (map[string]any, bool) {
	routingHeaders := s != nil && s.routingHeaders
	return findToolDefinitionWithConfig(name, routingHeaders)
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
