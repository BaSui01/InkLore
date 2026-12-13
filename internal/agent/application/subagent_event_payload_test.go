package application

import (
	"encoding/json"
	"testing"
)

func TestEventServiceSanitizePayload_SuppressesPrivateReasoning(t *testing.T) {
	svc := &EventService{}
	raw := json.RawMessage(`{"node_id":"sub-1","parent_node_id":"root-1","summary":"Verifying continuity","raw_thinking":"SECRET"}`)
	clean, ok := svc.sanitizePayload("reasoning.summary", raw)
	if ok || len(clean) != 0 {
		t.Fatal("provider reasoning must never be replayed as a public progress event")
	}
}
