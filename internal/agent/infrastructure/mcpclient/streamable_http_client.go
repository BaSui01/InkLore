package mcpclient

import (
	"InkLore/internal/platform/httpguard"
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	ModernProtocolVersion = "2026-07-28"
	LegacyProtocolVersion = "2025-11-25"

	base64SentinelPrefix = "=?base64?"
	base64SentinelSuffix = "?="
)

var supportedClientVersions = []string{
	"2026-07-28",
	"2025-11-25",
	"2025-06-18",
	"2025-03-26",
	"2024-11-05",
}

// DiscoverInfo holds capability & identity metadata returned by modern server/discover or legacy initialize.
type DiscoverInfo struct {
	ProtocolVersion string         `json:"protocol_version"`
	Era             string         `json:"era"`
	Capabilities    map[string]any `json:"capabilities,omitempty"`
	ServerInfo      map[string]any `json:"server_info,omitempty"`
}

type rpcProtocolError struct {
	HTTPStatus int
	Code       int
	Message    string
	Data       map[string]any
}

func (e *rpcProtocolError) Error() string {
	return fmt.Sprintf("MCP 错误(%d): %s", e.Code, e.Message)
}

// StreamableHTTPClient 是一个双时代（2026-07-28 无状态 + 旧版 initialize/Mcp-Session-Id 回退）
// 的 MCP Streamable HTTP 客户端，复用 platform/httpguard 进行 SSRF 与超时保护。
type StreamableHTTPClient struct {
	httpClient    *http.Client
	guardPolicy   httpguard.Policy
	url           string
	protocol      string
	modern        bool
	authHeader    string
	sessionID     string
	capabilities  map[string]any
	serverInfo    map[string]any
	nextRequestID int64
	mu            sync.Mutex
	initialized   bool
}

func NewStreamableHTTPClient(url, authHeader string) *StreamableHTTPClient {
	return NewStreamableHTTPClientWithPolicy(url, authHeader, httpguard.Policy{Timeout: 30 * time.Second})
}

func NewStreamableHTTPClientWithPolicy(url, authHeader string, policy httpguard.Policy) *StreamableHTTPClient {
	if policy.Timeout <= 0 {
		policy.Timeout = 30 * time.Second
	}
	// Credentials are scoped to this exact endpoint. Even a same-origin
	// redirect would change the approved destination.
	policy.MaxRedirects = 1
	policy.DisableProxy = true
	policy.RequireHTTPS = true
	policy.AllowFakeIP = false
	return &StreamableHTTPClient{
		url:         strings.TrimSpace(url),
		protocol:    ModernProtocolVersion,
		modern:      true,
		authHeader:  strings.TrimSpace(authHeader),
		guardPolicy: policy,
		httpClient:  httpguard.NewClient(policy),
	}
}

func newStreamableHTTPClientWithPolicy(url, authHeader string, policy httpguard.Policy) *StreamableHTTPClient {
	return NewStreamableHTTPClientWithPolicy(url, authHeader, policy)
}

// SetTransport overrides the underlying HTTP RoundTripper (primarily for in-memory tests).
func (c *StreamableHTTPClient) SetTransport(rt http.RoundTripper) {
	if c != nil && rt != nil && c.httpClient != nil {
		c.httpClient.Transport = rt
	}
}

func (c *StreamableHTTPClient) ProtocolVersion() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.protocol
}

func (c *StreamableHTTPClient) IsModern() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.modern
}

func (c *StreamableHTTPClient) Capabilities() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.capabilities
}

func (c *StreamableHTTPClient) ServerInfo() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.serverInfo
}

// Discover probes server/discover (2026-07-28) and falls back to legacy initialize when required.
func (c *StreamableHTTPClient) Discover(ctx context.Context) (*DiscoverInfo, error) {
	if err := c.Initialize(ctx); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	era := "legacy"
	if c.modern {
		era = "modern"
	}
	return &DiscoverInfo{
		ProtocolVersion: c.protocol,
		Era:             era,
		Capabilities:    c.capabilities,
		ServerInfo:      c.serverInfo,
	}, nil
}

