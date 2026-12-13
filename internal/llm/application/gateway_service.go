package application

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"InkLore/internal/llm/domain"
	platformerr "InkLore/internal/platform/errors"
	"InkLore/internal/platform/logger"
)

func truncateLogString(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if maxLen <= 0 || len(s) <= maxLen {
		return s
	}
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	return string(runes[:maxLen]) + "..."
}

func logModelInvocation(ctx context.Context, modelType, model, taskKey, reasoningEffort, serviceTier string, fastMode bool, startedAt time.Time, inTok, outTok int, rawErr, publicErr error) {
	status := "succeeded"
	errMsg := ""
	upstreamStatus := 0
	upstreamErr := ""
	if publicErr != nil {
		status = "failed"
		errMsg = publicErr.Error()
	} else if rawErr != nil {
		status = "failed"
		errMsg = rawErr.Error()
	}
	var upstream domain.HTTPStatusError
	if rawErr != nil && errors.As(rawErr, &upstream) {
		upstreamStatus = upstream.ProviderHTTPStatus()
		upstreamErr = truncateLogString(upstream.Error(), 500)
	}
	attrs := []any{
		"model_type", modelType,
		"model", model,
		"task_key", taskKey,
		"reasoning_effort", reasoningEffort,
		"service_tier", serviceTier,
		"fast_mode", fastMode,
		"duration_ms", time.Since(startedAt).Milliseconds(),
		"input_tokens", inTok,
		"output_tokens", outTok,
		"status", status,
		"error", errMsg,
	}
	if upstreamStatus > 0 {
		attrs = append(attrs, "upstream_status", upstreamStatus, "upstream_error", upstreamErr)
	}
	logger.FromContext(ctx).Info("llm_model_invocation", attrs...)
}

// GatewayService 编排 LLM 的核心用例。
type GatewayService struct {
	gateway domain.Gateway
	runtime *GatewayRuntime
}

func NewGatewayService(gateway domain.Gateway) *GatewayService {
	return &GatewayService{gateway: gateway}
}

func (s *GatewayService) Generate(ctx context.Context, request domain.GenerateRequest) (domain.GenerateResult, error) {
	if s == nil || s.gateway == nil {
		return domain.GenerateResult{}, providerNotConfiguredError()
	}
	if s.runtime != nil || strings.TrimSpace(request.TaskKey) != "" {
		return domain.GenerateResult{}, budgetPublic(domain.ErrCapacityUnavailable)
	}
	result, err := s.gateway.Generate(ctx, request)
	if err != nil {
		return domain.GenerateResult{}, normalizeProviderError(err)
	}
	return result, nil
}

func (s *GatewayService) GenerateStream(ctx context.Context, request domain.GenerateRequest, onChunk domain.StreamChunkHandler) error {
	if s == nil || s.gateway == nil {
		return providerNotConfiguredError()
	}
	if s.runtime != nil || strings.TrimSpace(request.TaskKey) != "" {
		return budgetPublic(domain.ErrCapacityUnavailable)
	}
	return normalizeProviderError(s.gateway.GenerateStream(ctx, request, onChunk))
}

func (s *GatewayService) GenerateEventsStream(ctx context.Context, request domain.GenerateRequest, onEvent domain.StreamEventHandler) error {
	if s == nil || s.gateway == nil {
		return providerNotConfiguredError()
	}
	if s.runtime != nil || strings.TrimSpace(request.TaskKey) != "" {
		return budgetPublic(domain.ErrCapacityUnavailable)
	}
	return normalizeProviderError(s.gateway.GenerateEventsStream(ctx, request, onEvent))
}

func hasTenantBinding(tenantID, modelID, policyVersionID, executionKey string) bool {
	return strings.TrimSpace(tenantID) != "" ||
		strings.TrimSpace(modelID) != "" ||
		strings.TrimSpace(policyVersionID) != "" ||
		strings.TrimSpace(executionKey) != ""
}

