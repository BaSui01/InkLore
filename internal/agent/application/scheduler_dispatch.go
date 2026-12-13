package application

import (
	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"time"
)

// dispatchTool owns the only transition which authorizes an external side
// effect. The transaction closes before network or model IO begins.
func (s *Scheduler) dispatchTool(ctx context.Context, lease *d.RunJobLease, node d.AgentRunNode, iteration, index int, input d.ToolCallInput, ticket *d.AgentExecution) (*d.ToolCallOutput, error) {
	current, err := s.repo.GetRunOnly(ctx, input.TenantID, input.RunID)
	if err != nil {
		return nil, err
	}
	if current == nil || current.Status != d.RunStatusRunning {
		return nil, context.Canceled
	}
	if current.OwnerUserID != input.OwnerUserID || current.OwnerSessionID != input.OwnerSessionID || runNovelID(current) != input.NovelID {
		return nil, d.ErrForbidden()
	}
	if current.ResourceType != nil {
		p := identity.Principal{TenantID: input.TenantID, UserID: input.OwnerUserID, SessionID: input.OwnerSessionID, Audience: "creator", Roles: []string{"creator"}}
		if err := s.runs.AuthorizeRun(ctx, p, input.RunID); err != nil {
			return nil, err
		}
	}
	if !current.DeadlineAt.IsZero() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, current.DeadlineAt)
		defer cancel()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if ticket == nil && input.SideEffect == string(d.SideEffectReadOnly) {
		return s.tools.ExecuteTool(ctx, input)
	}
	if ticket == nil {
		now := time.Now().UTC()
		ticket = &d.AgentExecution{ID: uuid.NewString(), TenantID: input.TenantID, RunID: input.RunID, NodeID: node.ID, CreatedAt: now, UpdatedAt: now, Revision: 1, Iteration: iteration, CallIndex: index, ToolVersionID: input.ToolVersionID, ExecutionKey: input.ExecutionKey, FrozenArguments: input.Arguments, ArgumentsHash: HashString(string(input.Arguments)), Status: d.ExecutionStatusPrepared, FencingToken: node.FencingToken, JobEpoch: lease.LeaseEpoch}
		if err := s.repo.CreateExecution(ctx, input.TenantID, ticket); err != nil {
			return nil, err
		}
	}
	if input.RunID != ticket.RunID || ticket.NodeID != node.ID || input.ToolVersionID != ticket.ToolVersionID || ticket.ExecutionKey != input.ExecutionKey || ticket.Status != d.ExecutionStatusPrepared {
		return nil, errors.New("invalid execution binding")
	}
	err = s.manager.Within(ctx, func(tx context.Context) error {
		return s.repo.DispatchExecution(tx, input.TenantID, ticket.ID, lease.LeaseEpoch, node.FencingToken)
	})
	if err != nil {
		return nil, err
	}
	out, callErr := s.tools.ExecuteTool(ctx, input)
	status := d.ExecutionStatusSucceeded
	var code, ref, hash, receipt *string
	if out != nil {
		ref, hash, receipt = out.ResultFileID, &out.ResultHash, out.UpstreamReceipt
	}
	if callErr != nil || out == nil || !out.Success {
		failure, _ := extractToolErrorDetails(callErr, "agent.execution_outcome_unknown")
		if out != nil && out.ErrorCode != nil {
			failure = *out.ErrorCode
		}
		code = &failure
		status = d.ExecutionStatusFailed
		if failure == "agent.execution_outcome_unknown" {
			status = d.ExecutionStatusUnknown
		}
	}
	settle, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := s.repo.UpdateExecution(settle, input.TenantID, ticket.ID, status, ref, hash, receipt, code); err != nil {
		return nil, errors.New("agent.execution_outcome_unknown")
	}
	return out, callErr
}

func (s *Scheduler) boundToolArgs(ctx context.Context, run *d.AgentRun, node d.AgentRunNode) (json.RawMessage, error) {
	args := map[string]any{}
	if len(node.InputBindings) > 0 {
		nodes, err := s.repo.ListNodes(ctx, run.TenantID, run.ID)
		if err != nil {
			return nil, err
		}
		keys := map[string]string{}
		for _, n := range nodes {
			if n.Status == d.NodeStatusSucceeded {
				keys[n.NodeKey] = n.ID
			}
		}
		arts, _, _, err := s.repo.ListArtifacts(ctx, run.TenantID, run.ID, d.ListQuery{Limit: 100})
		if err != nil {
			return nil, err
		}
		for _, b := range node.InputBindings {
			found := false
			for _, art := range arts {
				if art.NodeID != keys[b.SourceNode] || art.TextContent == nil {
					continue
				}
				value, ok := resolvePointer(*art.TextContent, b.SourcePointer)
				if !ok {
					return nil, errors.New("missing tool input pointer")
				}
				args[b.TargetParameter] = value
				found = true
				break
			}
			if !found {
				return nil, errors.New("missing tool input")
			}
		}
	}
	return json.Marshal(args)
}