func (c *StreamableHTTPClient) Initialize(ctx context.Context) error {
	c.mu.Lock()
	if c.initialized {
		c.mu.Unlock()
		return nil
	}
	c.mu.Unlock()

	// 1. Attempt modern 2026-07-28 stateless discovery first.
	discoverParams := withModernMeta(nil, ModernProtocolVersion)
	res, err := c.sendRequestExplicit(ctx, "server/discover", "", discoverParams, ModernProtocolVersion, true)
	if err == nil {
		if m, ok := res.(map[string]any); ok {
			chosen := ModernProtocolVersion
			modern := true
			if rawVersions, ok := m["supportedVersions"].([]any); ok && len(rawVersions) > 0 {
				var versions []string
				for _, rv := range rawVersions {
					if s, ok := rv.(string); ok {
						versions = append(versions, strings.TrimSpace(s))
					}
				}
				if !slices.Contains(versions, ModernProtocolVersion) {
					picked := pickMutuallySupported(versions)
					if picked == "" {
						return fmt.Errorf("MCP 服务端不支持兼容的协议版本: %v", versions)
					}
					chosen = picked
					modern = chosen == ModernProtocolVersion
				}
			}
			caps, _ := m["capabilities"].(map[string]any)
			var info map[string]any
			if meta, ok := m["_meta"].(map[string]any); ok {
				info, _ = meta["io.modelcontextprotocol/serverInfo"].(map[string]any)
			}
			if modern {
				c.mu.Lock()
				c.protocol = chosen
				c.modern = true
				c.capabilities = caps
				c.serverInfo = info
				c.sessionID = ""
				c.initialized = true
				c.mu.Unlock()
				return nil
			}
			return c.initializeLegacy(ctx, chosen)
		}
	}

	// 2. Inspect modern JSON-RPC protocol errors before falling back.
	var rpcErr *rpcProtocolError
	if errors.As(err, &rpcErr) && isRecognizedModernError(rpcErr.Code) {
		if rpcErr.Code == -32022 && rpcErr.Data != nil {
			var supported []string
			for _, key := range []string{"supported", "supportedVersions"} {
				if rawList, ok := rpcErr.Data[key].([]any); ok {
					for _, rv := range rawList {
						if s, ok := rv.(string); ok {
							supported = append(supported, strings.TrimSpace(s))
						}
					}
				}
			}
			if picked := pickMutuallySupported(supported); picked != "" && picked != ModernProtocolVersion {
				return c.initializeLegacy(ctx, picked)
			}
		}
		return err
	}

	// 3. Legacy server fallback (2025-11-25 initialize handshake).
	return c.initializeLegacy(ctx, LegacyProtocolVersion)
}

func (c *StreamableHTTPClient) initializeLegacy(ctx context.Context, version string) error {
	if version == "" {
		version = LegacyProtocolVersion
	}
	c.mu.Lock()
	c.protocol = version
	c.modern = false
	c.mu.Unlock()

	params := map[string]any{
		"protocolVersion": version,
		"capabilities":    map[string]any{},
		"clientInfo": map[string]any{
			"name":    "inklore-agent",
			"version": "2.0.0",
		},
	}
	res, err := c.sendRequestExplicit(ctx, "initialize", "", params, version, false)
	if err != nil {
		return err
	}
	if err := c.sendNotification(ctx, "notifications/initialized", map[string]any{}); err != nil {
		return err
	}

	c.mu.Lock()
	if m, ok := res.(map[string]any); ok {
		if pv, ok := m["protocolVersion"].(string); ok && strings.TrimSpace(pv) != "" {
			c.protocol = strings.TrimSpace(pv)
		}
		if caps, ok := m["capabilities"].(map[string]any); ok {
			c.capabilities = caps
		}
		if info, ok := m["serverInfo"].(map[string]any); ok {
			c.serverInfo = info
		}
	}
	c.modern = false
	c.initialized = true
	c.mu.Unlock()
	return nil
}

func pickMutuallySupported(serverVersions []string) string {
	for _, clientVer := range supportedClientVersions {
		if slices.Contains(serverVersions, clientVer) {
			return clientVer
		}
	}
	return ""
}

func isRecognizedModernError(code int) bool {
	return code == -32020 || code == -32021 || code == -32022
}

func withModernMeta(params map[string]any, proto string) map[string]any {
	out := make(map[string]any, len(params)+1)
	for k, v := range params {
		out[k] = v
	}
	out["_meta"] = map[string]any{
		"io.modelcontextprotocol/protocolVersion":    proto,
		"io.modelcontextprotocol/clientCapabilities": map[string]any{},
		"io.modelcontextprotocol/clientInfo": map[string]any{
			"name":    "inklore-agent",
			"version": "2.0.0",
		},
	}
	return out
}

