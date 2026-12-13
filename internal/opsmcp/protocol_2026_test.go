package opsmcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func modernMetaJSON(extra string) string {
	if extra != "" {
		extra = "," + extra
	}
	return `"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"test-client","version":"1.0.0"}` + extra + `}`
}

func doModernHTTP(t *testing.T, tr *HTTPTransport, method, mcpMethod, mcpName, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", "2026-07-28")
	if mcpMethod != "" {
		req.Header.Set("Mcp-Method", mcpMethod)
	}
	if mcpName != "" {
		req.Header.Set("Mcp-Name", mcpName)
	}
	rec := httptest.NewRecorder()
	tr.HandleStreamable(rec, req)
	return rec
}

func TestMCP2026StatelessCompliance(t *testing.T) {
	srv, err := NewServer("http://127.0.0.1:29080", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv, WithAllowedOrigins("https://admin.inklore.local"))

	// 1. Origin validation -> 403 Forbidden for untrusted Origin, 200 OK for allowed Origin.
	badOriginReq := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{`+modernMetaJSON("")+`}}`))
	badOriginReq.Header.Set("Origin", "https://evil.example")
	badOriginRec := httptest.NewRecorder()
	tr.HandleStreamable(badOriginRec, badOriginReq)
	if badOriginRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted Origin, got %d", badOriginRec.Code)
	}

	okOriginReq := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{`+modernMetaJSON("")+`}}`))
	okOriginReq.Header.Set("Origin", "https://admin.inklore.local")
	okOriginReq.Header.Set("MCP-Protocol-Version", "2026-07-28")
	okOriginReq.Header.Set("Mcp-Method", "server/discover")
	okOriginRec := httptest.NewRecorder()
	tr.HandleStreamable(okOriginRec, okOriginReq)
	if okOriginRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for allowed Origin, got %d: %s", okOriginRec.Code, okOriginRec.Body.String())
	}

	// 2. Unsupported protocol version -> 400 + -32022 + supported list.
	unsupReq := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":2,"method":"server/discover"}`))
	unsupReq.Header.Set("MCP-Protocol-Version", "1900-01-01")
	unsupRec := httptest.NewRecorder()
	tr.HandleStreamable(unsupRec, unsupReq)
	if unsupRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsupported version, got %d", unsupRec.Code)
	}
	var unsupBody rpcResponse
	if err := json.Unmarshal(unsupRec.Body.Bytes(), &unsupBody); err != nil {
		t.Fatal(err)
	}
	if unsupBody.Error == nil || unsupBody.Error.Code != -32022 {
		t.Fatalf("expected -32022 UnsupportedProtocolVersion, got %+v", unsupBody.Error)
	}

	// 3. Missing _meta.clientCapabilities -> 400 + -32602.
	noCaps := doModernHTTP(t, tr, http.MethodPost, "tools/list", "", `{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}`)
	if noCaps.Code != http.StatusBadRequest || !strings.Contains(noCaps.Body.String(), "-32602") {
		t.Fatalf("expected 400 -32602 when clientCapabilities missing, got %d %s", noCaps.Code, noCaps.Body.String())
	}

	// 4. Missing Mcp-Method / Mcp-Name -> 400 + -32020 HeaderMismatch.
	noMethod := doModernHTTP(t, tr, http.MethodPost, "", "", `{"jsonrpc":"2.0","id":4,"method":"tools/list","params":{`+modernMetaJSON("")+`}}`)
	if noMethod.Code != http.StatusBadRequest || !strings.Contains(noMethod.Body.String(), "-32020") {
		t.Fatalf("expected 400 -32020 for missing Mcp-Method, got %d %s", noMethod.Code, noMethod.Body.String())
	}
	noName := doModernHTTP(t, tr, http.MethodPost, "tools/call", "", `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"ops_health",`+modernMetaJSON("")+`}}`)
	if noName.Code != http.StatusBadRequest || !strings.Contains(noName.Body.String(), "-32020") {
		t.Fatalf("expected 400 -32020 for missing Mcp-Name, got %d %s", noName.Code, noName.Body.String())
	}

	// 5. Base64 sentinel Mcp-Name decoding for resources/read with non-ASCII / URI characters.
	uri := "inklore://ops/routes"
	b64Name := encodeMCPHeaderValue("=?base64?test?=")
	if !strings.HasPrefix(b64Name, base64SentinelPrefix) || !strings.HasSuffix(b64Name, base64SentinelSuffix) {
		t.Fatalf("expected sentinel encoding, got %q", b64Name)
	}
	if dec, err := decodeMCPHeaderValue(b64Name); err != nil || dec != "=?base64?test?=" {
		t.Fatalf("sentinel roundtrip failed: %q err=%v", dec, err)
	}
	readRec := doModernHTTP(t, tr, http.MethodPost, "resources/read", encodeMCPHeaderValue(uri+" "), `{"jsonrpc":"2.0","id":6,"method":"resources/read","params":{"uri":"`+uri+`",`+modernMetaJSON("")+`}}`)
	if readRec.Code != http.StatusBadRequest || !strings.Contains(readRec.Body.String(), "-32020") {
		t.Fatalf("expected HeaderMismatch on mismatched Mcp-Name, got %d %s", readRec.Code, readRec.Body.String())
	}

	// 6. GET and DELETE with MCP-Protocol-Version: 2026-07-28 -> 405 Method Not Allowed.
	for _, m := range []string{http.MethodGet, http.MethodDelete} {
		rec := doModernHTTP(t, tr, m, "", "", "")
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s on 2026-07-28 returned %d, want 405", m, rec.Code)
		}
	}

	// 7. Unknown RPC method (and removed ping/logging/setLevel) -> 404 Not Found with -32601.
	for _, m := range []string{"ping", "logging/setLevel", "unknown/method"} {
		rec := doModernHTTP(t, tr, http.MethodPost, m, "", `{"jsonrpc":"2.0","id":7,"method":"`+m+`","params":{`+modernMetaJSON("")+`}}`)
		if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "-32601") {
			t.Fatalf("%s on 2026-07-28 returned %d %s, want 404 -32601", m, rec.Code, rec.Body.String())
		}
	}

	// 8. tools/list has resultType=complete, ttlMs, cacheScope, and serverInfo in _meta.
	listRec := doModernHTTP(t, tr, http.MethodPost, "tools/list", "", `{"jsonrpc":"2.0","id":8,"method":"tools/list","params":{`+modernMetaJSON("")+`}}`)
	if listRec.Code != http.StatusOK {
		t.Fatalf("tools/list failed: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Result struct {
			ResultType string         `json:"resultType"`
			TTLMs      int            `json:"ttlMs"`
			CacheScope string         `json:"cacheScope"`
			Meta       map[string]any `json:"_meta"`
			Tools      []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if listResp.Result.ResultType != "complete" || listResp.Result.CacheScope != "public" || listResp.Result.TTLMs <= 0 {
		t.Fatalf("unexpected tools/list result metadata: %+v", listResp.Result)
	}
	if _, ok := listResp.Result.Meta[metaKeyServerInfo]; !ok {
		t.Fatalf("missing serverInfo in _meta: %+v", listResp.Result.Meta)
	}
	// Verify deterministic sorted order.
	for i := 1; i < len(listResp.Result.Tools); i++ {
		if listResp.Result.Tools[i-1].Name >= listResp.Result.Tools[i].Name {
			t.Fatalf("tools/list not sorted deterministically: %+v", listResp.Result.Tools)
		}
	}
}

func TestOpsResourcesPromptsAndRouteSync(t *testing.T) {
	var seenTraceparent string
	var seenPaths []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.Method+" "+r.URL.Path)
		if tp := r.Header.Get("traceparent"); tp != "" {
			seenTraceparent = tp
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":"ok","data":{"status":"healthy","path":"` + r.URL.Path + `"}}`))
	}))
	defer api.Close()

	srv, err := NewServer(api.URL, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	// 1. resources/list & resources/templates/list & resources/read
	resList := doModernHTTP(t, tr, http.MethodPost, "resources/list", "", `{"jsonrpc":"2.0","id":"r1","method":"resources/list","params":{`+modernMetaJSON("")+`}}`)
	if resList.Code != http.StatusOK || !strings.Contains(resList.Body.String(), "inklore://ops/config/overview") {
		t.Fatalf("resources/list unexpected: %d %s", resList.Code, resList.Body.String())
	}
	tmplList := doModernHTTP(t, tr, http.MethodPost, "resources/templates/list", "", `{"jsonrpc":"2.0","id":"r2","method":"resources/templates/list","params":{`+modernMetaJSON("")+`}}`)
	if tmplList.Code != http.StatusOK || !strings.Contains(tmplList.Body.String(), "inklore://ops/resources/{resource}") {
		t.Fatalf("resources/templates/list unexpected: %d %s", tmplList.Code, tmplList.Body.String())
	}
	readRoutes := doModernHTTP(t, tr, http.MethodPost, "resources/read", "inklore://ops/routes", `{"jsonrpc":"2.0","id":"r3","method":"resources/read","params":{"uri":"inklore://ops/routes",`+modernMetaJSON("")+`}}`)
	if readRoutes.Code != http.StatusOK || !strings.Contains(readRoutes.Body.String(), "/v1/llm/task-policies") {
		t.Fatalf("resources/read routes unexpected: %d %s", readRoutes.Code, readRoutes.Body.String())
	}
	// Missing resource URI -> -32602 (per 2026-07-28 changelog).
	readMissing := doModernHTTP(t, tr, http.MethodPost, "resources/read", "inklore://ops/unknown", `{"jsonrpc":"2.0","id":"r4","method":"resources/read","params":{"uri":"inklore://ops/unknown",`+modernMetaJSON("")+`}}`)
	if readMissing.Code != http.StatusBadRequest || !strings.Contains(readMissing.Body.String(), "-32602") {
		t.Fatalf("expected 400 -32602 for missing resource, got %d %s", readMissing.Code, readMissing.Body.String())
	}

	// 2. prompts/list & prompts/get
	pList := doModernHTTP(t, tr, http.MethodPost, "prompts/list", "", `{"jsonrpc":"2.0","id":"p1","method":"prompts/list","params":{`+modernMetaJSON("")+`}}`)
	if pList.Code != http.StatusOK || !strings.Contains(pList.Body.String(), "ops_configure_llm_pipeline") {
		t.Fatalf("prompts/list unexpected: %d %s", pList.Code, pList.Body.String())
	}
	pGet := doModernHTTP(t, tr, http.MethodPost, "prompts/get", "ops_configure_llm_pipeline", `{"jsonrpc":"2.0","id":"p2","method":"prompts/get","params":{"name":"ops_configure_llm_pipeline","arguments":{"protocol":"openai"},`+modernMetaJSON("")+`}}`)
	if pGet.Code != http.StatusOK || !strings.Contains(pGet.Body.String(), "/v1/llm/task-policies") {
		t.Fatalf("prompts/get unexpected: %d %s", pGet.Code, pGet.Body.String())
	}

	// 3. Verify llm_policies -> /v1/llm/task-policies, wallet_transactions, ops_config_snapshot, traceparent propagation, and structuredContent.
	trace := `"traceparent":"00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01"`
	callPolicy := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_crud", `{"jsonrpc":"2.0","id":"t1","method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_policies","action":"list"},`+modernMetaJSON(trace)+`}}`)
	if callPolicy.Code != http.StatusOK || !strings.Contains(callPolicy.Body.String(), `"structuredContent"`) || !strings.Contains(callPolicy.Body.String(), `"resultType":"complete"`) {
		t.Fatalf("admin_crud llm_policies failed: %d %s", callPolicy.Code, callPolicy.Body.String())
	}
	if seenTraceparent != "00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01" {
		t.Fatalf("traceparent not propagated to backend, got %q", seenTraceparent)
	}

	callTx := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_action", `{"jsonrpc":"2.0","id":"t2","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"wallet_transactions","id":"user-123"},`+modernMetaJSON("")+`}}`)
	if callTx.Code != http.StatusOK {
		t.Fatalf("wallet_transactions failed: %d %s", callTx.Code, callTx.Body.String())
	}

	callSnap := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_action", `{"jsonrpc":"2.0","id":"t3","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"ops_config_snapshot"},`+modernMetaJSON("")+`}}`)
	if callSnap.Code != http.StatusOK {
		t.Fatalf("ops_config_snapshot failed: %d %s", callSnap.Code, callSnap.Body.String())
	}

	joined := strings.Join(seenPaths, "\n")
	for _, want := range []string{
		"GET /v1/llm/task-policies",
		"GET /v1/llm/wallets/user-123/transactions",
		"GET /v1/platform/secret-references",
		"GET /v1/agents/mcp-servers",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected backend call %q in:\n%s", want, joined)
		}
	}

	// 4. Unknown tool -> JSON-RPC -32602 error.
	unk := doModernHTTP(t, tr, http.MethodPost, "tools/call", "nope_tool", `{"jsonrpc":"2.0","id":"t4","method":"tools/call","params":{"name":"nope_tool","arguments":{},`+modernMetaJSON("")+`}}`)
	if unk.Code != http.StatusBadRequest || !strings.Contains(unk.Body.String(), "-32602") {
		t.Fatalf("expected 400 -32602 for unknown tool, got %d %s", unk.Code, unk.Body.String())
	}
}

