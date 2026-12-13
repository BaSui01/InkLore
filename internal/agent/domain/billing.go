package domain

import (
	"context"

	llm "InkLore/internal/llm/domain"
)

// WithRunBilling binds all model calls originating in this node, including
// calls made inside tools, to the Run's frozen spending limit.
func WithRunBilling(ctx context.Context, runID, nodeID string, maxBudgetMicros *int64) context.Context {
	scope := llm.RunBilling{RunID: runID, NodeID: nodeID}
	if maxBudgetMicros != nil {
		scope.LimitMicros = *maxBudgetMicros
	}
	return llm.WithRunBilling(ctx, scope)
}