func (c *StreamableHTTPClient) CallTool(ctx context.Context, name string, args map[string]any) (any, error) {
	if err := c.Initialize(ctx); err != nil {
		return nil, err
	}
	params := map[string]any{
		"name":      name,
		"arguments": args,
	}
	result, err := c.sendRequestWithTarget(ctx, "tools/call", name, params)
	if err != nil {
		return nil, err
	}
	decoded, ok := result.(map[string]any)
	if !ok {
		return result, nil
	}
	if isErr, _ := decoded["isError"].(bool); isErr {
		return nil, fmt.Errorf("MCP 工具返回错误: %s", extractTextContent(decoded))
	}
	if structured, hasStructured := decoded["structuredContent"]; hasStructured && structured != nil {
		return structured, nil
	}
	content, _ := decoded["content"].([]any)
	if len(content) == 0 {
		return decoded, nil
	}
	first, _ := content[0].(map[string]any)
	if first == nil {
		return decoded, nil
	}
	if t, _ := first["type"].(string); t != "text" {
		return decoded, nil
	}
	text, _ := first["text"].(string)
	text = strings.TrimSpace(text)
	if text == "" {
		return decoded, nil
	}
	var obj any
	if err := json.Unmarshal([]byte(text), &obj); err == nil {
		return obj, nil
	}
	return text, nil
}

func extractTextContent(decoded map[string]any) string {
	content, _ := decoded["content"].([]any)
	if len(content) > 0 {
		if first, ok := content[0].(map[string]any); ok {
			if txt, ok := first["text"].(string); ok && strings.TrimSpace(txt) != "" {
				return strings.TrimSpace(txt)
			}
		}
	}
	b, _ := json.Marshal(decoded)
	return string(b)
}

func (c *StreamableHTTPClient) ListTools(ctx context.Context) (any, error) {
	if err := c.Initialize(ctx); err != nil {
		return nil, err
	}
	return c.sendRequestWithTarget(ctx, "tools/list", "", nil)
}

func (c *StreamableHTTPClient) ListResources(ctx context.Context) (any, error) {
	if err := c.Initialize(ctx); err != nil {
		return nil, err
	}
	return c.sendRequestWithTarget(ctx, "resources/list", "", nil)
}

func (c *StreamableHTTPClient) ReadResource(ctx context.Context, uri string) (any, error) {
	if err := c.Initialize(ctx); err != nil {
		return nil, err
	}
	return c.sendRequestWithTarget(ctx, "resources/read", uri, map[string]any{"uri": uri})
}

func (c *StreamableHTTPClient) sendNotification(ctx context.Context, method string, params any) error {
	c.mu.Lock()
	proto := c.protocol
	modern := c.modern
	c.mu.Unlock()
	msg := map[string]any{
		"jsonrpc": "2.0",
		"method":  method,
		"params":  params,
	}
	_, err := c.post(ctx, msg, 0, method, "", proto, modern)
	return err
}

func (c *StreamableHTTPClient) sendRequestWithTarget(ctx context.Context, method, targetName string, params map[string]any) (any, error) {
	c.mu.Lock()
	proto := c.protocol
	modern := c.modern
	c.mu.Unlock()
	var finalParams any = params
	if modern {
		finalParams = withModernMeta(params, proto)
	}
	return c.sendRequestExplicit(ctx, method, targetName, finalParams, proto, modern)
}

func (c *StreamableHTTPClient) sendRequestExplicit(ctx context.Context, method, targetName string, params any, proto string, modern bool) (any, error) {
	c.mu.Lock()
	c.nextRequestID++
	id := c.nextRequestID
	c.mu.Unlock()

	msg := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
	}
	if params != nil {
		msg["params"] = params
	}
	return c.post(ctx, msg, id, method, targetName, proto, modern)
}

func encodeHeaderValue(val string) string {
	if val == "" {
		return ""
	}
	needsBase64 := strings.TrimSpace(val) != val || (strings.HasPrefix(val, base64SentinelPrefix) && strings.HasSuffix(val, base64SentinelSuffix))
	if !needsBase64 {
		for i := 0; i < len(val); i++ {
			b := val[i]
			if b != 0x09 && (b < 0x20 || b > 0x7E) {
				needsBase64 = true
				break
			}
		}
	}
	if needsBase64 {
		return base64SentinelPrefix + base64.StdEncoding.EncodeToString([]byte(val)) + base64SentinelSuffix
	}
	return val
}

