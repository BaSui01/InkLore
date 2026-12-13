package application

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	d "InkLore/internal/agent/domain"
)

type draftEvent struct {
	NodeID       string `json:"node_id"`
	DraftID      string `json:"draft_id"`
	ParentNodeID string `json:"parent_node_id,omitempty"`
	Delta        string `json:"delta,omitempty"`
}

// Stream provisional text separately. A tool turn or subsequent quality
// revision can invalidate every byte and must never append to the artifact.
func (s *Scheduler) generateDraft(ctx context.Context, nodeID, parentID string, in d.ModelGenerateInput) (*d.ModelGenerateOutput, error) {
	var buf strings.Builder
	var last time.Time
	ev := draftEvent{NodeID: nodeID, DraftID: in.ExecutionKey, ParentNodeID: parentID}
	emit := func(name string) error {
		data, err := json.Marshal(ev)
		if err != nil {
			return err
		}
		return s.appendWorkerEvent(ctx, in.TenantID, in.RunID, name, data)
	}
	flush := func() error {
		if buf.Len() == 0 {
			return nil
		}
		ev.Delta = buf.String()
		if err := emit("draft.delta"); err != nil {
			return err
		}
		last = time.Now()
		buf.Reset()
		return nil
	}
	in.OnTextChunk = func(chunk string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		buf.WriteString(chunk)
		if buf.Len() >= 2048 || time.Since(last) >= 150*time.Millisecond {
			return flush()
		}
		return nil
	}
	out, err := s.gateway.Generate(ctx, in)
	if err == nil {
		err = flush()
	}
	if !last.IsZero() && ctx.Err() == nil {
		ev.Delta = ""
		if closeErr := emit("draft.closed"); closeErr != nil && err == nil {
			err = closeErr
		}
	}
	return out, err
}
