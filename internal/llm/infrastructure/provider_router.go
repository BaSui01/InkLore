package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
	"InkLore/internal/platform/logger"
)

const (
	breakerFailureThreshold = 3
	breakerCooldownDuration = 60 * time.Second
)

type keyBreakerState struct {
	consecutiveErrors int
	openUntil         time.Time
}

type channelBreakerState struct {
	keys       map[string]*keyBreakerState
	tripsTotal int
}

type ProviderRouter struct {
	mu        sync.RWMutex
	client    *http.Client
	apiKey    string
	baseURL   string
	provider  string
	protocol  string
	isLiveAPI bool
	config    domain.RuntimeConfig
	// usageRecorder 为可选的调用用量审计落库（INK-018）；未注入时不记录。
	usageRecorder domain.UsageRecorder
	// metricsRecorder 为可选的进程内指标消费者（INK-056）；未注入时不记录。
	// 与审计解耦：没有数据库时指标依然可用。
	metricsRecorder        domain.MetricsRecorder
	tenantResolver         TenantChannelResolver
	tenantDispatchResolver func(context.Context, domain.TextGenerationRequest) (TenantChannelTarget, error)
	breakerMu              sync.RWMutex
	breakers               map[string]*channelBreakerState
}

func NewProviderRouter() *ProviderRouter {
	protocol, apiKey, baseURL := configuredProvider()
	provider := protocol

	isLive := apiKey != ""
	initialModel := ""

	if !isLive {
		logger.Info("初始化模型 Provider Router（等待管理员数据库渠道配置注入）")
	}

	return &ProviderRouter{
		client: &http.Client{
			Timeout:       90 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
		},
		apiKey:    apiKey,
		baseURL:   strings.TrimRight(baseURL, "/"),
		provider:  provider,
		protocol:  protocol,
		isLiveAPI: isLive,
		config: domain.RuntimeConfig{
			ActiveModel:        initialModel,
			DefaultTemperature: 0.7,
			BaseURL:            baseURL,
			ProviderType:       provider,
			StreamEnabled:      true,
		},
	}
}

func (r *ProviderRouter) GetRuntimeConfig(ctx context.Context) domain.RuntimeConfig {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.config
}

func (r *ProviderRouter) UpdateRuntimeConfig(ctx context.Context, cfg domain.RuntimeConfig) domain.RuntimeConfig {
	r.mu.Lock()
	defer r.mu.Unlock()
	if cfg.ActiveModel != "" {
		r.config.ActiveModel = cfg.ActiveModel
	}
	if cfg.DefaultTemperature > 0 {
		r.config.DefaultTemperature = cfg.DefaultTemperature
	}
	if cfg.BaseURL != "" {
		r.config.BaseURL = cfg.BaseURL
		r.baseURL = strings.TrimRight(cfg.BaseURL, "/")
	}
	if cfg.ProviderType != "" {
		r.config.ProviderType = cfg.ProviderType
		r.protocol = normalizeProtocol(cfg.ProviderType)
	}
	r.config.StreamEnabled = cfg.StreamEnabled
	return r.config
}

func (r *ProviderRouter) GetProviderInfo(ctx context.Context) domain.ProviderInfo {
	if r.isLiveAPI {
		return domain.ProviderInfo{
			Name:         r.provider,
			Type:         r.protocol,
			IsLiveAPI:    true,
			DefaultModel: r.config.ActiveModel,
			Capabilities: []string{"text", "stream", "structured_output"},
		}
	}
	return domain.ProviderInfo{
		Name:         "未配置模型 Provider",
		Type:         "none",
		IsLiveAPI:    false,
		DefaultModel: "",
		Capabilities: []string{},
	}
}