func TestSubscriptionsListenHTTPAndStdioCancel(t *testing.T) {
	srv, err := NewServer("http://127.0.0.1:29080", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	// 1. Streamable HTTP POST subscriptions/listen
	mux := http.NewServeMux()
	mux.HandleFunc("/mcp", tr.HandleStreamable)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	subBody := `{"jsonrpc":"2.0","id":"sub-1","method":"subscriptions/listen","params":{"notifications":{"toolsListChanged":true},` + modernMetaJSON("") + `}}`
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, ts.URL+"/mcp", strings.NewReader(subBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", "2026-07-28")
	req.Header.Set("Mcp-Method", "subscriptions/listen")
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") || resp.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("unexpected subscriptions/listen headers: status=%d headers=%v", resp.StatusCode, resp.Header)
	}
	reader := bufio.NewReader(resp.Body)
	evLine, _ := reader.ReadString('\n')
	dataLine, _ := reader.ReadString('\n')
	if !strings.Contains(evLine, "event: message") || !strings.Contains(dataLine, "notifications/subscriptions/acknowledged") || !strings.Contains(dataLine, "sub-1") {
		t.Fatalf("unexpected ack SSE: %q %q", evLine, dataLine)
	}
	cancel()

	// 2. stdio cancellation for slow backend call via notifications/cancelled
	slowStarted := make(chan struct{})
	slowCancelled := make(chan struct{})
	slowAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(slowStarted)
		<-r.Context().Done()
		close(slowCancelled)
	}))
	defer slowAPI.Close()

	stdioSrv, err := NewServer(slowAPI.URL, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pr, pw := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- stdioSrv.ServeStdio(context.Background(), pr, &out)
	}()

	_, _ = pw.Write([]byte(`{"jsonrpc":"2.0","id":"c1","method":"tools/call","params":{"name":"ops_health","arguments":{},` + modernMetaJSON("") + `}}` + "\n"))
	<-slowStarted
	_, _ = pw.Write([]byte(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"c1"}}` + "\n"))
	select {
	case <-slowCancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("expected slow API request to be cancelled via notifications/cancelled")
	}
	_ = pw.Close()
	if err := <-done; err != nil {
		t.Fatalf("ServeStdio returned error: %v", err)
	}
}

func TestXMCPHeaderValidation(t *testing.T) {
	schema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"region": map[string]any{
				"type":         "string",
				"x-mcp-header": "Region",
			},
			"count": map[string]any{
				"type":         "integer",
				"x-mcp-header": "Count",
			},
		},
	}
	specs := extractToolXMCPHeaders(schema)
	if len(specs) != 2 {
		t.Fatalf("expected 2 x-mcp-header specs, got %d", len(specs))
	}
	if !matchXMCPHeaderValue("42", float64(42), "integer") {
		t.Fatal("expected numeric integer match")
	}
	if matchXMCPHeaderValue("43", float64(42), "integer") {
		t.Fatal("expected numeric integer mismatch")
	}
}

func TestLegacyProtocolsAndDualEraCapabilities(t *testing.T) {
	srv, err := NewServer("http://127.0.0.1:29080", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	// 1. Legacy 2024-11-05 initialize -> session tracking -> ping / subscribe / completion / resource not found (-32002)
	initReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}`))
	initRec := httptest.NewRecorder()
	tr.HandleStreamable(initRec, initReq)
	if initRec.Code != http.StatusOK {
		t.Fatalf("legacy initialize failed: %d %s", initRec.Code, initRec.Body.String())
	}
	sid := initRec.Header().Get("Mcp-Session-Id")
	if sid == "" {
		t.Fatal("expected Mcp-Session-Id for legacy initialize")
	}
	if strings.Contains(initRec.Body.String(), "resultType") {
		t.Fatalf("legacy 2024-11-05 initialize must not include 2026 resultType: %s", initRec.Body.String())
	}

	// Follow-up legacy POST with Mcp-Session-Id and NO MCP-Protocol-Version header.
	postLegacy := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(body))
		r.Header.Set("Mcp-Session-Id", sid)
		rec := httptest.NewRecorder()
		tr.HandleStreamable(rec, r)
		return rec
	}
	for _, m := range []string{
		`{"jsonrpc":"2.0","id":2,"method":"ping"}`,
		`{"jsonrpc":"2.0","id":3,"method":"logging/setLevel","params":{"level":"info"}}`,
		`{"jsonrpc":"2.0","id":4,"method":"resources/subscribe","params":{"uri":"inklore://ops/health"}}`,
		`{"jsonrpc":"2.0","id":5,"method":"resources/unsubscribe","params":{"uri":"inklore://ops/health"}}`,
	} {
		rec := postLegacy(m)
		if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"error"`) {
			t.Fatalf("legacy method %s failed: %d %s", m, rec.Code, rec.Body.String())
		}
	}

	// Legacy 2024-11-05 tools/list omits outputSchema and ttlMs; tools/call omits structuredContent.
	legacyTools := postLegacy(`{"jsonrpc":"2.0","id":6,"method":"tools/list"}`)
	if strings.Contains(legacyTools.Body.String(), "outputSchema") || strings.Contains(legacyTools.Body.String(), "ttlMs") {
		t.Fatalf("2024-11-05 tools/list must omit outputSchema/ttlMs: %s", legacyTools.Body.String())
	}
	legacyCall := postLegacy(`{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"ops_login","arguments":{"bearer_token":"tok-1"}}}`)
	if strings.Contains(legacyCall.Body.String(), "structuredContent") || strings.Contains(legacyCall.Body.String(), "resultType") {
		t.Fatalf("2024-11-05 tools/call must omit structuredContent/resultType: %s", legacyCall.Body.String())
	}

	// Legacy resources/read missing URI -> -32002
	legacyMissing := postLegacy(`{"jsonrpc":"2.0","id":8,"method":"resources/read","params":{"uri":"inklore://ops/nope"}}`)
	if !strings.Contains(legacyMissing.Body.String(), "-32002") {
		t.Fatalf("expected legacy resource not found code -32002, got %s", legacyMissing.Body.String())
	}

	// completion/complete works across both legacy & 2026-07-28.
	compRec := doModernHTTP(t, tr, http.MethodPost, "completion/complete", "", `{"jsonrpc":"2.0","id":9,"method":"completion/complete","params":{"ref":{"type":"ref/prompt","name":"ops_configure_llm_pipeline"},"argument":{"name":"protocol","value":"op"},`+modernMetaJSON("")+`}}`)
	if compRec.Code != http.StatusOK || !strings.Contains(compRec.Body.String(), `"openai"`) {
		t.Fatalf("completion/complete failed: %d %s", compRec.Code, compRec.Body.String())
	}

	// Dual-era stdio: legacy initialize -> legacy ping without _meta + modern 2026-07-28 request on same stream.
	pr, pw := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- srv.ServeStdio(context.Background(), pr, &out)
	}()
	_, _ = pw.Write([]byte(`{"jsonrpc":"2.0","id":"s1","method":"initialize","params":{"protocolVersion":"2025-03-26"}}` + "\n"))
	_, _ = pw.Write([]byte(`{"jsonrpc":"2.0","id":"s2","method":"ping"}` + "\n"))
	_, _ = pw.Write([]byte(`{"jsonrpc":"2.0","id":"s3","method":"server/discover","params":{` + modernMetaJSON("") + `}}` + "\n"))
	_ = pw.Close()
	if err := <-done; err != nil {
		t.Fatalf("ServeStdio failed: %v", err)
	}
	stdioOut := out.String()
	if !strings.Contains(stdioOut, `"id":"s2","result":{}`) || !strings.Contains(stdioOut, `"id":"s3","result":{`) || !strings.Contains(stdioOut, `"resultType":"complete"`) {
		t.Fatalf("dual-era stdio output unexpected: %s", stdioOut)
	}
}

func TestContextSavingAndCompositeOpsTools(t *testing.T) {
	var seenQueries []string
	longBlob := strings.Repeat("x", 600)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenQueries = append(seenQueries, r.Method+" "+r.URL.RequestURI())
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/llm/models":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"items":[
				{"id":"m1","name":"gpt-5","protocol":"openai","enabled":true,"description":"` + longBlob + `","empty":"","config":{"a":1,"b":2,"c":3,"d":4,"e":5}},
				{"id":"m2","name":"claude-4","protocol":"anthropic","enabled":true,"description":"ok"},
				{"id":"m3","name":"gemini-3","protocol":"gemini","enabled":false,"description":"ok"}
			],"has_more":true,"next_cursor":"cur-2"}}`))
		case "/v1/platform/logs":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"items":[
				{"id":"log-1","source":"project","level":"ERROR","domain":"llm","operation":"POST /v1/llm/chat","error_code":"llm.upstream_failed","status":502,"trace_id":"0123456789abcdef0123456789abcdef"},
				{"id":"aud-1","source":"audit","level":"WARN","domain":"platform","action":"platform.opsmcp_tool_called","outcome":"denied","trace_id":"0123456789abcdef0123456789abcdef"}
			],"has_more":false}}`))
		case "/v1/platform/status":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"state":"degraded","queue":{"queued":5,"leased":1,"failed":2,"oldest_wait_seconds":75},"outbox":{"pending":1,"dead_letter":1}}}`))
		case "/v1/platform/metrics":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"uptime_seconds":12.5,"goroutines":42,"heap_alloc_mb":24.1,"gc_cycles":3}}`))
		case "/v1/llm/routes/breakers":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"items":[{"Channel":"ch-main","Keys":2,"OpenKeys":1,"TripsTotal":3}]}}`))
		case "/v1/agents/audit/runs":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"items":[{"id":"run-1","status":"failed","task_kind":"chapter_draft","error_code":"agent.timeout"}]}}`))
		case "/v1/agents/tools":
			_, _ = w.Write([]byte(`{"code":"ok","data":{"items":[{"id":"tl-1","tool_key":"web_search","enabled":true,"execution_status":"not_bound"}]}}`))
		default:
			_, _ = w.Write([]byte(`{"code":"ok","data":{"ok":true,"path":"` + r.URL.Path + `"}}`))
		}
	}))
	defer api.Close()

	srv, err := NewServer(api.URL, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	// 1. admin_crud list with fields + max_items + compact
	crudRec := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_crud", `{"jsonrpc":"2.0","id":"c1","method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_models","action":"list","fields":["id","name"],"max_items":2},`+modernMetaJSON("")+`}}`)
	if crudRec.Code != http.StatusOK {
		t.Fatalf("admin_crud list failed: %d %s", crudRec.Code, crudRec.Body.String())
	}
	bodyStr := crudRec.Body.String()
	if strings.Contains(bodyStr, "claude-4") == false || strings.Contains(bodyStr, "gemini-3") || !strings.Contains(bodyStr, `"truncated_items":1`) || strings.Contains(bodyStr, longBlob) {
		t.Fatalf("expected fields projection and max_items=2 cap, got: %s", bodyStr)
	}

	// 2. admin_crud list default compact strips empty fields and truncates long descriptions & heavy config
	compactRec := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_crud", `{"jsonrpc":"2.0","id":"c2","method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_models","action":"list"},`+modernMetaJSON("")+`}}`)
	if strings.Contains(compactRec.Body.String(), longBlob) || strings.Contains(compactRec.Body.String(), `"empty":""`) || !strings.Contains(compactRec.Body.String(), `"{5 keys}"`) {
		t.Fatalf("expected compact truncation of heavy config/empty/long strings, got: %s", compactRec.Body.String())
	}

	// 3. max_chars safety cap returns valid JSON truncation notice
	capRec := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_crud", `{"jsonrpc":"2.0","id":"c3","method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_models","action":"list","compact":false,"max_chars":350},`+modernMetaJSON("")+`}}`)
	if !strings.Contains(capRec.Body.String(), `"truncated":true`) {
		t.Fatalf("expected max_chars truncation notice, got: %s", capRec.Body.String())
	}

	// 4. ops_logs sends valid source/domain/operation/search params to /v1/platform/logs (never invalid 'path'!)
	logsRec := doModernHTTP(t, tr, http.MethodPost, "tools/call", "ops_logs", `{"jsonrpc":"2.0","id":"l1","method":"tools/call","params":{"name":"ops_logs","arguments":{"kind":"project","level":"ERROR","domain":"llm","operation":"chat","path":"fallback-q"},`+modernMetaJSON("")+`}}`)
	if logsRec.Code != http.StatusOK {
		t.Fatalf("ops_logs failed: %d %s", logsRec.Code, logsRec.Body.String())
	}

	// 5. Composite diagnostics: llm_channel_diagnose, agent_run_inspect, wallet_overview, service_diagnose, trace_diagnose, agent_stalled_inspect
	for _, payload := range []string{
		`{"jsonrpc":"2.0","id":"d1","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"llm_channel_diagnose","id":"ch-1","body":{"channel_id":"ch-1"}},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"d2","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"agent_run_inspect","id":"run-1","query":{"limit":10,"cursor":"cur-2"}},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"d3","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"wallet_overview","id":"usr-1"},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"d4","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"service_diagnose"},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"d5","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"trace_diagnose","trace_id":"0123456789abcdef0123456789abcdef"},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"d6","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"agent_stalled_inspect"},` + modernMetaJSON("") + `}}`,
	} {
		rec := doModernHTTP(t, tr, http.MethodPost, "tools/call", "admin_action", payload)
		if rec.Code != http.StatusOK {
			t.Fatalf("composite op failed: %d %s", rec.Code, rec.Body.String())
		}
		if strings.Contains(payload, "service_diagnose") && (!strings.Contains(rec.Body.String(), "degraded") || !strings.Contains(rec.Body.String(), "ch-main")) {
			t.Fatalf("expected service_diagnose degraded alerts and open breaker summary, got: %s", rec.Body.String())
		}
	}

	joinedQ := strings.Join(seenQueries, "\n")
	for _, want := range []string{
		"GET /v1/platform/logs?",
		"source=project",
		"domain=llm",
		"operation=chat",
		"search=fallback-q",
		"GET /v1/platform/metrics",
		"trace_id=0123456789abcdef0123456789abcdef",
		"GET /v1/llm/channels/ch-1",
		"POST /v1/llm/channels/test",
		"GET /v1/agents/audit/runs/run-1",
		"GET /v1/agents/audit/runs/run-1/detail?cursor=cur-2&limit=10",
		"GET /v1/llm/wallets/usr-1/transactions?limit=10",
	} {
		if !strings.Contains(joinedQ, want) {
			t.Fatalf("expected query %q in:\n%s", want, joinedQ)
		}
	}
	if strings.Contains(joinedQ, "/v1/agents/runs/run-1/artifacts") {
		t.Fatal("admin inspection must not request creator artifact content")
	}
	if strings.Contains(joinedQ, "&path=") || strings.Contains(joinedQ, "?path=") {
		t.Fatalf("ops_logs must never send invalid 'path' query param: %s", joinedQ)
	}
}

func TestReadOnlyAuditAndRoutingHeaders(t *testing.T) {
	var seenCalls []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenCalls = append(seenCalls, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"items":[]}`))
	}))
	defer api.Close()

	var auditEvents []OpsAuditEvent
	srv, err := NewServerWithOptions(api.URL, t.TempDir(),
		WithRoutingHeaders(true),
		WithAuditHook(func(_ context.Context, ev OpsAuditEvent) {
			auditEvents = append(auditEvents, ev)
		}),
	)
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	// 1. tools/list reflects x-mcp-header annotations when WithRoutingHeaders(true).
	listRec := doModernHTTP(t, tr, http.MethodPost, "tools/list", "", `{"jsonrpc":"2.0","id":"l1","method":"tools/list","params":{`+modernMetaJSON("")+`}}`)
	if listRec.Code != http.StatusOK || !strings.Contains(listRec.Body.String(), `"x-mcp-header":"Resource"`) {
		t.Fatalf("expected x-mcp-header annotations in tools/list, got %d %s", listRec.Code, listRec.Body.String())
	}

	// 2. Synced backend operations + matching Mcp-Param-* routing headers succeed.
	reqBody := `{"jsonrpc":"2.0","id":"s1","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"llm_route_simulate","body":{"task_key":"chapter_draft"}},` + modernMetaJSON("") + `}}`
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("MCP-Protocol-Version", LatestProtocolVersion)
	req.Header.Set("Mcp-Method", "tools/call")
	req.Header.Set("Mcp-Name", "admin_action")
	req.Header.Set("Mcp-Param-Operation", "llm_route_simulate")
	rec := httptest.NewRecorder()
	tr.HandleStreamable(rec, req)
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"isError":true`) {
		t.Fatalf("expected llm_route_simulate with valid Mcp-Param-Operation to succeed, got %d %s", rec.Code, rec.Body.String())
	}

	// 3. Mismatched Mcp-Param-Operation header is rejected with -32020 HeaderMismatch.
	reqBad := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(reqBody))
	reqBad.Header.Set("Content-Type", "application/json")
	reqBad.Header.Set("Accept", "application/json")
	reqBad.Header.Set("MCP-Protocol-Version", LatestProtocolVersion)
	reqBad.Header.Set("Mcp-Method", "tools/call")
	reqBad.Header.Set("Mcp-Name", "admin_action")
	reqBad.Header.Set("Mcp-Param-Operation", "wrong_op")
	recBad := httptest.NewRecorder()
	tr.HandleStreamable(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest || !strings.Contains(recBad.Body.String(), "-32020") {
		t.Fatalf("expected 400 -32020 on Mcp-Param-Operation mismatch, got %d %s", recBad.Code, recBad.Body.String())
	}

	// 4. Synced diagnostics & MCP discovery / sync-tools hit new backend endpoints.
	srvNoHdr, err := NewServerWithOptions(api.URL, t.TempDir(), WithAuditHook(func(_ context.Context, ev OpsAuditEvent) {
		auditEvents = append(auditEvents, ev)
	}))
	if err != nil {
		t.Fatal(err)
	}
	trNoHdr := NewHTTPTransport(srvNoHdr)
	for _, payload := range []string{
		`{"jsonrpc":"2.0","id":"r1","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"llm_routing_diagnose","id":"","body":{"task_key":"chapter_draft"}},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"r2","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"mcp_server_discover","id":"srv-1"},` + modernMetaJSON("") + `}}`,
		`{"jsonrpc":"2.0","id":"r3","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"mcp_server_sync_tools","id":"srv-1"},` + modernMetaJSON("") + `}}`,
	} {
		r := doModernHTTP(t, trNoHdr, http.MethodPost, "tools/call", "admin_action", payload)
		if r.Code != http.StatusOK {
			t.Fatalf("synced action failed: %d %s", r.Code, r.Body.String())
		}
	}

	// 5. Read-only mode allows read-only operations and denies mutations, emitting Denied audit event.
	srvRO, err := NewServerWithOptions(api.URL, t.TempDir(),
		WithReadOnly(true),
		WithAuditHook(func(_ context.Context, ev OpsAuditEvent) {
			auditEvents = append(auditEvents, ev)
		}),
	)
	if err != nil {
		t.Fatal(err)
	}
	trRO := NewHTTPTransport(srvRO)
	roAllow := doModernHTTP(t, trRO, http.MethodPost, "tools/call", "admin_action", `{"jsonrpc":"2.0","id":"ro1","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"mcp_server_discover","id":"srv-1"},`+modernMetaJSON("")+`}}`)
	if roAllow.Code != http.StatusOK || strings.Contains(roAllow.Body.String(), `"isError":true`) {
		t.Fatalf("expected read-only discover to be allowed, got %d %s", roAllow.Code, roAllow.Body.String())
	}
	roDeny := doModernHTTP(t, trRO, http.MethodPost, "tools/call", "admin_action", `{"jsonrpc":"2.0","id":"ro2","method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"mcp_server_sync_tools","id":"srv-1"},`+modernMetaJSON("")+`}}`)
	if roDeny.Code != http.StatusOK || !strings.Contains(roDeny.Body.String(), `"isError":true`) || !strings.Contains(roDeny.Body.String(), `"read_only"`) {
		t.Fatalf("expected read-only sync_tools to be rejected with isError:true, got %d %s", roDeny.Code, roDeny.Body.String())
	}

	joinedCalls := strings.Join(seenCalls, "\n")
	for _, want := range []string{
		"POST /v1/llm/routes/simulate",
		"GET /v1/llm/routes/breakers",
		"POST /v1/agents/mcp-servers/srv-1/discover",
		"POST /v1/agents/mcp-servers/srv-1/sync-tools",
	} {
		if !strings.Contains(joinedCalls, want) {
			t.Fatalf("expected synced endpoint call %q in:\n%s", want, joinedCalls)
		}
	}

	sawDenied := false
	for _, ev := range auditEvents {
		if ev.Operation == "mcp_server_sync_tools" && ev.Denied && ev.ReadOnly && ev.IsError {
			sawDenied = true
		}
	}
	if !sawDenied {
		t.Fatalf("expected sanitized Denied OpsAuditEvent, got %+v", auditEvents)
	}
}

func TestStructuredLocalLogTail(t *testing.T) {
	dir := t.TempDir()
	logPath := dir + "/inklore.log"
	lines := strings.Join([]string{
		`{"time":"2026-12-08T10:00:00Z","level":"INFO","msg":"http_request","domain":"llm","operation":"GET /v1/llm/models","status":200,"extra_noise":"drop-me"}`,
		`{"time":"2026-12-08T10:01:00Z","level":"ERROR","msg":"llm_upstream_failed","domain":"llm","error_code":"llm.upstream_failed","status":502,"trace_id":"0123456789abcdef0123456789abcdef","extra_noise":"drop-me"}`,
	}, "\n")
	if err := os.WriteFile(logPath, []byte(lines), 0644); err != nil {
		t.Fatal(err)
	}

	got, err := tailStructuredLogFile(logPath, 10, "", "ERROR")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("expected 1 ERROR entry, got %d (%v)", len(got), got)
	}
	encoded, _ := json.Marshal(got[0])
	if !strings.Contains(string(encoded), "llm.upstream_failed") || strings.Contains(string(encoded), "drop-me") {
		t.Fatalf("expected projected JSON slog without noise, got %s", string(encoded))
	}
}