func (s *GatewayService) Embeddings(ctx context.Context, request domain.EmbeddingRequest) (domain.EmbeddingResult, error) {
	started := time.Now()
	if s == nil || s.gateway == nil {
		return domain.EmbeddingResult{}, providerNotConfiguredError()
	}
	embedder, ok := s.gateway.(domain.EmbeddingGateway)
	if !ok {
		err := platformerr.Internal(
			"llm_embeddings_unavailable",
			"llm.generation_failed",
			"embeddings are not available on the current gateway",
		)
		logModelInvocation(ctx, domain.ModelTypeEmbedding, request.Model, "embedding", "", "", false, started, 0, 0, err, err)
		return domain.EmbeddingResult{}, err
	}
	var (
		res    domain.EmbeddingResult
		rawErr error
		err    error
	)
	switch {
	case s.runtime != nil:
		res, rawErr = s.runtime.embed(ctx, embedder, request)
		err = runtimePublicError(rawErr)
	case hasTenantBinding(request.TenantID, request.ModelID, request.PolicyVersionID, request.ExecutionKey):
		err = budgetPublic(domain.ErrCapacityUnavailable)
		rawErr = err
	default:
		res, err = embedder.Embeddings(ctx, request)
		rawErr = err
	}
	logModelInvocation(ctx, domain.ModelTypeEmbedding, request.Model, "embedding", "", "", false, started, len(request.Inputs), len(res.Vectors), rawErr, err)
	return res, err
}

// GenerateImage 执行文生图或图生图调用。
func (s *GatewayService) GenerateImage(ctx context.Context, request domain.ImageGenerationRequest) (domain.ImageGenerationResponse, error) {
	started := time.Now()
	if s == nil || s.gateway == nil {
		return domain.ImageGenerationResponse{}, providerNotConfiguredError()
	}
	imageGateway, ok := s.gateway.(domain.ImageGateway)
	if !ok {
		err := platformerr.Internal(
			"llm_image_unavailable",
			"llm.capability_mismatch",
			"current gateway does not support image generation",
		)
		logModelInvocation(ctx, domain.ModelTypeImage, request.Model, request.TaskKey, "", "", false, started, 0, 0, err, err)
		return domain.ImageGenerationResponse{}, err
	}
	var (
		res    domain.ImageGenerationResponse
		rawErr error
		err    error
	)
	switch {
	case s.runtime != nil:
		res, rawErr = s.runtime.generateImage(ctx, imageGateway, request)
		err = runtimePublicError(rawErr)
	case hasTenantBinding(request.TenantID, request.ModelID, request.PolicyVersionID, request.ExecutionKey):
		err = budgetPublic(domain.ErrCapacityUnavailable)
		rawErr = err
	default:
		res, err = imageGateway.GenerateImage(ctx, request)
		rawErr = err
	}
	inTok, outTok := 0, 0
	if res.Usage != nil {
		inTok, outTok = res.Usage.InputTokens, res.Usage.OutputTokens
	}
	logModelInvocation(ctx, domain.ModelTypeImage, request.Model, request.TaskKey, "", "", false, started, inTok, outTok, rawErr, err)
	return res, err
}

// Rerank 执行检索重排模型调用并记录结构化审计日志。
func (s *GatewayService) Rerank(ctx context.Context, request domain.RerankRequest) (domain.RerankResult, error) {
	started := time.Now()
	if s == nil || s.gateway == nil {
		return domain.RerankResult{}, providerNotConfiguredError()
	}
	reranker, ok := s.gateway.(domain.RerankGateway)
	if !ok {
		err := platformerr.Internal(
			"llm_rerank_unavailable",
			"llm.capability_mismatch",
			"current gateway does not support rerank models",
		)
		logModelInvocation(ctx, domain.ModelTypeRerank, request.Model, request.TaskKey, "", "", false, started, len(request.Documents), 0, err, err)
		return domain.RerankResult{}, err
	}
	var (
		res    domain.RerankResult
		rawErr error
		err    error
	)
	switch {
	case s.runtime != nil:
		res, rawErr = s.runtime.rerank(ctx, reranker, request)
		err = runtimePublicError(rawErr)
	case hasTenantBinding(request.TenantID, request.ModelID, request.PolicyVersionID, request.ExecutionKey):
		err = budgetPublic(domain.ErrCapacityUnavailable)
		rawErr = err
	default:
		res, err = reranker.Rerank(ctx, request)
		rawErr = err
	}
	inTok, outTok := len(request.Documents), len(res.Results)
	if res.Usage != nil {
		inTok, outTok = res.Usage.InputTokens, res.Usage.OutputTokens
	}
	logModelInvocation(ctx, domain.ModelTypeRerank, request.Model, request.TaskKey, "", "", false, started, inTok, outTok, rawErr, err)
	return res, err
}

