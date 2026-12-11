package application

import (
	"encoding/json"
	"testing"
)

func TestEventServiceSanitizePayload_PreservesSubagentScopeFields(t *testing.T) {
	svc := &EventService{}
	raw := json.RawMessage(`{"node_id":"sub-1","parent_node_id":"root-1","summary":"Verifying continuity","raw_thinking":"SECRET"}`)
	clean, ok := svc.sanitizePayload("reasoning.summary", raw)
	if !ok {
		t.Fatalf("expected sanitizePayload to accept subagent reasoning.summary")
	}
	var decoded map[string]any
	if err := json.Unmarshal(clean, &decoded); err != nil {
		t.Fatalf("unmarshal sanitized payload: %v", err)
	}
	if decoded["node_id"] != "sub-1" || decoded["parent_node_id"] != "root-1" {
		t.Fatalf("expected node_id and parent_node_id preserved, got %+v", decoded)
	}
	if decoded["summary"] != "Verifying continuity" {
		t.Fatalf("expected summary preserved, got %+v", decoded["summary"])
	}
	if _, leaked := decoded["raw_thinking"]; leaked {
		t.Fatalf("hidden raw_thinking field leaked through sanitizePayload")
	}
}
