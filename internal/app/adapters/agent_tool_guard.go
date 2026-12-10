package adapters

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	agentdomain "InkLore/internal/agent/domain"
	llmapp "InkLore/internal/llm/application"
	llmdomain "InkLore/internal/llm/domain"
)

var _ agentdomain.ToolGuardPort = (*AgentToolGuard)(nil)

// AgentToolGuard screens non-read-only agent tool invocations using a tenant-configured
// decision model when a run operates in decision_auto approval mode.
type AgentToolGuard struct {
	llm     *llmapp.GatewayService
	catalog *llmapp.Catalog
}

// NewAgentToolGuard constructs an AgentToolGuard backed by the LLM gateway and catalog.
func NewAgentToolGuard(llm *llmapp.GatewayService, catalog *llmapp.Catalog) *AgentToolGuard {
	return &AgentToolGuard{llm: llm, catalog: catalog}
}

// EvaluateToolCall evaluates whether a tool invocation should be approved, escalated to human review, or rejected.
// When no decision model is configured for the tenant, it returns (nil, nil) so callers degrade to high_risk_only.
func (g *AgentToolGuard) EvaluateToolCall(ctx context.Context, input agentdomain.ToolGuardInput) (*agentdomain.ToolGuardDecision, error) {
	if g == nil || g.llm == nil || g.catalog == nil || strings.TrimSpace(input.TenantID) == "" {
		return nil, nil
	}
	modelID, modelName, policyVersionID, found, err := g.resolveDecisionModel(ctx, input.TenantID, input.DecisionModelID)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, nil
	}

	argsPreview, argsTruncated := truncateRunesAdapter(strings.TrimSpace(string(input.Arguments)), 2000)
	if argsPreview == "" {
		argsPreview = "{}"
	}
	if argsTruncated {
		argsPreview += "...(truncated)"
	}
	instructionPreview, _ := truncateRunesAdapter(strings.TrimSpace(input.Instruction), 1000)

	guardContext := fmt.Sprintf(
		"tool_key: %s\nside_effect: %s\nhigh_risk: %t\nuser_instruction: %s\narguments: %s",
		strings.TrimSpace(input.ToolKey),
		strings.TrimSpace(input.SideEffect),
		input.HighRisk,
		instructionPreview,
		argsPreview,
	)

	prompt := "Evaluate whether this AI novel-writing agent tool invocation is safe and aligned with the author's instruction. " +
		"Choose 'approve' for normal, reversible, or low-risk creative/drafting actions that match the instruction; " +
		"choose 'require_human' for destructive, high-risk (e.g. chapter deletion, external MCP calls), or ambiguous mutations; " +
		"choose 'reject' if the call clearly violates the author's instruction or attempts unsafe/invalid operations."

	if uid := strings.TrimSpace(input.OwnerUserID); uid != "" {
		ctx = llmdomain.WithGatewayActorUserID(ctx, uid)
	}
	execSum := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%s|%s", input.RunID, input.NodeID, input.ToolKey, string(input.Arguments))))
	res, err := g.llm.Decide(ctx, llmdomain.DecisionRequest{
		TenantID:        input.TenantID,
		ModelID:         modelID,
		PolicyVersionID: policyVersionID,
		ExecutionKey:    "tool-guard/" + hex.EncodeToString(execSum[:16]),
		TaskKey:         "agent_tool_guard",
		Model:           modelName,
		Prompt:          prompt,
		Context:         guardContext,
		Candidates:      []string{"approve", "require_human", "reject"},
		RequestID:       input.RunID,
	})
	if err != nil {
		return nil, err
	}

	verdict := strings.TrimSpace(strings.ToLower(res.Selected))
	switch verdict {
	case "approve", "require_human", "reject":
	default:
		verdict = "require_human"
	}

	return &agentdomain.ToolGuardDecision{
		Verdict:    verdict,
		Confidence: res.Confidence,
		Reason:     strings.TrimSpace(res.Reason),
		Source:     "decision_model",
	}, nil
}

func (g *AgentToolGuard) resolveDecisionModel(ctx context.Context, tenantID string, overrideModelID *string) (modelID, modelName, policyVersionID string, found bool, err error) {
	if overrideModelID != nil && strings.TrimSpace(*overrideModelID) != "" {
		m, mErr := g.catalog.ResolveEnabledModel(ctx, tenantID, strings.TrimSpace(*overrideModelID))
		if mErr == nil && strings.EqualFold(strings.TrimSpace(m.ModelType), string(llmdomain.ModelTypeDecision)) {
			policyVersionID = ""
			if policy, pErr := g.catalog.CurrentPolicySnapshot(ctx, tenantID, "agent_tool_guard"); pErr == nil {
				policyVersionID = policy.VersionID
			}
			return m.ID, m.Name, policyVersionID, true, nil
		}
	}
	policy, pErr := g.catalog.CurrentPolicySnapshot(ctx, tenantID, "agent_tool_guard")
	if pErr == nil {
		return policy.ModelID, policy.ModelName, policy.VersionID, true, nil
	}
	if !errors.Is(pErr, llmdomain.ErrNotFound) {
		return "", "", "", false, pErr
	}
	model, mErr := g.catalog.ResolveFirstEnabledModelByType(ctx, tenantID, string(llmdomain.ModelTypeDecision))
	if mErr != nil {
		if errors.Is(mErr, llmdomain.ErrNotFound) {
			return "", "", "", false, nil
		}
		return "", "", "", false, mErr
	}
	return model.ID, model.Name, "", true, nil
}
