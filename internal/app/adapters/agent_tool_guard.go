package adapters

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	agentdomain "InkLore/internal/agent/domain"
	llmapp "InkLore/internal/llm/application"
	llmdomain "InkLore/internal/llm/domain"
)

var _ agentdomain.ToolGuardPort = (*AgentToolGuard)(nil)

// AgentToolGuard screens non-read-only agent tool invocations using a tenant- or creator-configured
// discriminative decision model (or LLM reviewer fallback) when a run operates in decision_auto mode.
type AgentToolGuard struct {
	llm     *llmapp.GatewayService
	catalog *llmapp.Catalog
}

// NewAgentToolGuard constructs an AgentToolGuard backed by the LLM gateway and catalog.
func NewAgentToolGuard(llm *llmapp.GatewayService, catalog *llmapp.Catalog) *AgentToolGuard {
	return &AgentToolGuard{llm: llm, catalog: catalog}
}

// EvaluateToolCall evaluates whether a tool invocation should be approved, escalated to human review, or rejected.
// When no decision/reviewer model is configured, it returns (nil, nil) so callers escalate fail-closed to human approval.
func (g *AgentToolGuard) EvaluateToolCall(ctx context.Context, input agentdomain.ToolGuardInput) (*agentdomain.ToolGuardDecision, error) {
	if g == nil || g.llm == nil || g.catalog == nil || strings.TrimSpace(input.TenantID) == "" {
		return nil, nil
	}
	modelID, modelName, modelType, policyVersionID, found, err := g.resolveDecisionModel(ctx, input.TenantID, input.DecisionModelID)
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
	execKey := "tool-guard/" + hex.EncodeToString(execSum[:16])

	if strings.EqualFold(modelType, string(llmdomain.ModelTypeLLM)) {
		temp := 0.1
		resp, gErr := g.llm.GenerateChat(ctx, llmdomain.TextGenerationRequest{
			TenantID:            input.TenantID,
			ModelID:             modelID,
			Model:               modelName,
			TaskKey:             "agent_tool_guard",
			ExecutionKey:        execKey,
			RequestID:           input.RunID,
			SystemPrompt:        "You are InkLore's strict AI safety & intent tool-guard reviewer. Respond ONLY with a compact JSON object: {\"verdict\":\"approve\"|\"require_human\"|\"reject\",\"confidence\":0.0-1.0,\"reason\":\"brief Chinese explanation\"}.",
			Messages:            []llmdomain.ChatMessage{{Role: llmdomain.ChatMessageRoleUser, Content: prompt + "\n\n" + guardContext}},
			Temperature:         temp,
			ExplicitTemperature: &temp,
			MaxTokens:           256,
		})
		if gErr != nil {
			return nil, gErr
		}
		decision := ParseLLMToolGuardJSON(resp.Content)
		return &decision, nil
	}

	res, err := g.llm.Decide(ctx, llmdomain.DecisionRequest{
		TenantID:        input.TenantID,
		ModelID:         modelID,
		PolicyVersionID: policyVersionID,
		ExecutionKey:    execKey,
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

	verdict := normalizeToolGuardVerdict(res.Selected)
	return &agentdomain.ToolGuardDecision{
		Verdict:    verdict,
		Confidence: res.Confidence,
		Reason:     strings.TrimSpace(res.Reason),
		Source:     "decision_model",
	}, nil
}

func normalizeToolGuardVerdict(raw string) string {
	verdict := strings.TrimSpace(strings.ToLower(raw))
	switch verdict {
	case "approve", "require_human", "reject":
		return verdict
	default:
		return "require_human"
	}
}

// ParseLLMToolGuardJSON parses structured JSON output from an LLM tool-guard reviewer cleanly,
// escalating unknown or malformed outputs safely to require_human.
func ParseLLMToolGuardJSON(raw string) agentdomain.ToolGuardDecision {
	trimmed := strings.TrimSpace(raw)
	if start := strings.IndexByte(trimmed, '{'); start >= 0 {
		if end := strings.LastIndexByte(trimmed, '}'); end > start {
			trimmed = trimmed[start : end+1]
		}
	}
	var parsed struct {
		Verdict    string  `json:"verdict"`
		Confidence float64 `json:"confidence"`
		Reason     string  `json:"reason"`
	}
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return agentdomain.ToolGuardDecision{
			Verdict:    "require_human",
			Confidence: 0.5,
			Reason:     "AI 审核返回格式异常，已转交作者确认",
			Source:     "llm_reviewer",
		}
	}
	conf := parsed.Confidence
	if conf < 0 {
		conf = 0
	} else if conf > 1 && conf <= 100 {
		conf = conf / 100
	} else if conf > 100 {
		conf = 1
	}
	return agentdomain.ToolGuardDecision{
		Verdict:    normalizeToolGuardVerdict(parsed.Verdict),
		Confidence: conf,
		Reason:     strings.TrimSpace(parsed.Reason),
		Source:     "llm_reviewer",
	}
}

func (g *AgentToolGuard) resolveDecisionModel(ctx context.Context, tenantID string, overrideModelID *string) (modelID, modelName, modelType, policyVersionID string, found bool, err error) {
	if overrideModelID != nil && strings.TrimSpace(*overrideModelID) != "" {
		m, mErr := g.catalog.ResolveEnabledModel(ctx, tenantID, strings.TrimSpace(*overrideModelID))
		if mErr != nil {
			return "", "", "", "", false, mErr
		}
		mt := strings.ToLower(strings.TrimSpace(m.ModelType))
		if mt == string(llmdomain.ModelTypeDecision) {
			if policy, pErr := g.catalog.CurrentPolicySnapshot(ctx, tenantID, "agent_tool_guard"); pErr == nil {
				policyVersionID = policy.VersionID
			} else if !errors.Is(pErr, llmdomain.ErrNotFound) {
				return "", "", "", "", false, pErr
			}
			return m.ID, m.Name, mt, policyVersionID, true, nil
		}
		if mt == string(llmdomain.ModelTypeLLM) {
			return m.ID, m.Name, mt, "", true, nil
		}
		return "", "", "", "", false, fmt.Errorf("agent tool guard override model %q has unsupported type %q: %w", m.ID, m.ModelType, llmdomain.ErrCapability)
	}
	policy, pErr := g.catalog.CurrentPolicySnapshot(ctx, tenantID, "agent_tool_guard")
	if pErr == nil {
		m, mErr := g.catalog.ResolveEnabledModel(ctx, tenantID, policy.ModelID)
		if mErr != nil {
			return "", "", "", "", false, mErr
		}
		mt := strings.ToLower(strings.TrimSpace(m.ModelType))
		if mt != string(llmdomain.ModelTypeDecision) && mt != string(llmdomain.ModelTypeLLM) {
			return "", "", "", "", false, fmt.Errorf("agent tool guard policy model %q has unsupported type %q: %w", m.ID, m.ModelType, llmdomain.ErrCapability)
		}
		return m.ID, m.Name, mt, policy.VersionID, true, nil
	}
	if !errors.Is(pErr, llmdomain.ErrNotFound) {
		return "", "", "", "", false, pErr
	}
	model, mErr := g.catalog.ResolveFirstEnabledModelByType(ctx, tenantID, string(llmdomain.ModelTypeDecision))
	if mErr != nil {
		if errors.Is(mErr, llmdomain.ErrNotFound) {
			return "", "", "", "", false, nil
		}
		return "", "", "", "", false, mErr
	}
	return model.ID, model.Name, string(llmdomain.ModelTypeDecision), "", true, nil
}