func (c *StreamableHTTPClient) post(ctx context.Context, msg map[string]any, requestID int64, method, targetName, proto string, modern bool) (any, error) {
	if strings.TrimSpace(c.url) == "" {
		return nil, fmt.Errorf("MCP URL 未配置")
	}
	validatedURL, err := httpguard.ValidateURL(ctx, c.url, c.guardPolicy)
	if err != nil {
		return nil, fmt.Errorf("MCP URL 不安全: %w", err)
	}
	body, _ := json.Marshal(msg)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, validatedURL.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if proto != "" {
		req.Header.Set("MCP-Protocol-Version", proto)
	}
	if modern {
		req.Header.Set("Mcp-Method", method)
		if targetName != "" {
			req.Header.Set("Mcp-Name", encodeHeaderValue(targetName))
		}
	}

	c.mu.Lock()
	if !modern && c.sessionID != "" {
		req.Header.Set("Mcp-Session-Id", c.sessionID)
	}
	if c.authHeader != "" {
		req.Header.Set("Authorization", c.authHeader)
	}
	c.mu.Unlock()

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	if !modern {
		if sid := strings.TrimSpace(resp.Header.Get("Mcp-Session-Id")); sid != "" {
			c.mu.Lock()
			c.sessionID = sid
			c.mu.Unlock()
		}
	}

	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		if strings.Contains(ct, "application/json") {
			var errEnvelope struct {
				Error *struct {
					Code    int            `json:"code"`
					Message string         `json:"message"`
					Data    map[string]any `json:"data"`
				} `json:"error"`
			}
			if json.Unmarshal(b, &errEnvelope) == nil && errEnvelope.Error != nil {
				return nil, &rpcProtocolError{
					HTTPStatus: resp.StatusCode,
					Code:       errEnvelope.Error.Code,
					Message:    errEnvelope.Error.Message,
					Data:       errEnvelope.Error.Data,
				}
			}
		}
		errMsg := strings.TrimSpace(string(b))
		if errMsg == "" {
			errMsg = resp.Status
		}
		return nil, fmt.Errorf("MCP 请求失败(%d): %s", resp.StatusCode, errMsg)
	}

	if requestID == 0 {
		return nil, nil
	}
	if strings.Contains(ct, "text/event-stream") {
		return readJSONRPCFromSSE(resp.Body, requestID)
	}
	if strings.Contains(ct, "application/json") || ct == "" {
		var raw any
		if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
			return nil, err
		}
		return extractJSONRPCResult(raw, requestID)
	}

	var raw any
	if err := json.NewDecoder(resp.Body).Decode(&raw); err == nil {
		return extractJSONRPCResult(raw, requestID)
	}
	return nil, fmt.Errorf("MCP 响应类型不支持: %s", ct)
}

func extractJSONRPCResult(raw any, requestID int64) (any, error) {
	items := []any{raw}
	if arr, ok := raw.([]any); ok {
		items = arr
	}
	for _, it := range items {
		obj, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if requestID > 0 {
			switch v := obj["id"].(type) {
			case float64:
				if int64(v) != requestID {
					continue
				}
			case int64:
				if v != requestID {
					continue
				}
			case int:
				if int64(v) != requestID {
					continue
				}
			}
		}
		if errObj, ok := obj["error"].(map[string]any); ok && errObj != nil {
			code := 0
			if cFloat, ok := errObj["code"].(float64); ok {
				code = int(cFloat)
			}
			msg, _ := errObj["message"].(string)
			data, _ := errObj["data"].(map[string]any)
			return nil, &rpcProtocolError{
				Code:    code,
				Message: msg,
				Data:    data,
			}
		}
		if res, ok := obj["result"]; ok {
			return res, nil
		}
	}
	if requestID == 0 {
		return nil, nil
	}
	return nil, fmt.Errorf("MCP 未返回匹配的响应")
}

func readJSONRPCFromSSE(r io.Reader, requestID int64) (any, error) {
	scanner := bufio.NewScanner(r)
	buf := make([]byte, 0, 64*1024)
	scanner.Buffer(buf, 2*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") || strings.HasPrefix(line, "event:") || strings.HasPrefix(line, "id:") || strings.HasPrefix(line, "retry:") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		var raw any
		if err := json.Unmarshal([]byte(data), &raw); err != nil {
			continue
		}
		res, err := extractJSONRPCResult(raw, requestID)
		if err == nil {
			if res != nil {
				return res, nil
			}
			continue
		}
		if jsonRPCResponseMatchesRequest(raw, requestID) {
			return nil, err
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return nil, fmt.Errorf("MCP SSE 未返回匹配的响应")
}

func jsonRPCResponseMatchesRequest(raw any, requestID int64) bool {
	if requestID <= 0 {
		return false
	}
	obj, ok := raw.(map[string]any)
	if !ok {
		return false
	}
	switch v := obj["id"].(type) {
	case float64:
		return int64(v) == requestID
	case int64:
		return v == requestID
	case int:
		return int64(v) == requestID
	default:
		return false
	}
}