// BreakerSnapshot 返回按渠道聚合的密钥级熔断快照。
//
// 供 /metrics 与 /v1/llm/routes/breakers 采集使用：返回渠道名与计数，不含密钥明文。
func (r *ProviderRouter) BreakerSnapshot() []domain.ChannelBreakerSnapshot {
	if r == nil {
		return nil
	}
	now := time.Now()
	r.breakerMu.RLock()
	defer r.breakerMu.RUnlock()
	if len(r.breakers) == 0 {
		return nil
	}
	out := make([]domain.ChannelBreakerSnapshot, 0, len(r.breakers))
	for ch, st := range r.breakers {
		openKeys := 0
		for _, ks := range st.keys {
			if now.Before(ks.openUntil) {
				openKeys++
			}
		}
		out = append(out, domain.ChannelBreakerSnapshot{
			Channel:    ch,
			Keys:       len(st.keys),
			OpenKeys:   openKeys,
			TripsTotal: uint64(st.tripsTotal),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Channel < out[j].Channel })
	return out
}

func (r *ProviderRouter) Generate(ctx context.Context, req domain.GenerateRequest) (domain.GenerateResult, error) {
	if r == nil || !r.isLiveAPI {
		return domain.GenerateResult{}, domain.ErrProviderNotConfigured
	}
	chatReq := domain.TextGenerationRequest{
		Model:        req.Model,
		SystemPrompt: req.SystemPrompt,
		Messages:     toChatMessages(req.Messages),
		Temperature:  req.Temperature,
		MaxTokens:    req.MaxTokens,
		RequestID:    req.RequestID,
		TaskKey:      req.TaskKey,
	}
	resp, err := r.GenerateChat(ctx, chatReq)
	if err != nil {
		return domain.GenerateResult{}, err
	}
	var usage domain.GenerationUsage
	if resp.Usage != nil {
		usage = domain.GenerationUsage{
			InputTokens:  resp.Usage.InputTokens,
			OutputTokens: resp.Usage.OutputTokens,
			TotalTokens:  resp.Usage.TotalTokens,
			CachedTokens: resp.Usage.CachedTokens,
		}
		if usage.InputTokens == 0 {
			usage.InputTokens = resp.Usage.PromptTokens
		}
		if usage.OutputTokens == 0 {
			usage.OutputTokens = resp.Usage.CompletionTokens
		}
	}
	return domain.GenerateResult{
		Content: resp.Content,
		Model:   resp.Model,
		Usage:   usage,
	}, nil
}

func (r *ProviderRouter) GenerateStream(ctx context.Context, req domain.GenerateRequest, onChunk domain.StreamChunkHandler) error {
	chatReq := domain.TextGenerationRequest{
		Model:        req.Model,
		SystemPrompt: req.SystemPrompt,
		Messages:     toChatMessages(req.Messages),
		Temperature:  req.Temperature,
		MaxTokens:    req.MaxTokens,
		RequestID:    req.RequestID,
		TaskKey:      req.TaskKey,
		OnTextChunk:  onChunk,
	}
	return r.GenerateChatStream(ctx, chatReq)
}

func (r *ProviderRouter) GenerateEventsStream(ctx context.Context, req domain.GenerateRequest, onEvent domain.StreamEventHandler) error {
	var doneOnce sync.Once
	emitDone := func(usage *domain.GenerationUsage) {
		doneOnce.Do(func() {
			_ = onEvent(domain.StreamEvent{
				Type:  domain.StreamEventDone,
				Usage: usage,
			})
		})
	}

	chatReq := domain.TextGenerationRequest{
		Model:        req.Model,
		SystemPrompt: req.SystemPrompt,
		Messages:     toChatMessages(req.Messages),
		Temperature:  req.Temperature,
		MaxTokens:    req.MaxTokens,
		RequestID:    req.RequestID,
		TaskKey:      req.TaskKey,
		OnReasoningChunk: func(chunk string) error {
			return onEvent(domain.StreamEvent{
				Type:  domain.StreamEventThink,
				Delta: chunk,
			})
		},
		OnTextChunk: func(chunk string) error {
			return onEvent(domain.StreamEvent{
				Type:  domain.StreamEventMessage,
				Delta: chunk,
			})
		},
		OnToolCalls: func(calls []domain.ToolCall) {
			for _, call := range calls {
				_ = onEvent(domain.StreamEvent{
					Type:       domain.StreamEventToolCall,
					ToolCallID: call.ID,
					ToolName:   call.Function.Name,
					ToolArgs:   call.Function.Arguments,
				})
			}
		},
		OnUsage: func(u *domain.TokenUsage) {
			if u != nil {
				emitDone(&domain.GenerationUsage{
					InputTokens:  u.PromptTokens,
					OutputTokens: u.CompletionTokens,
					TotalTokens:  u.TotalTokens,
					CachedTokens: u.CachedTokens,
				})
			}
		},
	}

	err := r.GenerateChatStream(ctx, chatReq)
	emitDone(nil)
	return err
}

func toChatMessages(messages []domain.Message) []domain.ChatMessage {
	res := make([]domain.ChatMessage, 0, len(messages))
	for _, m := range messages {
		res = append(res, domain.ChatMessage{Role: m.Role, Content: m.Content})
	}
	return res
}

func (r *ProviderRouter) GenerateChatStream(ctx context.Context, req domain.TextGenerationRequest) (err error) {
	if r == nil || !r.isLiveAPI {
		return domain.ErrProviderNotConfigured
	}

	target, model, targetErr := r.resolveChatTarget(ctx, req)
	if targetErr != nil {
		return targetErr
	}
	if capErr := validateChatTargetCapabilities(target, req); capErr != nil {
		return capErr
	}
	if nativeProtocol(target.protocol) {
		return r.generateNativeChatStream(ctx, target, req, model)
	}

	startedAt := time.Now()
	var finalUsage *domain.TokenUsage
	defer func() {
		r.recordUpstream(target, err)
		inputTokens, outputTokens := 0, 0
		if finalUsage != nil {
			inputTokens = finalUsage.PromptTokens
			outputTokens = finalUsage.CompletionTokens
		}
		r.recordUsage(ctx, req.RequestID, req.TaskKey, model, target, startedAt, inputTokens, outputTokens, err)
	}()

	payload, buildErr := buildOpenAIChatRequest(target, model, req, true)
	if buildErr != nil {
		return buildErr
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return platformerr.Internal("llm_marshal_failed", "llm.generation_failed", err.Error())
	}

	httpReq, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(target.baseURL, "/")+"/chat/completions", bytes.NewReader(bodyBytes))
	if err != nil {
		return platformerr.Internal("llm_request_failed", "llm.generation_failed", err.Error())
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+target.apiKey)
	httpReq.Header.Set("Accept", "text/event-stream")

	resp, err := r.client.Do(httpReq)
	if err != nil {
		return platformerr.Internal("llm_call_failed", "llm.generation_failed", err.Error())
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return platformerr.Wrap(parseUpstreamHTTPError(resp), http.StatusInternalServerError, "upstream_error", "llm.generation_failed", resp.StatusCode)
	}

	finalUsage, err = decodeOpenAIChatStream(ctx, resp.Body, req)
	return err
}

