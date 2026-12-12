package application

import (
	"context"
	"sync"
)

// activeNodeSet tracks node IDs whose leases the worker heartbeat must renew.
// It covers both DAG nodes and inline subagent nodes created during a
// delegate_subagent tool call; without renewal a long subagent would outlive
// its initial lease and FinishNode would be rejected, leaving the node running.
type activeNodeSet struct {
	mu  sync.Mutex
	ids []string
}

type activeNodeSetKey struct{}

func withActiveNodeSet(ctx context.Context, set *activeNodeSet) context.Context {
	return context.WithValue(ctx, activeNodeSetKey{}, set)
}

func (s *activeNodeSet) add(id string) {
	if s == nil || id == "" {
		return
	}
	s.mu.Lock()
	s.ids = append(s.ids, id)
	s.mu.Unlock()
}

func (s *activeNodeSet) remove(id string) {
	if s == nil || id == "" {
		return
	}
	s.mu.Lock()
	filtered := s.ids[:0]
	for _, cur := range s.ids {
		if cur != id {
			filtered = append(filtered, cur)
		}
	}
	s.ids = filtered
	s.mu.Unlock()
}

func (s *activeNodeSet) snapshot() []string {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.ids...)
}

// registerActiveNode adds a node to the heartbeat set carried by ctx and
// returns the matching unregister function. It is a no-op outside a worker.
func registerActiveNode(ctx context.Context, nodeID string) func() {
	set, _ := ctx.Value(activeNodeSetKey{}).(*activeNodeSet)
	if set == nil {
		return func() {}
	}
	set.add(nodeID)
	return func() { set.remove(nodeID) }
}
