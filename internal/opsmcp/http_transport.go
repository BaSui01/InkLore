package opsmcp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

type sseSession struct {
	id     string
	proto  string
	events chan []byte
	done   chan struct{}
}

// HTTPTransport exposes an opsmcp.Server over MCP Streamable HTTP (2026-07-28 + dual-era 2025-03-26..2025-11-25)
// and deprecated HTTP+SSE (2024-11-05).
type HTTPTransport struct {
	server         *Server
	allowedOrigins []string
	mu             sync.RWMutex
	sessions       map[string]*sseSession
	legacySessions map[string]string
}

type HTTPTransportOption func(*HTTPTransport)

// WithAllowedOrigins configures additional Origin header values permitted by Streamable HTTP.
func WithAllowedOrigins(origins ...string) HTTPTransportOption {
	return func(t *HTTPTransport) {
		for _, o := range origins {
			o = strings.TrimSpace(o)
			if o != "" {
				t.allowedOrigins = append(t.allowedOrigins, o)
			}
		}
	}
}

func NewHTTPTransport(server *Server, opts ...HTTPTransportOption) *HTTPTransport {
	t := &HTTPTransport{
		server:         server,
		sessions:       make(map[string]*sseSession),
		legacySessions: make(map[string]string),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(t)
		}
	}
	return t
}

func authFromRequest(r *http.Request) AuthOverride {
	out := AuthOverride{
		Authorization: r.Header.Get("Authorization"),
		Cookie:        r.Header.Get("Cookie"),
		CSRFToken:     r.Header.Get("X-CSRF-Token"),
	}
	if prev, ok := r.Context().Value(authCtxKey{}).(AuthOverride); ok {
		out.ReadOnly = prev.ReadOnly
	}
	return out
}

func isLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if idx := strings.IndexByte(h, ':'); idx >= 0 && !strings.HasPrefix(h, "[") {
		h = h[:idx]
	} else if strings.HasPrefix(h, "[") {
		if end := strings.IndexByte(h, ']'); end >= 0 {
			h = h[1:end]
		}
	}
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

func (t *HTTPTransport) isAllowedOrigin(origin, reqHost string) bool {
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return false
	}
	for _, allowed := range t.allowedOrigins {
		if allowed == "*" || strings.EqualFold(strings.TrimRight(allowed, "/"), strings.TrimRight(origin, "/")) {
			return true
		}
	}
	if reqHost != "" && strings.EqualFold(u.Host, reqHost) {
		return true
	}
	if isLoopbackHost(u.Host) && (reqHost == "" || isLoopbackHost(reqHost)) {
		return true
	}
	return false
}