// upstreamStatusError 携带上游 HTTP 状态码。
//
// 它同时满足 llm/domain/gateway 的 httpStatusCarrier 与 llm/ports.HTTPStatusError，
// 是 ClassifyExecutionError 能把 5xx 归类为"可重试/上游不可用"的前提，
// 也是密钥级熔断能够累加计数的前提。
func newUpstreamStatusError(status int, reason string) error {
	reason = logger.SanitizeTransportErrorMessage(reason)
	if reason == "" {
		reason = http.StatusText(status)
	}
	return &upstreamStatusError{status: status, reason: reason}
}

type upstreamStatusError struct {
	reason string
	status int
}

func (e *upstreamStatusError) Error() string {
	return fmt.Sprintf("上游返回 %d %s", e.status, e.reason)
}

// ProviderHTTPStatus 返回上游 HTTP 状态码。
func (e *upstreamStatusError) ProviderHTTPStatus() int {
	return e.status
}

// upstreamTarget 描述一次上游调用最终落到的渠道与密钥。
type upstreamTarget struct {
	baseURL                  string
	apiKey                   string
	channel                  string
	channelID                int64
	channelUUID              string
	keyUUID                  string
	leaseID                  int64
	managed                  bool
	protocol                 string
	capabilities             []string
	modelType                string
	metadata                 map[string]any
	embeddingDimensions      *int64
	supportedThinkingEfforts []string
}

