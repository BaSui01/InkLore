package opsmcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStreamableHTTPProtocols(t *testing.T) {
	srv, err := NewServer("http://127.0.0.1:29080", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	for _, ver := range []string{"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"} {
		payload := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"` + ver + `"}}`
		req := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(payload))
		req.Header.Set("MCP-Protocol-Version", ver)
		rec := httptest.NewRecorder()
		tr.HandleStreamable(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Mcp-Session-Id") == "" {
			t.Fatal("missing Mcp-Session-Id header")
		}
		var out struct {
			Result struct {
				ProtocolVersion string `json:"protocolVersion"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if out.Result.ProtocolVersion != ver {
			t.Fatalf("got protocol %q, want %q", out.Result.ProtocolVersion, ver)
		}
	}

	// 2026-07-28 server/discover
	discReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":"d1","method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}`))
	discReq.Header.Set("MCP-Protocol-Version", "2026-07-28")
	discReq.Header.Set("Mcp-Method", "server/discover")
	discRec := httptest.NewRecorder()
	tr.HandleStreamable(discRec, discReq)
	if discRec.Code != http.StatusOK || !strings.Contains(discRec.Body.String(), "2026-07-28") {
		t.Fatalf("discover failed: status=%d body=%s", discRec.Code, discRec.Body.String())
	}
	if discRec.Header().Get("Mcp-Session-Id") != "" {
		t.Fatalf("2026-07-28 must not mint Mcp-Session-Id, got %q", discRec.Header().Get("Mcp-Session-Id"))
	}

	// HeaderMismatch check (-32020)
	badReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":"d2","method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2025-11-25","io.modelcontextprotocol/clientCapabilities":{}}}}`))
	badReq.Header.Set("MCP-Protocol-Version", "2026-07-28")
	badReq.Header.Set("Mcp-Method", "tools/list")
	badRec := httptest.NewRecorder()
	tr.HandleStreamable(badRec, badReq)
	if badRec.Code != http.StatusBadRequest || !strings.Contains(badRec.Body.String(), "HeaderMismatch") || !strings.Contains(badRec.Body.String(), "-32020") {
		t.Fatalf("expected HeaderMismatch 400 (-32020), got %d %s", badRec.Code, badRec.Body.String())
	}

	// Notification should return 202 Accepted
	notifReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","method":"notifications/initialized"}`))
	notifRec := httptest.NewRecorder()
	tr.HandleStreamable(notifRec, notifReq)
	if notifRec.Code != http.StatusAccepted {
		t.Fatalf("notification status=%d, want 202", notifRec.Code)
	}
}

