package adapters

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"

	"InkLore/internal/platform/scope"

	agentdomain "InkLore/internal/agent/domain"
	llmapp "InkLore/internal/llm/application"
	llmdomain "InkLore/internal/llm/domain"
)

// AgentTaskModelGateway is the composition-root adapter between agent runs and
// the LLM gateway. It never manufactures a result: missing providers and
// upstream errors are returned to the run scheduler unchanged.
type AgentTaskModelGateway struct {
	llm     *llmapp.GatewayService
	catalog *llmapp.Catalog
}

func NewAgentTaskModelGateway(llm *llmapp.GatewayService, catalog *llmapp.Catalog) *AgentTaskModelGateway {
	return &AgentTaskModelGateway{llm: llm, catalog: catalog}
}

func (g *AgentTaskModelGateway) Generate(ctx context.Context, input agentdomain.ModelGenerateInput) (*agentdomain.ModelGenerateOutput, error) {
	if g == nil || g.llm == nil || g.catalog == nil {
		return nil, errors.New("agent model gateway is not configured")
	}
	if strings.TrimSpace(input.PolicyVersionID) == "" {
		return nil, errors.New("frozen model policy version is required")
	}
	if strings.TrimSpace(input.ExecutionKey) == "" {
		return nil, errors.New("persisted model execution key is required")
	}
	policy, err := g.catalog.ReadFrozenPolicy(ctx, input.TenantID, input.PolicyVersionID)
	if err != nil {
		return nil, err
	}
	if policy.TaskKey != input.TaskKey {
		return nil, errors.New("frozen model policy does not match the run task")
	}

	modelID, modelToUse := policy.ModelID, policy.ModelName
	// A saved novel guide repeats the frozen model name. Keep its exact model
	// ID instead of re-resolving a provider-ambiguous upstream name.
	var override *llmdomain.EnabledModel
	if selected := strings.TrimSpace(input.Model); selected != "" &&
		selected != policy.ModelName && selected != policy.ModelID {
		model, resolveErr := g.catalog.ResolveEnabledModel(ctx, input.TenantID, selected)
		if resolveErr != nil {
			return nil, resolveErr
		}
		modelID, modelToUse = model.ID, model.Name
		override = &model
	}
	maxTokens := policy.MaxOutputTokens
	if input.MaxOutputTokens > 0 {
		if input.MaxOutputTokens > maxTokens {
			return nil, errors.New("requested model output exceeds frozen policy limit")
		}
		maxTokens = input.MaxOutputTokens
	}
	// The selected override model travels with its own documented ceiling;
	// the frozen policy limit alone must not exceed what that model accepts.
	if override != nil && override.MaxOutputTokens > 0 && int64(maxTokens) > override.MaxOutputTokens {
		maxTokens = int(override.MaxOutputTokens)
	}
	thinkingEnabled := input.ThinkingEnabled
	reasoningEffort := input.ReasoningEffort
	if override != nil && !override.HasCapability("reasoning") &&
		reasoningEffort != "" && !strings.EqualFold(reasoningEffort, "off") {
		reasoningEffort = "off"
		f := false
		thinkingEnabled = &f
	}
	temp := policy.Temperature
	if input.ExplicitTemperature != nil {
		temp = *input.ExplicitTemperature
	}
	request := buildAgentTextGenerationRequest(
		input,
		modelID,
		modelToUse,
		maxTokens,
		temp,
		thinkingEnabled,
		reasoningEffort,
	)
	request.ExplicitTemperature = input.ExplicitTemperature

	var textBuf, thinkBuf strings.Builder
	var collectedCalls []llmdomain.ToolCall
	var finalUsage *llmdomain.TokenUsage
	var finalReceipt *llmdomain.Usage

	request.OnTextChunk = func(chunk string) error {
		textBuf.WriteString(chunk)
		return nil
	}
	request.OnReasoningChunk = func(chunk string) error {
		thinkBuf.WriteString(chunk)
		return nil
	}
	request.OnToolCalls = func(calls []llmdomain.ToolCall) {
		collectedCalls = append(collectedCalls, calls...)
	}
	request.OnUsage = func(usage *llmdomain.TokenUsage) {
		finalUsage = llmdomain.CloneTokenUsage(usage)
	}
	request.OnReceipt = func(receipt *llmdomain.Usage) {
		finalReceipt = receipt
	}

	if uid := strings.TrimSpace(input.OwnerUserID); uid != "" {
		ctx = llmdomain.WithGatewayActorUserID(ctx, uid)
	}
	err = g.llm.GenerateChatStream(ctx, request)
	result := &agentdomain.ModelGenerateOutput{
		InputTokens:  int64(tokenInput(finalUsage)),
		OutputTokens: int64(tokenOutput(finalUsage)),
		CachedTokens: int64(tokenCached(finalUsage)),
		ModelUsed:    modelToUse,
	}
	if finalReceipt != nil {
		result = agentReceiptOutput(finalReceipt)
		if result.ModelUsed == "" {
			result.ModelUsed = modelToUse
		}
	}
	if err != nil {
		return result, err
	}
	if thinking := thinkBuf.String(); thinking != "" {
		result.ReasoningSummary = &thinking
	}
	if content := textBuf.String(); content != "" {
		result.FinalText = &content
	}
	for _, call := range collectedCalls {
		toolKey, toolVersion := resolveAgentTool(call.Function.Name, input.Tools)
		result.ToolCalls = append(result.ToolCalls, agentdomain.ToolCall{
			InvocationID: call.ID,
			ToolKey:      toolKey,
			ToolVersion:  toolVersion,
			Arguments:    []byte(call.Function.Arguments),
		})
	}
	if result.FinalText == nil && len(result.ToolCalls) == 0 {
		return result, errors.New("model response contained neither text nor tool calls")
	}
	return result, nil
}

