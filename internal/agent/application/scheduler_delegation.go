package application

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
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

type runSlotsKey struct{}

func toolInput(run *d.AgentRun, node d.AgentRunNode, cp nodeCheckpoint, call d.ToolCall, tool d.ToolView) d.ToolCallInput {
	return d.ToolCallInput{TenantID: run.TenantID, OwnerUserID: run.OwnerUserID, OwnerSessionID: run.OwnerSessionID, NovelID: runNovelID(run), RunID: run.ID, NodeID: node.ID, ExecutionKey: uuid.NewString(), ToolKey: call.ToolKey, ToolVersionID: call.ToolVersion, SideEffect: tool.SideEffect, Arguments: call.Arguments, SourceBindings: cp.Sources}
}

// Only pure batches can be reordered. Each DAG node has a slot; extra
// work borrows unused Run capacity without blocking nested delegations.
func (s *Scheduler) runIndependentCalls(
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
			if tc.ToolKey == pageTool || calls[0].ToolKey == d.SubagentDelegationToolKey || tc.ToolKey == d.SubagentListToolKey || allowedTools[tc.ToolVersion].SideEffect != string(d.SideEffectReadOnly) && !isReadOnlyWorkspaceToolCall(tc.ToolKey, tc.Arguments) {
				return nil, nil
			}
			indexes = append(indexes, idx)
			continue
		}
		if calls[0].ToolKey != d.SubagentDelegationToolKey {
			return nil, nil
		}
		for _, def := range checkpoint.Delegates {
			for ver := range def.Allowed {
				if tool, ok := allowedTools[ver]; ok && tool.SideEffect != string(d.SideEffectReadOnly) {
					return nil, nil
				}
			}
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
	slots, ok := ctx.Value(runSlotsKey{}).(chan struct{})
	if !ok {
		slots = make(chan struct{}, MaxConcurrentNodesPerRun-1)
		ctx = context.WithValue(ctx, runSlotsKey{}, slots)
	}
	do := func(idx int) {
		tc := calls[idx]
		var out *d.ToolCallOutput
		err := ctx.Err()
		if err == nil {
			if tc.ToolKey == d.SubagentDelegationToolKey {
				out, err = s.executeSubagentDelegation(ctx, lease, run, node, checkpoint, tc, spend)
			} else {
				out, err = s.dispatchTool(ctx, lease, node, node.Iteration+1, idx, toolInput(run, node, checkpoint, tc, allowedTools[tc.ToolVersion]), nil)
			}
		}
		mu.Lock()
		results[idx] = delegationResult{out: out, err: err, startedAt: startedAt[idx]}
		mu.Unlock()
	}
	for _, idx := range indexes {
		select {
		case slots <- struct{}{}:
			wg.Add(1)
			go func() { defer wg.Done(); defer func() { <-slots }(); do(idx) }()
		default:
			do(idx)
		}
	}
	wg.Wait()
	return results, nil
}