func TestLegacyHTTPSSE(t *testing.T) {
	srv, err := NewServer("http://127.0.0.1:29080", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tr := NewHTTPTransport(srv)

	mux := http.NewServeMux()
	mux.HandleFunc("/v1/mcp/sse", tr.HandleLegacySSE("/v1/mcp/messages"))
	mux.HandleFunc("/v1/mcp/messages", tr.HandleLegacyMessages)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sseReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/v1/mcp/sse", nil)
	sseResp, err := ts.Client().Do(sseReq)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = sseResp.Body.Close() }()

	reader := bufio.NewReader(sseResp.Body)
	eventLine, _ := reader.ReadString('\n')
	dataLine, _ := reader.ReadString('\n')
	_, _ = reader.ReadString('\n')
	if !strings.Contains(eventLine, "event: endpoint") {
		t.Fatalf("unexpected first event: %q", eventLine)
	}
	endpoint := strings.TrimSpace(strings.TrimPrefix(dataLine, "data:"))
	if !strings.HasPrefix(endpoint, "/v1/mcp/messages?sessionId=") {
		t.Fatalf("unexpected endpoint data: %q", endpoint)
	}

	msgReq, _ := http.NewRequest(http.MethodPost, ts.URL+endpoint, bytes.NewBufferString(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`))
	msgResp, err := ts.Client().Do(msgReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = msgResp.Body.Close()
	if msgResp.StatusCode != http.StatusAccepted {
		t.Fatalf("messages status=%d, want 202", msgResp.StatusCode)
	}

	msgEvent, _ := reader.ReadString('\n')
	msgData, _ := reader.ReadString('\n')
	if !strings.Contains(msgEvent, "event: message") || !strings.Contains(msgData, "admin_crud") {
		t.Fatalf("unexpected sse message: %q %q", msgEvent, msgData)
	}
}

func TestLLMBillingAndCatalogMCPTools(t *testing.T) {
	type capturedCall struct {
		Method         string
		Path           string
		RawQuery       string
		IdempotencyKey string
		Body           string
	}
	var calls []capturedCall
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var buf bytes.Buffer
		_, _ = buf.ReadFrom(r.Body)
		calls = append(calls, capturedCall{
			Method:         r.Method,
			Path:           r.URL.Path,
			RawQuery:       r.URL.RawQuery,
			IdempotencyKey: r.Header.Get("Idempotency-Key"),
			Body:           buf.String(),
		})
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":"ok","data":{"ok":true}}`))
	}))
	defer ts.Close()

	srv, err := NewServer(ts.URL, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	callRPC := func(payload string) (string, bool) {
		raw, ok := srv.HandleJSON(context.Background(), []byte(payload))
		if !ok {
			t.Fatal("expected JSON-RPC response")
		}
		var resp struct {
			Error  *rpcError `json:"error"`
			Result struct {
				IsError bool `json:"isError"`
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
			} `json:"result"`
		}
		if err := json.Unmarshal(raw, &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Error != nil {
			t.Fatalf("unexpected rpc error: %+v", resp.Error)
		}
		if len(resp.Result.Content) == 0 {
			return "", resp.Result.IsError
		}
		return resp.Result.Content[0].Text, resp.Result.IsError
	}

	// Verify tools/list advertises the new resources and operations.
	listRaw, ok := srv.HandleJSON(context.Background(), []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	if !ok {
		t.Fatal("expected tools/list response")
	}
	listText := string(listRaw)
	for _, needle := range []string{"llm_billing_groups", "llm_wallets", "pricing_preview", "wallet_adjust", "models_batch"} {
		if !strings.Contains(listText, needle) {
			t.Fatalf("tools/list missing %q: %s", needle, listText)
		}
	}

	// 1. admin_crud: llm_billing_groups list/create/update
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_billing_groups","action":"list"}}}`); isErr {
		t.Fatal("llm_billing_groups list failed")
	}
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_billing_groups","action":"create","body":{"code":"vip","name":"VIP","group_ratio":0.8,"pre_consume_multiplier":1.0,"is_default":false}}}}`); isErr {
		t.Fatal("llm_billing_groups create failed")
	}
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_billing_groups","action":"update","id":"00000000-0000-4000-8000-000000000001","body":{"code":"vip","name":"VIP","group_ratio":0.7,"pre_consume_multiplier":1.0,"is_default":false,"expected_revision":1}}}}`); isErr {
		t.Fatal("llm_billing_groups update failed")
	}

	// 2. admin_crud: llm_wallets list
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"admin_crud","arguments":{"resource":"llm_wallets","action":"list","query":{"limit":20}}}}`); isErr {
		t.Fatal("llm_wallets list failed")
	}

	// 3. admin_action: pricing_preview, wallet_adjust, models_batch
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"pricing_preview","body":{"expr_source":"v1:tier(\"default\", p*2.5 + c*10)","protocol":"openai","input_tokens":1000,"output_tokens":500}}}}`); isErr {
		t.Fatal("pricing_preview failed")
	}
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"wallet_adjust","id":"00000000-0000-4000-8000-000000000002","body":{"delta_nano_usd":1000000000,"tx_kind":"recharge"}}}}`); isErr {
		t.Fatal("wallet_adjust failed")
	}
	if _, isErr := callRPC(`{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"models_batch","body":{"items":[{"upstream_name":"gpt-5"}]}}}}`); isErr {
		t.Fatal("models_batch failed")
	}

	// 4. Validation errors on missing required params for new admin_action ops
	if text, isErr := callRPC(`{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"wallet_adjust","body":{"delta_nano_usd":1}}}}`); !isErr || !strings.Contains(text, "id") {
		t.Fatalf("expected error for wallet_adjust without id, got isErr=%v text=%q", isErr, text)
	}
	if text, isErr := callRPC(`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"wallet_adjust","id":"00000000-0000-4000-8000-000000000002"}}}`); !isErr || !strings.Contains(text, "body") {
		t.Fatalf("expected error for wallet_adjust without body, got isErr=%v text=%q", isErr, text)
	}
	if text, isErr := callRPC(`{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"pricing_preview"}}}`); !isErr || !strings.Contains(text, "body") {
		t.Fatalf("expected error for pricing_preview without body, got isErr=%v text=%q", isErr, text)
	}
	if text, isErr := callRPC(`{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"admin_action","arguments":{"operation":"models_batch"}}}`); !isErr || !strings.Contains(text, "body") {
		t.Fatalf("expected error for models_batch without body, got isErr=%v text=%q", isErr, text)
	}

	want := []struct {
		method string
		path   string
		query  string
		idemp  bool
	}{
		{http.MethodGet, "/v1/llm/billing-groups", "", false},
		{http.MethodPost, "/v1/llm/billing-groups", "", true},
		{http.MethodPut, "/v1/llm/billing-groups/00000000-0000-4000-8000-000000000001", "", true},
		{http.MethodGet, "/v1/llm/wallets", "limit=20", false},
		{http.MethodPost, "/v1/llm/pricing/preview", "", false},
		{http.MethodPost, "/v1/llm/wallets/00000000-0000-4000-8000-000000000002/adjust", "", true},
		{http.MethodPost, "/v1/llm/models/batch", "", true},
	}
	if len(calls) != len(want) {
		t.Fatalf("captured %d HTTP calls, want %d: %+v", len(calls), len(want), calls)
	}
	for i, w := range want {
		c := calls[i]
		if c.Method != w.method || c.Path != w.path || c.RawQuery != w.query {
			t.Fatalf("call[%d] = %s %s?%s, want %s %s?%s", i, c.Method, c.Path, c.RawQuery, w.method, w.path, w.query)
		}
		if w.idemp && c.IdempotencyKey == "" {
			t.Fatalf("call[%d] %s %s missing Idempotency-Key", i, c.Method, c.Path)
		}
	}
}
