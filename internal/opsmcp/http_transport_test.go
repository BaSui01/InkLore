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
	discReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":"d1","method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}`))
	discReq.Header.Set("MCP-Protocol-Version", "2026-07-28")
	discRec := httptest.NewRecorder()
	tr.HandleStreamable(discRec, discReq)
	if discRec.Code != http.StatusOK || !strings.Contains(discRec.Body.String(), "2026-07-28") {
		t.Fatalf("discover failed: status=%d body=%s", discRec.Code, discRec.Body.String())
	}

	// HeaderMismatch check
	badReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":"d2","method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2025-11-25"}}}`))
	badReq.Header.Set("MCP-Protocol-Version", "2026-07-28")
	badRec := httptest.NewRecorder()
	tr.HandleStreamable(badRec, badReq)
	if badRec.Code != http.StatusBadRequest || !strings.Contains(badRec.Body.String(), "HeaderMismatch") {
		t.Fatalf("expected HeaderMismatch 400, got %d %s", badRec.Code, badRec.Body.String())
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