func buildAgentTextGenerationRequest(
	input agentdomain.ModelGenerateInput,
	modelID string,
	modelToUse string,
	maxTokens int,
	temperature float64,
	thinkingEnabled *bool,
	reasoningEffort string,
) llmdomain.TextGenerationRequest {
	request := llmdomain.TextGenerationRequest{
		TenantID:          input.TenantID,
		PolicyVersionID:   input.PolicyVersionID,
		ModelID:           modelID,
		Model:             modelToUse,
		SystemPrompt:      input.SystemInstruction,
		ThinkingEnabled:   thinkingEnabled,
		ReasoningEffort:   reasoningEffort,
		ServiceTier:       input.ServiceTier,
		FastMode:          input.FastMode,
		MaxTokens:         maxTokens,
		Temperature:       temperature,
		TaskKey:           input.TaskKey,
		RequestID:         input.RunID,
		ExecutionKey:      "agent/" + input.ExecutionKey,
		ToolChoice:        input.ToolChoice,
		ParallelToolCalls: input.ParallelToolCalls,
	}
	appendModelMessages := func(src []agentdomain.ModelMessage) {
		for _, msg := range src {
			chatMsg := llmdomain.ChatMessage{
				Role:       msg.Role,
				Content:    msg.Content,
				ToolCallID: msg.ToolCallID,
				Name:       msg.ToolName,
			}
			for _, tc := range msg.ToolCalls {
				chatMsg.ToolCalls = append(chatMsg.ToolCalls, llmdomain.ToolCall{
					ID:   tc.ID,
					Type: "function",
					Function: llmdomain.ToolCallFunction{
						Name:      tc.Name,
						Arguments: tc.Arguments,
					},
				})
			}
			request.Messages = append(request.Messages, chatMsg)
		}
	}
	// Preserve an immutable prompt prefix for upstream Prompt Cache hits:
	// 1. cross-run history -> 2. static user instruction -> 3. append-only step messages -> 4. volatile tail context.
	appendModelMessages(input.Messages)
	if strings.TrimSpace(input.UserInstruction) != "" {
		request.Messages = append(request.Messages, llmdomain.ChatMessage{Role: llmdomain.ChatMessageRoleUser, Content: input.UserInstruction})
	}
	appendModelMessages(input.StepMessages)
	if strings.TrimSpace(input.ContextText) != "" {
		request.Messages = append(request.Messages, llmdomain.ChatMessage{Role: llmdomain.ChatMessageRoleUser, Content: input.ContextText})
	}
	for _, tool := range input.Tools {
		description := tool.Title
		if tool.ToolKey == agentdomain.ClarificationToolKey {
			description = buildClarificationToolDescription(tool.Title)
		}
		request.Tools = append(request.Tools, llmdomain.Tool{
			Type: "function",
			Function: llmdomain.ToolFunction{
				Name:        tool.ToolKey,
				Description: description,
				Parameters:  tool.InputSchema,
			},
		})
	}
	sort.Slice(request.Tools, func(i, j int) bool {
		return request.Tools[i].Function.Name < request.Tools[j].Function.Name
	})
	return request
}