func upstreamTargetFromTenant(resolved TenantChannelTarget) (upstreamTarget, error) {
	protocol := normalizeProtocol(resolved.Protocol)
	baseURL := strings.TrimRight(strings.TrimSpace(resolved.BaseURL), "/")
	apiKey := strings.TrimSpace(resolved.APIKey)
	upstreamModel := strings.TrimSpace(resolved.UpstreamModel)
	if baseURL == "" || apiKey == "" || upstreamModel == "" || protocol == "" {
		return upstreamTarget{}, domain.ErrChannelUnavailable
	}
	return upstreamTarget{
		baseURL:                  baseURL,
		apiKey:                   apiKey,
		channel:                  resolved.ChannelID,
		channelUUID:              resolved.ChannelID,
		keyUUID:                  resolved.KeyID,
		leaseID:                  -1,
		protocol:                 protocol,
		capabilities:             resolved.Capabilities,
		modelType:                resolved.ModelType,
		metadata:                 resolved.Metadata,
		embeddingDimensions:      resolved.EmbeddingDimensions,
		supportedThinkingEfforts: resolved.SupportedThinkingEfforts,
	}, nil
}

// SetTenantResolver selects a channel using an authenticated tenant and exact model ID.
func (r *ProviderRouter) SetTenantResolver(resolver TenantChannelResolver) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tenantResolver = resolver
	if resolver != nil {
		r.isLiveAPI = true
	}
}

// resolveChatTarget never falls back to global credentials for tenant-bound work.
func (r *ProviderRouter) resolveChatTarget(ctx context.Context, req domain.TextGenerationRequest) (upstreamTarget, string, error) {
	if r == nil {
		return upstreamTarget{}, "", domain.ErrProviderNotConfigured
	}
	if req.Dispatch == nil {
		if dispatch := domain.GatewayDispatchFromContext(ctx); dispatch != nil {
			req.Dispatch = dispatch
		}
	}
	if req.TenantID != "" || req.ModelID != "" || req.PolicyVersionID != "" || req.Dispatch != nil {
		if r.tenantDispatchResolver != nil {
			resolved, err := r.tenantDispatchResolver(ctx, req)
			if err != nil {
				return upstreamTarget{}, "", err
			}
			target, err := upstreamTargetFromTenant(resolved)
			if err != nil {
				return upstreamTarget{}, "", err
			}
			return target, strings.TrimSpace(resolved.UpstreamModel), nil
		}
		if strings.TrimSpace(req.TenantID) == "" || strings.TrimSpace(req.ModelID) == "" || r.tenantResolver == nil {
			return upstreamTarget{}, "", domain.ErrChannelUnavailable
		}
		resolved, err := r.tenantResolver(ctx, req.TenantID, req.ModelID)
		if err != nil {
			return upstreamTarget{}, "", err
		}
		target, err := upstreamTargetFromTenant(resolved)
		if err != nil {
			return upstreamTarget{}, "", err
		}
		return target, strings.TrimSpace(resolved.UpstreamModel), nil
	}
	if r.tenantDispatchResolver != nil || r.tenantResolver != nil {
		return upstreamTarget{}, "", domain.ErrChannelUnavailable
	}
	target, err := r.resolveUpstream(ctx, req.Model)
	if err != nil {
		return upstreamTarget{}, "", err
	}
	if normalizeProtocol(target.protocol) == "" {
		return upstreamTarget{}, "", domain.ErrPolicy
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		return upstreamTarget{}, "", platformerr.New(http.StatusBadRequest, "llm_model_required", "llm.invalid_request")
	}
	return target, model, nil
}

func (r *ProviderRouter) resolveUpstream(ctx context.Context, _ ...string) (upstreamTarget, error) {
	if r == nil {
		return upstreamTarget{}, domain.ErrProviderNotConfigured
	}
	// Preserve chat_test.go compatibility ONLY when an explicit test server
	// is configured on ProviderRouter without tenant resolvers; zero legacy pool/env fallback.
	if r.isLiveAPI && r.apiKey != "" && r.baseURL != "" && r.tenantDispatchResolver == nil && r.tenantResolver == nil {
		return upstreamTarget{
			baseURL:  strings.TrimRight(r.baseURL, "/"),
			apiKey:   r.apiKey,
			leaseID:  -1,
			protocol: normalizeProtocol(r.protocol),
		}, nil
	}
	return upstreamTarget{}, domain.ErrProviderNotConfigured
}

// SetTenantDispatchResolver installs the selected, PG-verified tenant route.
func (r *ProviderRouter) SetTenantDispatchResolver(resolver func(context.Context, domain.TextGenerationRequest) (TenantChannelTarget, error)) {
	r.tenantDispatchResolver = resolver
	if resolver != nil {
		r.isLiveAPI = true
	}
}

