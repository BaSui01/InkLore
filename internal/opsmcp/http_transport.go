package opsmcp

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

type sseSession struct {
	id     string
	events chan []byte
	done   chan struct{}
}

// HTTPTransport exposes an opsmcp.Server over both MCP Streamable HTTP (2025-03-26 / 2025-06-18)
// and legacy HTTP+SSE (2024-11-05).
type HTTPTransport struct {
	server   *Server
	mu       sync.RWMutex
	sessions map[string]*sseSession
}

func NewHTTPTransport(server *Server) *HTTPTransport {
	return &HTTPTransport{
		server:   server,
		sessions: make(map[string]*sseSession),
	}
}

func authFromRequest(r *http.Request) AuthOverride {
	return AuthOverride{
		Authorization: r.Header.Get("Authorization"),
		Cookie:        r.Header.Get("Cookie"),
		CSRFToken:     r.Header.Get("X-CSRF-Token"),
	}
}

// HandleStreamable handles MCP Streamable HTTP (POST/GET/DELETE /mcp or /v1/mcp).
func (t *HTTPTransport) HandleStreamable(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
		if err != nil {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		sessionID := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
		if sessionID == "" {
			sessionID = uuid.NewString()
		}
		hdrVer := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version"))
		if hdrVer != "" && !isSupportedProtocolVersion(hdrVer) {
			writeProtocolError(w, http.StatusBadRequest, -32602, "UnsupportedProtocolVersion", map[string]any{
				"requestedVersion":  hdrVer,
				"supportedVersions": supportedProtocolVersions,
			})
			return
		}
		var single rpcRequest
		if json.Unmarshal(body, &single) == nil {
			if metaVer := extractMetaProtocolVersion(single.Params); metaVer != "" {
				if !isSupportedProtocolVersion(metaVer) {
					writeProtocolError(w, http.StatusBadRequest, -32602, "UnsupportedProtocolVersion", map[string]any{
						"requestedVersion":  metaVer,
						"supportedVersions": supportedProtocolVersions,
					})
					return
				}
				if hdrVer != "" && hdrVer != metaVer {
					writeProtocolError(w, http.StatusBadRequest, -32600, "HeaderMismatch", map[string]any{
						"headerVersion": hdrVer,
						"metaVersion":   metaVer,
					})
					return
				}
				if hdrVer == "" {
					hdrVer = metaVer
				}
			}
		}
		if hdrVer == "" {
			hdrVer = "2026-07-28"
		}
		ctx := WithAuthOverride(r.Context(), authFromRequest(r))
		respBytes, hasBody := t.server.HandleJSON(ctx, body)
		w.Header().Set("Mcp-Session-Id", sessionID)
		w.Header().Set("MCP-Protocol-Version", hdrVer)
		if !hasBody {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		if strings.Contains(r.Header.Get("Accept"), "text/event-stream") && !strings.Contains(r.Header.Get("Accept"), "application/json") {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-cache")
			w.WriteHeader(http.StatusOK)
			_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", respBytes)
			if fl, ok := w.(http.Flusher); ok {
				fl.Flush()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(respBytes)

	case http.MethodGet:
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
		w.WriteHeader(http.StatusOK)

	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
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
	respBytes, hasBody := t.server.HandleJSON(ctx, body)
	if hasBody {
		select {
		case sess.events <- respBytes:
		case <-sess.done:
		}
	}
	w.WriteHeader(http.StatusAccepted)
}

func writeProtocolError(w http.ResponseWriter, status int, code int, msg string, data any) {
	b, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"error": map[string]any{
			"code":    code,
			"message": msg,
			"data":    data,
		},
	})
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}
