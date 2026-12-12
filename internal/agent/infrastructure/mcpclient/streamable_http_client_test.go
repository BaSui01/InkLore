package mcpclient

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"InkLore/internal/platform/httpguard"
)

type stubPublicResolver struct{}

func (stubPublicResolver) LookupIP(context.Context, string) ([]net.IP, error) {
	return []net.IP{net.IPv4(93, 184, 216, 34)}, nil
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func handlerRoundTripper(h http.Handler) http.RoundTripper {
	return roundTripFunc(func(req *http.Request) (*http.Response, error) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Result(), nil
	})
}

func TestStreamableHTTPClient_Modern2026Flow(t *testing.T) {
	var seenMethods []string
	var seenHeaders []string

	mux := http.NewServeMux()
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("MCP-Protocol-Version") != ModernProtocolVersion {
			http.Error(w, "missing 2026 header", http.StatusBadRequest)
			return
		}
		body, _ := io.ReadAll(r.Body)
		var req struct {
			ID     any            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		seenMethods = append(seenMethods, req.Method)
		seenHeaders = append(seenHeaders, r.Header.Get("Mcp-Method")+"|"+r.Header.Get("Mcp-Name"))

		var res any
		switch req.Method {
		case "server/discover":
			res = map[string]any{
				"supportedVersions": []string{ModernProtocolVersion, LegacyProtocolVersion},
				"capabilities": map[string]any{
					"tools":     map[string]any{},
					"resources": map[string]any{},
				},
				"_meta": map[string]any{
					"io.modelcontextprotocol/serverInfo": map[string]any{"name": "mock-mcp", "version": "2.0"},
				},
			}
		case "tools/list":
			res = map[string]any{
				"tools": []map[string]any{{
					"name":        "search_lore",
					"title":       "Search Lore",
					"description": "Search lore entries",
					"inputSchema": map[string]any{"type": "object", "properties": map[string]any{"q": map[string]any{"type": "string"}}},
				}},
			}
		case "tools/call":
			name, _ := req.Params["name"].(string)
			if name == "failing_tool" {
				res = map[string]any{
					"content": []map[string]any{{"type": "text", "text": "upstream validation failed"}},
					"isError": true,
				}
			} else {
				res = map[string]any{
					"content":           []map[string]any{{"type": "text", "text": "ok"}},
					"structuredContent": map[string]any{"hits": 3, "query": "dragon"},
					"isError":           false,
				}
			}
		case "resources/list":
			res = map[string]any{
				"resources": []map[string]any{{"uri": "inklore://world/map", "name": "world-map", "mimeType": "application/json"}},
			}
		case "resources/read":
			res = map[string]any{
				"contents": []map[string]any{{"uri": "inklore://world/map", "mimeType": "application/json", "text": `{"regions":5}`}},
			}
		default:
			http.Error(w, "unknown method", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0",
			"id":      req.ID,
			"result":  res,
		})
	})

	client := NewStreamableHTTPClientWithPolicy("https://mcp.example.com/mcp", "Bearer test-secret", httpguard.Policy{
		Timeout:  5 * time.Second,
		Resolver: stubPublicResolver{},
	})
	client.SetTransport(handlerRoundTripper(mux))

	ctx := context.Background()
	info, err := client.Discover(ctx)
	if err != nil {
		t.Fatalf("Discover failed: %v", err)
	}
	if info.Era != "modern" || info.ProtocolVersion != ModernProtocolVersion {
		t.Fatalf("unexpected DiscoverInfo: %+v", info)
	}

	toolsRaw, err := client.ListTools(ctx)
	if err != nil {
		t.Fatalf("ListTools failed: %v", err)
	}
	toolsMap, _ := toolsRaw.(map[string]any)
	toolsSlice, _ := toolsMap["tools"].([]any)
	if len(toolsSlice) != 1 {
		t.Fatalf("expected 1 tool, got %#v", toolsRaw)
	}

	out, err := client.CallTool(ctx, "search_lore", map[string]any{"q": "dragon"})
	if err != nil {
		t.Fatalf("CallTool failed: %v", err)
	}
	m, ok := out.(map[string]any)
	if !ok || m["hits"] != float64(3) {
		t.Fatalf("expected structuredContent payload, got %#v", out)
	}

	if _, err := client.CallTool(ctx, "failing_tool", map[string]any{}); err == nil || !strings.Contains(err.Error(), "upstream validation failed") {
		t.Fatalf("expected isError failure to return error, got %v", err)
	}

	resourcesRaw, err := client.ListResources(ctx)
	if err != nil {
		t.Fatalf("ListResources failed: %v", err)
	}
	resMap, _ := resourcesRaw.(map[string]any)
	resSlice, _ := resMap["resources"].([]any)
	if len(resSlice) != 1 {
		t.Fatalf("expected 1 resource, got %#v", resourcesRaw)
	}

	contentsRaw, err := client.ReadResource(ctx, "inklore://world/map")
	if err != nil {
		t.Fatalf("ReadResource failed: %v", err)
	}
	cMap, _ := contentsRaw.(map[string]any)
	cSlice, _ := cMap["contents"].([]any)
	if len(cSlice) != 1 {
		t.Fatalf("expected 1 content item, got %#v", contentsRaw)
	}

	joined := strings.Join(seenHeaders, ",")
	if !strings.Contains(joined, "server/discover|") || !strings.Contains(joined, "tools/call|search_lore") {
		t.Fatalf("expected Mcp-Method/Mcp-Name headers, got %v", seenHeaders)
	}
}

func TestStreamableHTTPClient_LegacyFallback(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			ID     any            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.Unmarshal(body, &req)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Mcp-Session-Id", "sess-legacy-1")
		switch req.Method {
		case "server/discover":
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"error":   map[string]any{"code": -32601, "message": "method not found"},
			})
		case "initialize":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"protocolVersion": LegacyProtocolVersion,
					"capabilities":    map[string]any{"tools": map[string]any{}},
					"serverInfo":      map[string]any{"name": "legacy-mcp", "version": "1.0"},
				},
			})
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/list":
			if r.Header.Get("Mcp-Session-Id") != "sess-legacy-1" {
				http.Error(w, "missing session", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"tools": []map[string]any{{"name": "legacy_tool", "inputSchema": map[string]any{"type": "object"}}},
				},
			})
		}
	})

	client := NewStreamableHTTPClientWithPolicy("https://legacy-mcp.example.com/mcp", "", httpguard.Policy{
		Timeout:  5 * time.Second,
		Resolver: stubPublicResolver{},
	})
	client.SetTransport(handlerRoundTripper(mux))

	info, err := client.Discover(context.Background())
	if err != nil {
		t.Fatalf("legacy Discover failed: %v", err)
	}
	if info.Era != "legacy" || info.ProtocolVersion != LegacyProtocolVersion {
		t.Fatalf("expected legacy DiscoverInfo, got %+v", info)
	}
	toolsRaw, err := client.ListTools(context.Background())
	if err != nil {
		t.Fatalf("legacy ListTools failed: %v", err)
	}
	toolsMap, _ := toolsRaw.(map[string]any)
	toolsSlice, _ := toolsMap["tools"].([]any)
	if len(toolsSlice) != 1 {
		t.Fatalf("expected 1 legacy tool, got %#v", toolsRaw)
	}
}
