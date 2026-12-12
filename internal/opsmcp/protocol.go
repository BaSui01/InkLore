package opsmcp

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	// LatestProtocolVersion is the latest stable MCP specification supported by opsmcp.
	LatestProtocolVersion = "2026-07-28"
	// LegacyDefaultProtocolVersion is used when a legacy client omits MCP-Protocol-Version (< 2025-06-18).
	LegacyDefaultProtocolVersion = "2025-03-26"

	ServerName    = "inklore-ops-mcp"
	ServerVersion = "2.1.0"

	// JSON-RPC 2.0 standard error codes.
	errCodeParseError     = -32700
	errCodeInvalidRequest = -32600
	errCodeMethodNotFound = -32601
	errCodeInvalidParams  = -32602

	// Legacy MCP resource not found error code (2024-11-05 .. 2025-11-25; changed to -32602 in 2026-07-28).
	errCodeLegacyResourceNotFound = -32002

	// MCP 2026-07-28 reserved specification error codes (-32020 to -32099).
	errCodeHeaderMismatch          = -32020
	errCodeMissingClientCapability = -32021
	errCodeUnsupportedProtocol     = -32022

	// Reserved _meta keys in MCP 2026-07-28.
	metaKeyProtocolVersion    = "io.modelcontextprotocol/protocolVersion"
	metaKeyClientInfo         = "io.modelcontextprotocol/clientInfo"
	metaKeyClientCapabilities = "io.modelcontextprotocol/clientCapabilities"
	metaKeyServerInfo         = "io.modelcontextprotocol/serverInfo"
	metaKeyLogLevel           = "io.modelcontextprotocol/logLevel"
	metaKeySubscriptionID     = "io.modelcontextprotocol/subscriptionId"
	metaKeyProgressToken      = "progressToken"
	metaKeyTraceParent        = "traceparent"
	metaKeyTraceState         = "tracestate"
	metaKeyBaggage            = "baggage"

	base64SentinelPrefix = "=?base64?"
	base64SentinelSuffix = "?="
)

var supportedProtocolVersions = []string{
	"2026-07-28",
	"2025-11-25",
	"2025-06-18",
	"2025-03-26",
	"2024-11-05",
}

// SupportedProtocolVersions returns a copy of supported MCP protocol versions.
func SupportedProtocolVersions() []string {
	out := make([]string, len(supportedProtocolVersions))
	copy(out, supportedProtocolVersions)
	return out
}

func isSupportedProtocolVersion(v string) bool {
	return slices.Contains(supportedProtocolVersions, v)
}

func isModernProtocolVersion(v string) bool {
	return v == LatestProtocolVersion
}

func isLegacyProtocolVersion(v string) bool {
	return v != "" && v != LatestProtocolVersion && isSupportedProtocolVersion(v)
}

func supportsStructuredContent(v string) bool {
	return v == "" || v == "2026-07-28" || v == "2025-11-25" || v == "2025-06-18"
}

func supportsResultTypeAndCaching(v string) bool {
	return v == "" || v == LatestProtocolVersion
}

func resourceNotFoundCode(v string) int {
	if isLegacyProtocolVersion(v) {
		return errCodeLegacyResourceNotFound
	}
	return errCodeInvalidParams
}

type requestMeta struct {
	ProtocolVersion       string
	HasProtocolVersion    bool
	HasClientCapabilities bool
	ClientCapabilities    map[string]any
	LogLevel              string
	ProgressToken         any
	TraceParent           string
	TraceState            string
	Baggage               string
}

func parseRequestMeta(params json.RawMessage) requestMeta {
	if len(params) == 0 {
		return requestMeta{}
	}
	var envelope struct {
		Meta map[string]any `json:"_meta"`
	}
	if json.Unmarshal(params, &envelope) != nil || envelope.Meta == nil {
		return requestMeta{}
	}
	var out requestMeta
	if raw, ok := envelope.Meta[metaKeyProtocolVersion]; ok {
		if s, ok := raw.(string); ok {
			out.ProtocolVersion = strings.TrimSpace(s)
			out.HasProtocolVersion = out.ProtocolVersion != ""
		}
	}
	if raw, ok := envelope.Meta[metaKeyClientCapabilities]; ok {
		if caps, ok := raw.(map[string]any); ok {
			out.HasClientCapabilities = true
			out.ClientCapabilities = caps
		}
	}
	if s, ok := envelope.Meta[metaKeyLogLevel].(string); ok {
		out.LogLevel = strings.TrimSpace(s)
	}
	if pt, ok := envelope.Meta[metaKeyProgressToken]; ok {
		out.ProgressToken = pt
	}
	if s, ok := envelope.Meta[metaKeyTraceParent].(string); ok {
		out.TraceParent = strings.TrimSpace(s)
	}
	if s, ok := envelope.Meta[metaKeyTraceState].(string); ok {
		out.TraceState = strings.TrimSpace(s)
	}
	if s, ok := envelope.Meta[metaKeyBaggage].(string); ok {
		out.Baggage = strings.TrimSpace(s)
	}
	return out
}