// Decide 执行轻量决策/路由模型调用并记录结构化审计日志。
func (s *GatewayService) Decide(ctx context.Context, request domain.DecisionRequest) (domain.DecisionResult, error) {
	started := time.Now()
	if s == nil || s.gateway == nil {
		return domain.DecisionResult{}, providerNotConfiguredError()
	}
	decider, ok := s.gateway.(domain.DecisionGateway)
	if !ok {
		err := platformerr.Internal(
			"llm_decision_unavailable",
			"llm.capability_mismatch",
			"current gateway does not support decision models",
		)
		logModelInvocation(ctx, domain.ModelTypeDecision, request.Model, request.TaskKey, "", "", false, started, 0, 0, err, err)
		return domain.DecisionResult{}, err
	}
	var (
		res    domain.DecisionResult
		rawErr error
		err    error
	)
	switch {
	case s.runtime != nil:
		res, rawErr = s.runtime.decide(ctx, decider, request)
		err = runtimePublicError(rawErr)
	case hasTenantBinding(request.TenantID, request.ModelID, request.PolicyVersionID, request.ExecutionKey):
		err = budgetPublic(domain.ErrCapacityUnavailable)
		rawErr = err
	default:
		res, err = decider.Decide(ctx, request)
		rawErr = err
	}
	inTok, outTok := 0, 0
	if res.Usage != nil {
		inTok, outTok = res.Usage.InputTokens, res.Usage.OutputTokens
	}
	logModelInvocation(ctx, domain.ModelTypeDecision, request.Model, request.TaskKey, "", "", false, started, inTok, outTok, rawErr, err)
	return res, err
}

// GenerateChatStream 执行带工具调用与思考分流的流式对话补全。
func (s *GatewayService) GenerateChatStream(ctx context.Context, request domain.TextGenerationRequest) error {
	started := time.Now()
	if s == nil || s.gateway == nil {
		return providerNotConfiguredError()
	}
	var rawErr, err error
	switch {
	case s.runtime != nil:
		rawErr = s.runtime.generateStream(ctx, s.gateway, request)
		err = runtimePublicError(rawErr)
	case hasTenantBinding(request.TenantID, request.ModelID, request.PolicyVersionID, request.ExecutionKey) || request.Dispatch != nil:
		err = budgetPublic(domain.ErrCapacityUnavailable)
		rawErr = err
	default:
		rawErr = s.gateway.GenerateChatStream(ctx, request)
		err = normalizeProviderError(rawErr)
	}
	logModelInvocation(ctx, domain.ModelTypeLLM, request.Model, request.TaskKey, request.ReasoningEffort, request.ServiceTier, request.FastMode, started, 0, 0, rawErr, err)
	return err
}

func (s *GatewayService) GenerateChat(ctx context.Context, request domain.TextGenerationRequest) (domain.TextGenerationResponse, error) {
	started := time.Now()
	if s == nil || s.gateway == nil {
		return domain.TextGenerationResponse{}, providerNotConfiguredError()
	}
	var resp domain.TextGenerationResponse
	var rawErr, err error
	switch {
	case s.runtime != nil:
		resp, rawErr = s.runtime.generate(ctx, s.gateway, request)
		err = runtimePublicError(rawErr)
	case hasTenantBinding(request.TenantID, request.ModelID, request.PolicyVersionID, request.ExecutionKey) || request.Dispatch != nil:
		err = budgetPublic(domain.ErrCapacityUnavailable)
		rawErr = err
	default:
		resp, rawErr = s.gateway.GenerateChat(ctx, request)
		if rawErr != nil {
			err = normalizeProviderError(rawErr)
		}
	}
	inTok, outTok := 0, 0
	if resp.Usage != nil {
		inTok, outTok = resp.Usage.InputTokens, resp.Usage.OutputTokens
	}
	logModelInvocation(ctx, domain.ModelTypeLLM, request.Model, request.TaskKey, request.ReasoningEffort, request.ServiceTier, request.FastMode, started, inTok, outTok, rawErr, err)
	if err != nil {
		return domain.TextGenerationResponse{Receipt: resp.Receipt}, err
	}
	return resp, nil
}

func (s *GatewayService) GetProviderInfo(ctx context.Context) domain.ProviderInfo {
	if s == nil || s.gateway == nil {
		return domain.ProviderInfo{
			Name:         "unconfigured",
			Type:         "none",
			IsLiveAPI:    false,
			DefaultModel: "",
			Capabilities: nil,
		}
	}
	return s.gateway.GetProviderInfo(ctx)
}

func (s *GatewayService) GetRuntimeConfig(ctx context.Context) domain.RuntimeConfig {
	if s == nil || s.gateway == nil {
		return domain.RuntimeConfig{
			ActiveModel:        "",
			DefaultTemperature: 0.7,
			BaseURL:            "",
			ProviderType:       "none",
			StreamEnabled:      false,
		}
	}
	return s.gateway.GetRuntimeConfig(ctx)
}

func (s *GatewayService) UpdateRuntimeConfig(ctx context.Context, cfg domain.RuntimeConfig) domain.RuntimeConfig {
	if s == nil || s.gateway == nil {
		return cfg
	}
	return s.gateway.UpdateRuntimeConfig(ctx, cfg)
}

