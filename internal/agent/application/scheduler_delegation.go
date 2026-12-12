package application

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	d "InkLore/internal/agent/domain"
)

// delegationResult is the pre-computed outcome of a delegate_subagent call that
// ran concurrently with its siblings before the ordered observe pass.
type delegationResult struct {
	out       *d.ToolCallOutput
	err       error
	startedAt time.Time
}

// emitToolStarted persists the tool.started event before a handler runs.
func (s *Scheduler) emitToolStarted(ctx context.Context, tenantID, runID, nodeID string, tc d.ToolCall, toolTitle, invocationID string) error {
	argsSummary, argsPreview := buildToolArgsPreview(tc.ToolKey, tc.Arguments)
	payload, err := json.Marshal(d.ToolStartedPayload{
		NodeID:           nodeID,
		ToolID:           tc.ToolVersion,
		ToolKey:          tc.ToolKey,
		ToolTitle:        toolTitle,
		InvocationID:     invocationID,
		ArgumentsSummary: argsSummary,
		ArgumentsPreview: argsPreview,
	})
	if err != nil {
		return err
	}
	return s.appendWorkerEvent(ctx, tenantID, runID, "tool.started", payload)
}

// runBatchDelegations executes independent delegate_subagent calls of one
// model turn concurrently (bounded by MaxConcurrentNodesPerRun). Calls that
// repeat an already-succeeded or same-batch fingerprint are left to the ordered
// pass, which reuses the earlier result. A single delegation keeps the inline
// path because concurrency would add nothing.
func (s *Scheduler) runBatchDelegations(
	ctx context.Context,
	lease *d.RunJobLease,
	run *d.AgentRun,
	node d.AgentRunNode,
	checkpoint nodeCheckpoint,
	calls []d.ToolCall,
	invocationIDs []string,
	allowedTools map[string]d.ToolView,
	spend *atomic.Int64,
) (map[int]delegationResult, error) {
	seen := make(map[string]bool)
	var indexes []int
	for idx, tc := range calls {
		if tc.ToolKey != d.SubagentDelegationToolKey {
			continue
		}
		agentKey, fp := parseSubagentDelegationFingerprint(tc.Arguments)
		if agentKey != "" && fp != "" {
			if checkpoint.SucceededSubagents[agentKey] == fp || seen[agentKey+"\x00"+fp] {
				continue
			}
			seen[agentKey+"\x00"+fp] = true
		}
		indexes = append(indexes, idx)
	}
	if len(indexes) < 2 {
		return nil, nil
	}

	// Started events stay in model order even though execution overlaps.
	startedAt := make(map[int]time.Time, len(indexes))
	for _, idx := range indexes {
		tc := calls[idx]
		if err := s.emitToolStarted(ctx, lease.TenantID, run.ID, node.ID, tc, allowedTools[tc.ToolVersion].Title, invocationIDs[idx]); err != nil {
			return nil, err
		}
		startedAt[idx] = time.Now()
	}

	results := make(map[int]delegationResult, len(indexes))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, MaxConcurrentNodesPerRun)
	for _, idx := range indexes {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				mu.Lock()
				results[idx] = delegationResult{err: ctx.Err(), startedAt: startedAt[idx]}
				mu.Unlock()
				return
			}
			defer func() { <-sem }()
			out, err := s.executeSubagentDelegation(ctx, lease, run, node, checkpoint, calls[idx], spend)
			mu.Lock()
			results[idx] = delegationResult{out: out, err: err, startedAt: startedAt[idx]}
			mu.Unlock()
		}(idx)
	}
	wg.Wait()
	return results, nil
}