// HandleStreamable handles MCP Streamable HTTP (POST/GET/DELETE /mcp or /v1/mcp).
func (t *HTTPTransport) HandleStreamable(w http.ResponseWriter, r *http.Request) {
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" && !t.isAllowedOrigin(origin, r.Host) {
		writeProtocolError(w, http.StatusForbidden, nil, errCodeInvalidRequest, "Forbidden Origin", map[string]any{"origin": origin})
		return
	}

	switch r.Method {
	case http.MethodPost:
		t.handleStreamablePost(w, r)

	case http.MethodGet:
		hdrVer := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version"))
		if isModernProtocolVersion(hdrVer) {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		sessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
		if sessionID == "" {
			sessionID = uuid.NewString()
		}
		w.Header().Set("Mcp-Session-Id", sessionID)
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		w.Header().Set("Connection", "keep-alive")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(": mcp streamable session ready\n\n"))
		fl.Flush()

		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case <-ticker.C:
				_, _ = w.Write([]byte(": keepalive\n\n"))
				fl.Flush()
			}
		}

	case http.MethodDelete:
		hdrVer := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version"))
		if isModernProtocolVersion(hdrVer) {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if sid := strings.TrimSpace(r.Header.Get("Mcp-Session-Id")); sid != "" {
			t.mu.Lock()
			delete(t.legacySessions, sid)
			t.mu.Unlock()
		}
		w.WriteHeader(http.StatusOK)

	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (t *HTTPTransport) handleStreamablePost(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		writeProtocolError(w, http.StatusBadRequest, nil, errCodeParseError, "invalid request body", nil)
		return
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		writeProtocolError(w, http.StatusBadRequest, nil, errCodeParseError, "parse error", nil)
		return
	}

	hdrVer := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version"))
	if hdrVer != "" && !isSupportedProtocolVersion(hdrVer) {
		writeProtocolError(w, http.StatusBadRequest, nil, errCodeUnsupportedProtocol, "Unsupported protocol version", map[string]any{
			"requested":         hdrVer,
			"supported":         supportedProtocolVersions,
			"requestedVersion":  hdrVer,
			"supportedVersions": supportedProtocolVersions,
		})
		return
	}

	// Legacy JSON-RPC batch support (disallowed in modern 2026-07-28).
	if trimmed[0] == '[' {
		if isModernProtocolVersion(hdrVer) {
			writeProtocolError(w, http.StatusBadRequest, nil, errCodeInvalidRequest, "JSON-RPC batches are not supported in 2026-07-28", nil)
			return
		}
		sessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
		if sessionID == "" {
			sessionID = uuid.NewString()
		}
		effectiveVer := hdrVer
		if effectiveVer == "" {
			effectiveVer = LegacyDefaultProtocolVersion
		}
		ctx := WithAuthOverride(r.Context(), authFromRequest(r))
		respBytes, hasBody := t.server.HandleJSONWithProto(ctx, trimmed, effectiveVer)
		w.Header().Set("Mcp-Session-Id", sessionID)
		w.Header().Set("MCP-Protocol-Version", effectiveVer)
		if !hasBody {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		t.writePostResponse(w, r, respBytes, http.StatusOK)
		return
	}

	var req rpcRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		writeProtocolError(w, http.StatusBadRequest, nil, errCodeParseError, "parse error", nil)
		return
	}

	// Client-sent notifications -> 202 Accepted.
	if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
		if hdrVer == "" {
			hdrVer = LegacyDefaultProtocolVersion
		}
		if !isModernProtocolVersion(hdrVer) {
			sessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
			if sessionID == "" {
				sessionID = uuid.NewString()
			}
			w.Header().Set("Mcp-Session-Id", sessionID)
		}
		w.Header().Set("MCP-Protocol-Version", hdrVer)
		w.WriteHeader(http.StatusAccepted)
		return
	}

	if req.ID == nil {
		writeProtocolError(w, http.StatusBadRequest, nil, errCodeInvalidRequest, "request id must not be null", nil)
		return
	}

	meta := parseRequestMeta(req.Params)
	if meta.HasProtocolVersion && !isSupportedProtocolVersion(meta.ProtocolVersion) {
		writeProtocolError(w, http.StatusBadRequest, req.ID, errCodeUnsupportedProtocol, "Unsupported protocol version", map[string]any{
			"requested":         meta.ProtocolVersion,
			"supported":         supportedProtocolVersions,
			"requestedVersion":  meta.ProtocolVersion,
			"supportedVersions": supportedProtocolVersions,
		})
		return
	}
	if hdrVer != "" && meta.HasProtocolVersion && hdrVer != meta.ProtocolVersion {
		writeProtocolError(w, http.StatusBadRequest, req.ID, errCodeHeaderMismatch, "HeaderMismatch: MCP-Protocol-Version does not match _meta", map[string]any{
			"headerVersion": hdrVer,
			"metaVersion":   meta.ProtocolVersion,
		})
		return
	}

	effectiveVer := hdrVer
	if effectiveVer == "" && meta.HasProtocolVersion {
		if isModernProtocolVersion(meta.ProtocolVersion) {
			writeProtocolError(w, http.StatusBadRequest, req.ID, errCodeHeaderMismatch, "HeaderMismatch: MCP-Protocol-Version header is required", nil)
			return
		}
		effectiveVer = meta.ProtocolVersion
	}
	reqSessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
	if effectiveVer == "" && reqSessionID != "" {
		t.mu.RLock()
		if sessProto := t.legacySessions[reqSessionID]; sessProto != "" {
			effectiveVer = sessProto
		}
		t.mu.RUnlock()
	}
	if effectiveVer == "" {
		effectiveVer = LegacyDefaultProtocolVersion
	}

	if isModernProtocolVersion(effectiveVer) && req.Method != "initialize" {
		if !meta.HasProtocolVersion || !meta.HasClientCapabilities {
			writeProtocolError(w, http.StatusBadRequest, req.ID, errCodeInvalidParams, "missing required _meta fields (io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities)", nil)
			return
		}
		if status, code, msg, data := t.validateModernRequestHeaders(r, req); code != 0 {
			writeProtocolError(w, status, req.ID, code, msg, data)
			return
		}
	} else {
		sessionID := reqSessionID
		if sessionID == "" {
			sessionID = uuid.NewString()
		}
		if req.Method == "initialize" {
			var initParams struct {
				ProtocolVersion string `json:"protocolVersion"`
			}
			negotiated := effectiveVer
			if len(req.Params) > 0 && json.Unmarshal(req.Params, &initParams) == nil {
				if candidate := strings.TrimSpace(initParams.ProtocolVersion); isSupportedProtocolVersion(candidate) {
					negotiated = candidate
				}
			}
			t.mu.Lock()
			t.legacySessions[sessionID] = negotiated
			t.mu.Unlock()
		}
		w.Header().Set("Mcp-Session-Id", sessionID)
	}

	w.Header().Set("MCP-Protocol-Version", effectiveVer)

	if req.Method == "subscriptions/listen" {
		t.handleSubscriptionsListen(w, r, req)
		return
	}

	ctx := WithAuthOverride(r.Context(), authFromRequest(r))
	resp := t.server.handleWithProto(ctx, req, effectiveVer)

	httpStatus := http.StatusOK
	if isModernProtocolVersion(effectiveVer) && resp.Error != nil {
		switch resp.Error.Code {
		case errCodeMethodNotFound:
			httpStatus = http.StatusNotFound
		case errCodeInvalidParams, errCodeInvalidRequest, errCodeHeaderMismatch, errCodeMissingClientCapability, errCodeUnsupportedProtocol:
			httpStatus = http.StatusBadRequest
		}
	}
	respBytes, _ := json.Marshal(resp)
	t.writePostResponse(w, r, respBytes, httpStatus)
}