// recordUpstream 回报上游调用结果并更新密钥级熔断状态。
func (r *ProviderRouter) recordUpstream(target upstreamTarget, err error) {
	if r == nil {
		return
	}
	channelID := strings.TrimSpace(target.channelUUID)
	if channelID == "" {
		channelID = strings.TrimSpace(target.channel)
	}
	if channelID == "" {
		channelID = "direct"
	}
	keyID := strings.TrimSpace(target.keyUUID)
	if keyID == "" {
		keyID = "default"
	}

	now := time.Now()
	r.breakerMu.Lock()
	defer r.breakerMu.Unlock()
	if r.breakers == nil {
		r.breakers = make(map[string]*channelBreakerState)
	}
	chState, ok := r.breakers[channelID]
	if !ok {
		chState = &channelBreakerState{keys: make(map[string]*keyBreakerState)}
		r.breakers[channelID] = chState
	}
	ks, ok := chState.keys[keyID]
	if !ok {
		ks = &keyBreakerState{}
		chState.keys[keyID] = ks
	}
	if err == nil {
		ks.consecutiveErrors = 0
		ks.openUntil = time.Time{}
		return
	}
	if !isBreakerFailure(err) {
		return
	}
	ks.consecutiveErrors++
	if ks.consecutiveErrors >= breakerFailureThreshold {
		if !now.Before(ks.openUntil) {
			chState.tripsTotal++
		}
		ks.openUntil = now.Add(breakerCooldownDuration)
	}
}

func isBreakerFailure(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	var statusErr interface{ ProviderHTTPStatus() int }
	if errors.As(err, &statusErr) {
		code := statusErr.ProviderHTTPStatus()
		return code == http.StatusTooManyRequests || code >= 500
	}
	return errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "llm_call_failed")
}

// recordUsage 记录一次上游调用的用量（尽力而为）。
//
// 之所以放在上游调用路径而不是网关层：只有这里才知道真正落到了哪个渠道、
// 耗时多少、以及 token 的真实来源。非流式、流式、工具调用三条路径共用本方法。
func (r *ProviderRouter) recordUsage(
	ctx context.Context,
	requestID string,
	taskKey string,
	model string,
	target upstreamTarget,
	startedAt time.Time,
	inputTokens int,
	outputTokens int,
	callErr error,
) {
	if r == nil {
		return
	}
	status := domain.UsageStatusSucceeded
	errorText := ""
	if callErr != nil {
		status = domain.UsageStatusFailed
		errorText = callErr.Error()
	}
	latency := time.Since(startedAt).Milliseconds()
	if latency < 0 {
		latency = 0
	}
	// 进程内指标（INK-056）：与审计落库解耦，无数据库时同样可用。
	if r.metricsRecorder != nil {
		r.metricsRecorder.RecordCall(domain.CallMetric{
			Model:        strings.TrimSpace(model),
			ModelType:    target.modelType,
			Channel:      target.channel,
			ChannelID:    target.channelID,
			Status:       status,
			LatencyMS:    latency,
			InputTokens:  inputTokens,
			OutputTokens: outputTokens,
		})
	}
	if r.usageRecorder == nil {
		return
	}
	r.usageRecorder.Record(ctx, domain.UsageRecord{
		RequestID:    strings.TrimSpace(requestID),
		TaskKey:      strings.TrimSpace(taskKey),
		Model:        strings.TrimSpace(model),
		ChannelID:    target.channelID,
		InputTokens:  inputTokens,
		OutputTokens: outputTokens,
		LatencyMS:    latency,
		Status:       status,
		ErrorText:    errorText,
	})
}

// SetMetricsRecorder 注入进程内指标消费者（组合根调用）。
//
// 与 SetUsageRecorder 同样采用 setter：指标是可观测性能力，不是模型调用的必需依赖。
func (r *ProviderRouter) SetMetricsRecorder(recorder domain.MetricsRecorder) {
	if r == nil {
		return
	}
	r.metricsRecorder = recorder
}

// SetUsageRecorder 注入用量记录器（组合根调用）。
//
// 采用 setter 而不是构造参数：ProviderRouter 在无数据库的开发环境仍需可用，
// 审计是可选能力而非必需依赖。
func (r *ProviderRouter) SetUsageRecorder(recorder domain.UsageRecorder) {
	if r == nil {
		return
	}
	r.usageRecorder = recorder
}