// ListSettledAgentUsage scans settled LLM receipts independently of Run state.
func (g *AgentTaskModelGateway) ListSettledAgentUsage(ctx context.Context, after string, limit int) ([]agentdomain.ModelSettledUsage, error) {
	if g == nil || g.catalog == nil {
		return nil, errors.New("agent usage sweep is not configured")
	}
	rows, err := g.catalog.ListSettledAgentOperations(ctx, after, limit)
	if err != nil {
		return nil, err
	}
	out := make([]agentdomain.ModelSettledUsage, 0, len(rows))
	for _, row := range rows {
		key, ok := strings.CutPrefix(row.OperationKey, "agent/")
		if !ok {
			return nil, errors.New("unexpected agent usage operation")
		}
		node, index, ok := strings.Cut(key, "/")
		if !ok || !scope.ValidID(node) {
			return nil, errors.New("invalid agent usage node")
		}
		iteration, err := strconv.Atoi(index)
		if err != nil || iteration < 0 || iteration > 15 {
			return nil, errors.New("invalid agent usage iteration")
		}
		usage := row.Usage
		out = append(out, agentdomain.ModelSettledUsage{
			Cursor: row.Cursor, TenantID: row.TenantID, NodeID: node,
			Output: agentReceiptOutput(&usage),
		})
	}
	return out, nil
}

// RecoverUsage reads the original operation's ledger only. It never invokes a
// model, executes a tool, or turns an interrupted response into author content.
func (g *AgentTaskModelGateway) RecoverUsage(ctx context.Context, tenantID, executionKey string) (*agentdomain.ModelGenerateOutput, error) {
	if g == nil || g.catalog == nil {
		return nil, errors.New("agent usage recovery is not configured")
	}
	receipt, err := g.catalog.FindOperationUsage(ctx, tenantID, "agent/"+executionKey)
	if err != nil || receipt == nil {
		return nil, err
	}
	return agentReceiptOutput(receipt), nil
}

func agentReceiptOutput(receipt *llmdomain.Usage) *agentdomain.ModelGenerateOutput {
	return &agentdomain.ModelGenerateOutput{
		InputTokens:    receipt.InputTokens,
		OutputTokens:   receipt.OutputTokens,
		CachedTokens:   receipt.CachedInputTokens,
		CostMicros:     receipt.CostMicros,
		ModelUsed:      receipt.ModelID,
		Estimated:      receipt.Estimated,
		UsageReceiptID: &receipt.ID,
	}
}

func (g *AgentTaskModelGateway) ResolvePolicy(ctx context.Context, tenantID, taskKey string) (string, error) {
	if g == nil || g.catalog == nil {
		return "", errors.New("agent policy resolver is not configured")
	}
	return g.catalog.CurrentPolicyVersion(ctx, tenantID, strings.TrimSpace(taskKey))
}

// RecordPolicyVersionReference forwards the agent-owned pin to the LLM
// catalog so deletion refusal never needs to read Agent private tables.
func (g *AgentTaskModelGateway) RecordPolicyVersionReference(ctx context.Context, tenantID, policyVersionID, referenceKind, referenceID string) error {
	if g == nil || g.catalog == nil {
		return errors.New("agent policy resolver is not configured")
	}
	return g.catalog.RecordPolicyVersionReference(ctx, tenantID, policyVersionID, referenceKind, referenceID)
}

func (g *AgentTaskModelGateway) ResolvePolicySnapshot(ctx context.Context, tenantID, taskKey string) (agentdomain.NovelGuidePolicySnapshot, error) {
	if g == nil || g.catalog == nil {
		return agentdomain.NovelGuidePolicySnapshot{}, errors.New("agent policy resolver is not configured")
	}
	policy, err := g.catalog.CurrentPolicySnapshot(ctx, tenantID, taskKey)
	if err != nil {
		return agentdomain.NovelGuidePolicySnapshot{}, err
	}
	return agentdomain.NovelGuidePolicySnapshot{
		VersionID: policy.VersionID, ModelName: policy.ModelName,
		MaxOutputTokens: policy.MaxOutputTokens, Temperature: policy.Temperature,
	}, nil
}