func providerNotConfiguredError() error {
	return platformerr.Wrap(
		domain.ErrProviderNotConfigured,
		http.StatusServiceUnavailable,
		"provider_not_configured",
		"llm.provider_not_configured",
		"llm provider is not configured",
	)
}

func normalizeProviderError(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := err.(*platformerr.AppError); ok {
		return err
	}
	return platformerr.Internal(
		"llm_generation_failed",
		"llm.generation_failed",
		fmt.Sprintf("llm generation failed: %v", err),
	)
}

// GatewayAdmissionBudgetPort is implemented by the PG accounting adapter. Reserve
// and Release own short UoWs; the Redis call is never made inside a PG transaction.
type GatewayAdmissionBudgetPort interface {
	Reserve(context.Context, domain.ReserveInput) (domain.Reservation, error)
	ReleasePrepared(context.Context, domain.Reservation) error
}
type GatewayAdmissionOptions struct {
	Admission domain.AdmissionPort
	Budget    GatewayAdmissionBudgetPort
}
type GatewayAdmissionService struct{ options GatewayAdmissionOptions }
type PendingAdmission struct {
	Reservation domain.Reservation
	Lease       domain.AdmissionLease
}

func NewGatewayAdmission(o GatewayAdmissionOptions) (*GatewayAdmissionService, error) {
	if o.Admission == nil || o.Budget == nil {
		return nil, errors.New("gateway admission dependencies required")
	}
	return &GatewayAdmissionService{options: o}, nil
}

// Prepare stops strictly before MarkDispatch/secret resolution/driver I/O. This
// slice cannot generate text or mark a model call successful. A full Gateway must
// revalidate config, mark dispatch in PG, then invoke a separately supplied driver.
func (s *GatewayAdmissionService) Prepare(ctx context.Context, budget domain.ReserveInput, in domain.AdmissionRequest) (PendingAdmission, error) {
	if budget.TenantID != in.TenantID || budget.InvocationID != in.InvocationID || budget.ModelID != in.ModelID || budget.Attempt != in.Attempt {
		return PendingAdmission{}, domain.ErrInvalid
	}
	reservation, e := s.options.Budget.Reserve(ctx, budget)
	if e != nil {
		return PendingAdmission{}, e
	}
	// A replay that has already dispatched must never acquire another Redis slot
	// or release its chargeable reservation, even when the original response was lost.
	if reservation.Status != "reserved" || !reservation.Fresh {
		return PendingAdmission{}, domain.ErrOutcomeUnknown
	}
	lease, e := s.options.Admission.Acquire(ctx, in)
	if e == nil {
		return PendingAdmission{reservation, lease}, nil
	}
	if errors.Is(e, domain.ErrOutcomeUnknown) {
		// Without proof of cleanup a lost Redis reply may still own the
		// attempt marker. Leave the reservation for fenced recovery.
		return PendingAdmission{}, e
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if releaseError := s.options.Budget.ReleasePrepared(cleanup, reservation); releaseError != nil {
		return PendingAdmission{}, errors.Join(e, fmt.Errorf("undispatched reservation release failed: %w", releaseError))
	}
	return PendingAdmission{}, e
}

// Abort releases a still-undispatched prepared attempt. The PG adapter must CAS
// status=reserved so an abort racing MarkDispatch cannot erase billable usage.
func (s *GatewayAdmissionService) Abort(ctx context.Context, p PendingAdmission) error {
	if p.Reservation.TenantID != p.Lease.TenantID || p.Reservation.InvocationID != p.Lease.InvocationID || p.Reservation.ModelID != p.Lease.ModelID || p.Reservation.Attempt != p.Lease.Attempt {
		return domain.ErrInvalid
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	// PG must first prove this owner never dispatched. A failed/ambiguous commit
	// or a newer reservation cannot authorize erasing the Redis dedup marker.
	if err := s.options.Budget.ReleasePrepared(cleanup, p.Reservation); err != nil {
		return err
	}
	return s.options.Admission.AbortUndispatched(cleanup, p.Lease)
}

type ThinkStreamFilter = domain.ThinkStreamFilter

var NewThinkStreamFilter = domain.NewThinkStreamFilter

// EstimateNovelGeneration 估算小说生成所需 Token、真实微元成本、扣减积分与千字单价锚点。
func (s *GatewayService) EstimateNovelGeneration(req domain.NovelEstimationRequest) (domain.NovelEstimationResult, error) {
	return domain.EstimateNovelCost(req)
}