func (t *HTTPTransport) validateModernRequestHeaders(r *http.Request, req rpcRequest) (int, int, string, any) {
	rawMethod := strings.TrimSpace(r.Header.Get("Mcp-Method"))
	if rawMethod == "" {
		return http.StatusBadRequest, errCodeHeaderMismatch, "HeaderMismatch: Mcp-Method header is required", nil
	}
	decodedMethod, err := decodeMCPHeaderValue(rawMethod)
	if err != nil || decodedMethod != req.Method {
		return http.StatusBadRequest, errCodeHeaderMismatch, "HeaderMismatch: Mcp-Method does not match request method", map[string]any{
			"headerMethod": rawMethod,
			"bodyMethod":   req.Method,
		}
	}

	switch req.Method {
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return http.StatusBadRequest, errCodeInvalidParams, "invalid params", nil
		}
		if code, msg, data := validateMcpNameHeader(r, params.Name); code != 0 {
			return http.StatusBadRequest, code, msg, data
		}
		if code, msg, data := t.validateXMCPParamHeaders(r, params.Name, params.Arguments); code != 0 {
			return http.StatusBadRequest, code, msg, data
		}

	case "prompts/get":
		var params struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return http.StatusBadRequest, errCodeInvalidParams, "invalid params", nil
		}
		if code, msg, data := validateMcpNameHeader(r, params.Name); code != 0 {
			return http.StatusBadRequest, code, msg, data
		}

	case "resources/read":
		var params struct {
			URI string `json:"uri"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return http.StatusBadRequest, errCodeInvalidParams, "invalid params", nil
		}
		if code, msg, data := validateMcpNameHeader(r, params.URI); code != 0 {
			return http.StatusBadRequest, code, msg, data
		}
	}

	return 0, 0, "", nil
}

func validateMcpNameHeader(r *http.Request, expected string) (int, string, any) {
	rawName := strings.TrimSpace(r.Header.Get("Mcp-Name"))
	if rawName == "" {
		return errCodeHeaderMismatch, "HeaderMismatch: Mcp-Name header is required", nil
	}
	decoded, err := decodeMCPHeaderValue(rawName)
	if err != nil || decoded != expected {
		return errCodeHeaderMismatch, "HeaderMismatch: Mcp-Name does not match request target", map[string]any{
			"headerName": rawName,
			"bodyName":   expected,
		}
	}
	return 0, "", nil
}

func (t *HTTPTransport) validateXMCPParamHeaders(r *http.Request, toolName string, args map[string]any) (int, string, any) {
	// Validate any Mcp-Param-* headers sent by the caller for character/base64 safety.
	for key, vals := range r.Header {
		if strings.HasPrefix(strings.ToLower(key), "mcp-param-") {
			for _, v := range vals {
				if _, err := decodeMCPHeaderValue(v); err != nil {
					return errCodeHeaderMismatch, "HeaderMismatch: invalid Mcp-Param header value", map[string]any{"header": key}
				}
			}
		}
	}
	def, found := t.server.findToolDefinition(toolName)
	if !found {
		return 0, "", nil
	}
	schema, _ := def["inputSchema"].(map[string]any)
	for _, spec := range extractToolXMCPHeaders(schema) {
		val, exists := lookupArgumentPath(args, spec.Path)
		rawHdr := r.Header.Get(spec.HeaderName)
		if !exists {
			if rawHdr != "" {
				return errCodeHeaderMismatch, "HeaderMismatch: unexpected Mcp-Param header", map[string]any{"header": spec.HeaderName}
			}
			continue
		}
		if rawHdr == "" {
			return errCodeHeaderMismatch, "HeaderMismatch: missing required Mcp-Param header", map[string]any{"header": spec.HeaderName}
		}
		decoded, err := decodeMCPHeaderValue(rawHdr)
		if err != nil || !matchXMCPHeaderValue(decoded, val, spec.PropType) {
			return errCodeHeaderMismatch, "HeaderMismatch: Mcp-Param header does not match argument", map[string]any{"header": spec.HeaderName}
		}
	}
	return 0, "", nil
}

func (t *HTTPTransport) handleSubscriptionsListen(w http.ResponseWriter, r *http.Request, req rpcRequest) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	ackBytes, _ := json.Marshal(buildSubscriptionAckNotification(req.ID, req.Params))

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", ackBytes)
	fl.Flush()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			_, _ = w.Write([]byte(": keepalive\n\n"))
			fl.Flush()
		}
	}
}

func (t *HTTPTransport) writePostResponse(w http.ResponseWriter, r *http.Request, respBytes []byte, status int) {
	if status == http.StatusOK && strings.Contains(r.Header.Get("Accept"), "text/event-stream") && !strings.Contains(r.Header.Get("Accept"), "application/json") {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", respBytes)
		if fl, ok := w.(http.Flusher); ok {
			fl.Flush()
		}
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(respBytes)
}

// HandleLegacySSE handles legacy MCP HTTP+SSE (2024-11-05) GET /sse endpoint.
func (t *HTTPTransport) HandleLegacySSE(messagesPath string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		sess := &sseSession{
			id:     uuid.NewString(),
			proto:  "2024-11-05",
			events: make(chan []byte, 32),
			done:   make(chan struct{}),
		}
		t.mu.Lock()
		t.sessions[sess.id] = sess
		t.mu.Unlock()
		defer func() {
			t.mu.Lock()
			delete(t.sessions, sess.id)
			t.mu.Unlock()
			close(sess.done)
		}()

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		w.Header().Set("Connection", "keep-alive")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprintf(w, "event: endpoint\ndata: %s?sessionId=%s\n\n", messagesPath, sess.id)
		fl.Flush()

		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case msg := <-sess.events:
				_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", msg)
				fl.Flush()
			case <-ticker.C:
				_, _ = w.Write([]byte(": keepalive\n\n"))
				fl.Flush()
			}
		}
	}
}

// HandleLegacyMessages handles legacy MCP HTTP+SSE (2024-11-05) POST /messages?sessionId=... endpoint.
func (t *HTTPTransport) HandleLegacyMessages(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.TrimSpace(r.URL.Query().Get("sessionId"))
	t.mu.RLock()
	sess := t.sessions[sessionID]
	t.mu.RUnlock()
	if sess == nil {
		http.Error(w, "unknown sessionId", http.StatusNotFound)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	ctx := WithAuthOverride(r.Context(), authFromRequest(r))
	t.mu.RLock()
	sessProto := sess.proto
	t.mu.RUnlock()
	if sessProto == "" {
		sessProto = "2024-11-05"
	}
	var req rpcRequest
	if json.Unmarshal(body, &req) == nil && req.Method == "initialize" {
		var initParams struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if len(req.Params) > 0 && json.Unmarshal(req.Params, &initParams) == nil {
			if candidate := strings.TrimSpace(initParams.ProtocolVersion); isSupportedProtocolVersion(candidate) {
				t.mu.Lock()
				sess.proto = candidate
				t.mu.Unlock()
				sessProto = candidate
			}
		}
	}
	respBytes, hasBody := t.server.HandleJSONWithProto(ctx, body, sessProto)
	if hasBody {
		select {
		case sess.events <- respBytes:
		case <-sess.done:
		}
	}
	w.WriteHeader(http.StatusAccepted)
}

func writeProtocolError(w http.ResponseWriter, status int, id any, code int, msg string, data any) {
	errObj := map[string]any{
		"code":    code,
		"message": msg,
	}
	if data != nil {
		errObj["data"] = data
	}
	payload := map[string]any{
		"jsonrpc": "2.0",
		"error":   errObj,
	}
	if id != nil {
		payload["id"] = id
	}
	b, _ := json.Marshal(payload)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}