// ValidateModelPreference verifies that user-configured preference models exist, are enabled, and support requested thinking/service capabilities.
func (g *AgentTaskModelGateway) ValidateModelPreference(ctx context.Context, tenantID, modelID, expectedModelType, reasoningEffort, serviceTier string) error {
	if g == nil || g.catalog == nil || strings.TrimSpace(modelID) == "" {
		return nil
	}
	model, err := g.catalog.ResolveEnabledModel(ctx, tenantID, strings.TrimSpace(modelID))
	if err != nil {
		return err
	}
	if expectedModelType != "" && !strings.EqualFold(strings.TrimSpace(model.ModelType), expectedModelType) {
		return agentdomain.ErrValidationFailed(map[string]any{
			"reason":   "model_type mismatch",
			"model_id": modelID,
			"expected": expectedModelType,
			"actual":   model.ModelType,
		})
	}
	effort := strings.ToLower(strings.TrimSpace(reasoningEffort))
	if effort != "" && effort != "off" && len(model.Capabilities) > 0 && !model.HasCapability("reasoning") {
		return agentdomain.ErrValidationFailed(map[string]any{
			"reason":           "selected model does not support reasoning_effort",
			"reasoning_effort": reasoningEffort,
		})
	}
	_ = serviceTier
	return nil
}

func resolveAgentTool(name string, tools []agentdomain.ToolView) (string, string) {
	for _, tool := range tools {
		if tool.ToolKey == name || tool.Title == name {
			return tool.ToolKey, tool.CurrentVersionID
		}
	}
	return name, ""
}

func buildClarificationToolDescription(title string) string {
	base := strings.TrimSpace(title)
	if base == "" {
		base = "向作者澄清"
	}
	return base + `。调用规范（必须严格遵守）：
1. 必须单独调用此工具，不得与任何其他工具在同一轮并发调用。
2. 当需要同时确认 2~6 个关联问题时，请使用 questions 数组在一次调用中全部发给作者（避免多轮频繁打断），每项包含：id（如 "q1"）、tab_label（<=12字的简短标签）、prompt（清晰问题说明）、response_schema 与 options；可选在顶层 context_summary（<=2000字）补充整体背景。
3. 单题提问时，title_key、help_key 与 options[].label_key 仅允许 ASCII 标识符 ^[a-zA-Z0-9_.-]{1,160}$（例如 "agentQuestion.title"、"agentQuestion.help"、"option_1"）；面向作者的说明写入 context_summary，选项文案写入 options[].value（<=200字）。
4. 每道题的 response_schema 仅允许三种形态，且禁止额外键：
   - 自由文本：{"type":"string","minLength":1,"maxLength":2000}，同时 options 为 []；
   - 单选：{"type":"string","enum":["选项A","选项B"]}（2~20项），与 options[].value 一致；
   - 多选：{"type":"array","uniqueItems":true,"items":{"type":"string","enum":["选项A","选项B"]},"minItems":1,"maxItems":2}，与 options[].value 一致。
5. 单选与多选题会自动在前端提供「其他，自行填写」自定义输入框，因此无需在 options 中额外编造“其他（请自填）”占位选项。
6. 面向作者自然表达（严禁泄漏术语）：context_summary、prompt 与 options 文案中严禁出现内部标签或代码标识（如 <novel_meta>、《novel_meta》、worldview_facts、knowledge_docs、novel_outline、ask_user、node_id、entity_id 等），请统一改用自然中文（如“作品简介/作品信息”“全书大纲”“世界观设定”“置顶资料”）。`
}

func tokenInput(usage *llmdomain.TokenUsage) int {
	if usage == nil {
		return 0
	}
	if usage.InputTokens > 0 {
		return usage.InputTokens
	}
	return usage.PromptTokens
}

func tokenOutput(usage *llmdomain.TokenUsage) int {
	if usage == nil {
		return 0
	}
	if usage.OutputTokens > 0 {
		return usage.OutputTokens
	}
	return usage.CompletionTokens
}

func tokenCached(usage *llmdomain.TokenUsage) int {
	if usage == nil {
		return 0
	}
	if usage.CachedTokens > 0 {
		return usage.CachedTokens
	}
	return usage.PromptCacheHitTokens
}