func extractMetaProtocolVersion(params json.RawMessage) string {
	return parseRequestMeta(params).ProtocolVersion
}

func serverInfoPayload() map[string]any {
	return map[string]any{
		"name":    ServerName,
		"version": ServerVersion,
	}
}

func formatResultForProto(proto string, fields map[string]any) map[string]any {
	out := make(map[string]any, len(fields)+2)
	for k, v := range fields {
		out[k] = v
	}
	if supportsResultTypeAndCaching(proto) {
		out["resultType"] = "complete"
		if meta, ok := out["_meta"].(map[string]any); ok && meta != nil {
			if _, exists := meta[metaKeyServerInfo]; !exists {
				meta[metaKeyServerInfo] = serverInfoPayload()
			}
		} else {
			out["_meta"] = map[string]any{
				metaKeyServerInfo: serverInfoPayload(),
			}
		}
		return out
	}
	// Legacy protocol versions (<= 2025-11-25) do not define resultType, ttlMs, or cacheScope.
	delete(out, "resultType")
	delete(out, "ttlMs")
	delete(out, "cacheScope")
	return out
}

func wrapCompleteResult(fields map[string]any) map[string]any {
	return formatResultForProto(LatestProtocolVersion, fields)
}

// encodeMCPHeaderValue encodes a header value per MCP 2026-07-28 Streamable HTTP Value Encoding.
func encodeMCPHeaderValue(val string) string {
	if needsBase64HeaderEncoding(val) {
		return base64SentinelPrefix + base64.StdEncoding.EncodeToString([]byte(val)) + base64SentinelSuffix
	}
	return val
}

func needsBase64HeaderEncoding(val string) bool {
	if val == "" {
		return false
	}
	if strings.HasPrefix(val, base64SentinelPrefix) && strings.HasSuffix(val, base64SentinelSuffix) {
		return true
	}
	if strings.TrimSpace(val) != val {
		return true
	}
	for i := 0; i < len(val); i++ {
		b := val[i]
		if b != 0x09 && (b < 0x20 || b > 0x7E) {
			return true
		}
	}
	return false
}

// decodeMCPHeaderValue validates raw HTTP header characters and decodes =?base64?...?= sentinels.
func decodeMCPHeaderValue(raw string) (string, error) {
	for i := 0; i < len(raw); i++ {
		b := raw[i]
		if b != 0x09 && (b < 0x20 || b > 0x7E) {
			return "", fmt.Errorf("header value contains invalid character")
		}
	}
	if strings.HasPrefix(raw, base64SentinelPrefix) && strings.HasSuffix(raw, base64SentinelSuffix) {
		encoded := raw[len(base64SentinelPrefix) : len(raw)-len(base64SentinelSuffix)]
		decoded, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil || !utf8.Valid(decoded) {
			return "", fmt.Errorf("invalid base64 sentinel header value")
		}
		return string(decoded), nil
	}
	return raw, nil
}

type xMCPHeaderSpec struct {
	HeaderName string
	Path       []string
	PropType   string
}

// extractToolXMCPHeaders inspects a tool's inputSchema for statically reachable x-mcp-header annotations.
func extractToolXMCPHeaders(schema map[string]any) []xMCPHeaderSpec {
	var specs []xMCPHeaderSpec
	walkSchemaProperties(schema, nil, &specs)
	return specs
}

func walkSchemaProperties(node map[string]any, prefix []string, out *[]xMCPHeaderSpec) {
	if node == nil {
		return
	}
	props, ok := node["properties"].(map[string]any)
	if !ok {
		return
	}
	for key, rawChild := range props {
		child, ok := rawChild.(map[string]any)
		if !ok {
			continue
		}
		path := append(slices.Clone(prefix), key)
		if hdr, ok := child["x-mcp-header"].(string); ok && hdr != "" {
			propType, _ := child["type"].(string)
			*out = append(*out, xMCPHeaderSpec{
				HeaderName: "Mcp-Param-" + hdr,
				Path:       path,
				PropType:   propType,
			})
		}
		walkSchemaProperties(child, path, out)
	}
}

func lookupArgumentPath(args map[string]any, path []string) (any, bool) {
	var cur any = args
	for _, seg := range path {
		m, ok := cur.(map[string]any)
		if !ok || m == nil {
			return nil, false
		}
		val, exists := m[seg]
		if !exists || val == nil {
			return nil, false
		}
		cur = val
	}
	return cur, true
}

func matchXMCPHeaderValue(headerDecoded string, bodyVal any, propType string) bool {
	switch propType {
	case "boolean":
		b, ok := bodyVal.(bool)
		if !ok {
			return false
		}
		return headerDecoded == strconv.FormatBool(b)
	case "integer":
		f, ok := bodyVal.(float64)
		if !ok || math.Trunc(f) != f {
			return false
		}
		parsed, err := strconv.ParseFloat(headerDecoded, 64)
		if err != nil || math.Trunc(parsed) != parsed {
			return false
		}
		return parsed == f
	default:
		s, ok := bodyVal.(string)
		if !ok {
			return false
		}
		return headerDecoded == s
	}
}
