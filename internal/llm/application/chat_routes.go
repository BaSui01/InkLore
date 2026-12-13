package application

import (
	"context"
	"errors"

	d "InkLore/internal/llm/domain"
)

type chatRoute struct {
	id          string
	plan        d.GatewayPlan
	inputTokens int64
}

// The original operation remains bound to the requested model. Each attempt
// instead reserves, dispatches and settles the actual selected model.
func (a *activeInvocation) selectChatModel(req *d.TextGenerationRequest, route chatRoute, reason string) {
	a.plan, a.modelID, a.inputTokens = route.plan, route.id, route.inputTokens
	req.ModelID, req.Model = route.id, route.plan.ModelName
	a.routeReason = reason
}

func (s *GatewayRuntime) planChatAlternatives(ctx context.Context, a *activeInvocation, req *d.TextGenerationRequest) error {
	a.routeReason = "policy_primary"
	if a.policyVersion == "" {
		a.routeReason = "explicit_model"
		return nil
	}
	if a.modelID != a.plan.PolicyPrimaryModelID {
		a.routeReason = "creator_preference"
	}
	preferred := ""
	if a.modelID == a.plan.PolicyPrimaryModelID {
		switch {
		case req.ReasoningEffort == "high" || req.ReasoningEffort == "xhigh" || (req.ThinkingEnabled != nil && *req.ThinkingEnabled):
			preferred = "reasoning"
		case req.FastMode || req.ServiceTier == "fast" || req.ServiceTier == "ultrafast":
			preferred = "fast"
		}
	}
	// A fallback must be pinned by this policy and fit the same request
	// without truncation or moving the manuscript across data boundaries.
	seen := map[string]bool{a.modelID: true}
	for _, id := range a.plan.FallbackModelIDs {
		if seen[id] || id == "" {
			continue
		}
		seen[id] = true
		plan, err := s.opts.Repository.PlanForInvocation(ctx, a.kind, a.tenantID, id, a.policyVersion, a.taskKey, req.ExecutionKey)
		if errors.Is(err, d.ErrPolicy) || errors.Is(err, d.ErrCapability) {
			continue
		}
		if err != nil {
			return err
		}
		if len(plan.Candidates) == 0 || plan.ModelType != d.ModelTypeLLM || plan.ModelName == "" ||
			plan.DataBoundary != a.plan.DataBoundary || (req.HasVisionInput() && !plan.HasCapability("vision")) ||
			a.requestedOutput > plan.MaxOutputTokens || validateChatPlanCapabilities(plan, *req) != nil {
			continue
		}
		input, err := d.EstimateChatInputTokens(plan.Protocol, *req)
		if err != nil || (plan.MaxInputTokens > 0 && input > plan.MaxInputTokens) ||
			(plan.ContextWindow > 0 && input+a.requestedOutput > plan.ContextWindow) {
			continue
		}
		a.chatAlternatives = append(a.chatAlternatives, chatRoute{id, plan, input})
	}
	if preferred != "" && preferred != a.plan.RouteClass {
		for i, route := range a.chatAlternatives {
			if route.plan.RouteClass != preferred {
				continue
			}
			a.chatAlternatives = append(a.chatAlternatives[:i], a.chatAlternatives[i+1:]...)
			if len(a.plan.Candidates) > 0 {
				a.chatAlternatives = append([]chatRoute{{a.modelID, a.plan, a.inputTokens}}, a.chatAlternatives...)
			}
			a.selectChatModel(req, route, "tier_"+preferred)
			return nil
		}
	}
	if len(a.plan.Candidates) == 0 && len(a.chatAlternatives) > 0 {
		a.selectChatModel(req, a.chatAlternatives[0], "primary_unavailable")
		a.chatAlternatives = a.chatAlternatives[1:]
	}
	return nil
}

func (s *GatewayRuntime) retryChat(ctx context.Context, a *activeInvocation, req *d.TextGenerationRequest,
	attempt, maxAttempts int, hadOutput bool, callErr error, usage *d.TokenUsage, excluded map[string]bool) (bool, error) {
	if callErr == nil || hadOutput || usage != nil || ctx.Err() != nil || attempt >= maxAttempts {
		return false, nil
	}
	// A transport drop alone cannot prove that an Agent request did not
	// complete upstream. Only definitive provider responses can be retried.
	var upstream d.HTTPStatusError
	if d.RunBillingFromContext(ctx) != nil && !errors.As(callErr, &upstream) {
		return false, nil
	}
	excluded[a.pending.Lease.ChannelID+"|"+a.pending.Lease.KeyID] = true
	remaining := excludeCandidatePair(a.plan.Candidates, excluded)
	switchModel := len(a.chatAlternatives) > 0 && isRetryableFailoverError(callErr) &&
		(len(remaining) == 0 || attempt+1 == maxAttempts)
	if !switchModel && !s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, remaining) {
		return false, nil
	}
	if err := s.finishAttemptForRetry(ctx, a, usage, 0, true, callErr); err != nil {
		return false, errors.Join(callErr, err)
	}
	if switchModel {
		a.selectChatModel(req, a.chatAlternatives[0], "policy_failover")
		a.chatAlternatives = a.chatAlternatives[1:]
		clear(excluded)
	} else {
		a.routeReason = "channel_retry"
	}
	return true, nil
}
