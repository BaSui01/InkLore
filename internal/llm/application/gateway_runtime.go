package application

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strings"
	"time"

	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
)

type GatewayRuntimeOptions struct {
	Budget     *Budget
	Admission  d.AdmissionPort
	Repository d.GatewayRuntimeRepository
	UoW        UnitOfWork
}

// GatewayRuntime completes the lifecycle around the existing provider driver:
// reserve, admit, persist dispatch, invoke, and atomically settle/save the result.
type GatewayRuntime struct {
	opts      GatewayRuntimeOptions
	admission *GatewayAdmissionService
}

func NewGatewayRuntime(o GatewayRuntimeOptions) (*GatewayRuntime, error) {
	if o.Budget == nil || o.Repository == nil || o.UoW == nil {
		return nil, errors.New("llm gateway runtime dependencies required")
	}
	admission, err := NewGatewayAdmission(GatewayAdmissionOptions{Budget: o.Budget, Admission: o.Admission})
	if err != nil {
		return nil, err
	}
	return &GatewayRuntime{opts: o, admission: admission}, nil
}

// SetRuntime is called by the composition root before serving any requests.
func (s *GatewayService) SetRuntime(runtime *GatewayRuntime) { s.runtime = runtime }

type activeInvocation struct {
	kind               d.InvocationKind
	tenantID           string
	modelID            string
	policyVersion      string
	taskKey            string
	plan               d.GatewayPlan
	dispatchedProtocol string
	invocation         d.GatewayInvocation
	pending            PendingAdmission
	ctx                context.Context
	cancel             context.CancelFunc
	stopHeartbeat      func() error
	started            time.Time
	inputTokens        int64
	requestedOutput    int64
	estImages          int64
	requestParams      map[string]any
}

func (s *GatewayRuntime) prepareInvocation(
	ctx context.Context,
	kind d.InvocationKind,
	tenantID, modelID, policyVersionID, taskKey, executionKey string,
	hasVisionInput bool,
	estimatedImageCount int64,
	requestParams map[string]any,
	resolveOutput func(d.GatewayPlan) (int64, error),
	estimateInput func(d.GatewayPlan) (int64, error),
	bind func(d.GatewayPlan) (d.GatewayInvocation, error),
) (*activeInvocation, error) {
	active, err := s.planAndBindInvocation(
		ctx, kind, tenantID, modelID, policyVersionID, taskKey, executionKey,
		hasVisionInput, estimatedImageCount, requestParams, resolveOutput, estimateInput, bind,
	)
	if err != nil {
		return nil, err
	}
	if len(active.invocation.RawResponse) > 0 || active.invocation.Response != nil || active.invocation.Receipt != nil {
		return active, nil
	}
	if err := s.startAttempt(ctx, active, 1, active.plan.Candidates); err != nil {
		return nil, err
	}
	return active, nil
}

func (s *GatewayRuntime) planAndBindInvocation(
	ctx context.Context,
	kind d.InvocationKind,
	tenantID, modelID, policyVersionID, taskKey, executionKey string,
	hasVisionInput bool,
	estimatedImageCount int64,
	requestParams map[string]any,
	resolveOutput func(d.GatewayPlan) (int64, error),
	estimateInput func(d.GatewayPlan) (int64, error),
	bind func(d.GatewayPlan) (d.GatewayInvocation, error),
) (*activeInvocation, error) {
	// Provider I/O must never inherit a caller's business transaction.
	if uow.InTransaction(ctx) {
		return nil, d.ErrInvalid
	}
	plan, err := s.opts.Repository.PlanForInvocation(ctx, kind, tenantID, modelID, policyVersionID, taskKey, executionKey)
	if err != nil {
		return nil, err
	}
	expectedModelType, ok := kind.ExpectedModelType()
	if !ok || strings.TrimSpace(plan.ModelType) != expectedModelType {
		return nil, d.ErrCapability
	}
	if hasVisionInput && !plan.HasCapability(string(d.CapabilityVision)) {
		return nil, d.ErrVisionNotSupported
	}
	var requestedOutput int64
	if resolveOutput != nil {
		requestedOutput, err = resolveOutput(plan)
		if err != nil {
			return nil, err
		}
	}
	if requestedOutput > plan.MaxOutputTokens {
		return nil, d.ErrOutputTokensExceeded
	}
	estimatedInput, err := estimateInput(plan)
	if err != nil {
		return nil, normalizeEstimateError(err)
	}
	if plan.MaxInputTokens > 0 && estimatedInput > plan.MaxInputTokens {
		return nil, d.ErrInputTokensExceeded
	}
	if plan.ContextWindow > 0 && estimatedInput+requestedOutput > plan.ContextWindow {
		return nil, d.ErrInputTokensExceeded
	}

	invocation, err := bind(plan)
	if err != nil {
		return nil, err
	}
	active := &activeInvocation{
		kind:            kind,
		tenantID:        tenantID,
		modelID:         modelID,
		policyVersion:   policyVersionID,
		taskKey:         taskKey,
		plan:            plan,
		invocation:      invocation,
		started:         time.Now(),
		inputTokens:     estimatedInput,
		requestedOutput: requestedOutput,
		estImages:       estimatedImageCount,
		requestParams:   requestParams,
	}
	return active, nil
}

func (s *GatewayRuntime) startAttempt(ctx context.Context, active *activeInvocation, attempt int, candidates []d.Selection) error {
	if len(candidates) == 0 {
		return d.ErrPolicy
	}
	timeoutSeconds := active.plan.TimeoutSeconds
	if timeoutSeconds <= 0 {
		timeoutSeconds = 180
	}
	active.started = time.Now()
	active.ctx, active.cancel = context.WithTimeout(ctx, time.Duration(timeoutSeconds)*time.Second)
	budget := d.ReserveInput{
		TenantID:            active.tenantID,
		InvocationID:        active.invocation.ID,
		PolicyVersionID:     active.policyVersion,
		ModelID:             active.modelID,
		ActorUserID:         d.GatewayActorUserIDFromContext(ctx),
		Attempt:             attempt,
		InputTokens:         active.inputTokens,
		MaxOutputTokens:     active.requestedOutput,
		EstimatedImageCount: active.estImages,
		Protocol:            active.plan.Protocol,
		RequestParams:       active.requestParams,
	}
	in := d.AdmissionRequest{
		TenantID:     active.tenantID,
		InvocationID: active.invocation.ID,
		ModelID:      active.modelID,
		Attempt:      attempt,
		Candidates:   candidates,
		KeyVersions:  active.plan.KeyVersions,
	}
	var err error
	active.pending, err = s.admission.Prepare(active.ctx, budget, in)
	if err != nil {
		active.cancel()
		return err
	}
	deadline, _ := active.ctx.Deadline()
	l := active.pending.Lease
	dispatched, err := s.opts.Budget.MarkDispatch(active.ctx, d.DispatchInput{
		TenantID:            active.tenantID,
		ReservationID:       active.pending.Reservation.ID,
		ChannelID:           l.ChannelID,
		KeyID:               l.KeyID,
		Protocol:            l.Protocol,
		SecretVersion:       l.KeyVersion,
		Deadline:            deadline,
		InputTokens:         active.inputTokens,
		MaxOutputTokens:     active.requestedOutput,
		EstimatedImageCount: active.estImages,
		RequestParams:       active.requestParams,
	})
	if err != nil {
		cleanupErr := s.admission.Abort(active.ctx, active.pending)
		active.cancel()
		return errors.Join(err, cleanupErr)
	}
	active.pending.Reservation = dispatched
	if dispatched.Protocol != "" {
		active.dispatchedProtocol = dispatched.Protocol
	} else if kp := active.plan.KeyProtocols[l.KeyID]; kp != "" {
		active.dispatchedProtocol = kp
	} else {
		active.dispatchedProtocol = active.plan.Protocol
	}
	dispatch := d.GatewayDispatch{ReservationID: active.pending.Reservation.ID, Lease: l}
	active.ctx = d.WithGatewayDispatch(active.ctx, dispatch)
	active.stopHeartbeat = s.heartbeat(active, deadline)
	return nil
}

func excludeCandidatePair(candidates []d.Selection, excluded map[string]bool) []d.Selection {
	if len(excluded) == 0 {
		return candidates
	}
	out := make([]d.Selection, 0, len(candidates))
	for _, c := range candidates {
		if excluded[c.ChannelID+"|"+c.KeyID] {
			continue
		}
		out = append(out, c)
	}
	return out
}

func maxFailoverAttempts(plan d.GatewayPlan) int {
	maxAttempts := 3
	if plan.MaxRetries >= 0 {
		if plan.MaxRetries+1 < maxAttempts {
			maxAttempts = plan.MaxRetries + 1
		}
	}
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	if maxAttempts > 4 {
		maxAttempts = 4
	}
	return maxAttempts
}

func isRetryableFailoverError(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	if errors.Is(err, d.ErrOutcomeUnknown) || errors.Is(err, d.ErrUsageMissing) ||
		errors.Is(err, d.ErrSecret) || errors.Is(err, d.ErrPolicy) || errors.Is(err, d.ErrCapability) ||
		errors.Is(err, d.ErrVisionNotSupported) || errors.Is(err, d.ErrOutputTokensExceeded) ||
		errors.Is(err, d.ErrInputTokensExceeded) || errors.Is(err, d.ErrInvalid) ||
		errors.Is(err, d.ErrWalletInsufficient) || errors.Is(err, d.ErrBudget) {
		return false
	}
	var netErr net.Error
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &netErr) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	decision := d.ClassifyUpstreamBreakerError(err)
	if decision.OutcomeKind == d.OutcomeRateLimited ||
		decision.OutcomeKind == d.OutcomeServiceFailure ||
		decision.OutcomeKind == d.OutcomeKeyUnavailable ||
		decision.OutcomeKind == d.OutcomeCredentialInvalid ||
		decision.OutcomeKind == d.OutcomeBaseURLUnavailable {
		return true
	}
	var upstream d.HTTPStatusError
	if errors.As(err, &upstream) {
		code := upstream.ProviderHTTPStatus()
		return code == 429 || code >= 500
	}
	return false
}

func isTransientSingleCandidateError(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	if errors.Is(err, d.ErrOutcomeUnknown) || errors.Is(err, d.ErrUsageMissing) ||
		errors.Is(err, d.ErrSecret) || errors.Is(err, d.ErrPolicy) || errors.Is(err, d.ErrCapability) ||
		errors.Is(err, d.ErrVisionNotSupported) || errors.Is(err, d.ErrOutputTokensExceeded) ||
		errors.Is(err, d.ErrInputTokensExceeded) || errors.Is(err, d.ErrInvalid) ||
		errors.Is(err, d.ErrWalletInsufficient) || errors.Is(err, d.ErrBudget) {
		return false
	}
	var upstream d.HTTPStatusError
	if errors.As(err, &upstream) {
		return false
	}
	var netErr net.Error
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &netErr) {
		return true
	}
	return strings.Contains(err.Error(), "llm_call_failed")
}

func waitRetryBackoff(ctx context.Context, attempt int) bool {
	delay := time.Duration(attempt) * 350 * time.Millisecond
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (s *GatewayRuntime) shouldRetryAttempt(
	ctx context.Context,
	a *activeInvocation,
	attempt, maxAttempts int,
	hadOutput bool,
	callErr error,
	excluded map[string]bool,
	remainingCandidates []d.Selection,
) bool {
	if callErr == nil || hadOutput || attempt >= maxAttempts || ctx.Err() != nil {
		return false
	}
	moreCandidates := len(remainingCandidates) > 0
	if moreCandidates && isRetryableFailoverError(callErr) {
		return true
	}
	if !moreCandidates && isTransientSingleCandidateError(callErr) {
		// Allow healthy single-channel retry on transient pre-output transport drops (e.g. EOF).
		delete(excluded, a.pending.Lease.ChannelID+"|"+a.pending.Lease.KeyID)
		return waitRetryBackoff(ctx, attempt)
	}
	return false
}

func (s *GatewayRuntime) prepareChatPlanAndBind(ctx context.Context, kind d.InvocationKind, req d.TextGenerationRequest) (*activeInvocation, d.TextGenerationRequest, error) {
	if req.Dispatch != nil {
		return nil, d.TextGenerationRequest{}, d.ErrInvalid
	}
	preparedReq := req
	active, err := s.planAndBindInvocation(
		ctx,
		kind,
		req.TenantID,
		req.ModelID,
		req.PolicyVersionID,
		req.TaskKey,
		req.ExecutionKey,
		req.HasVisionInput(),
		0,
		chatRequestParams(req),
		func(plan d.GatewayPlan) (int64, error) {
			if err := validateChatPlanCapabilities(plan, req); err != nil {
				return 0, err
			}
			if req.MaxTokens < 0 {
				return 0, d.ErrCapability
			}
			maxOut := int64(req.MaxTokens)
			if maxOut == 0 {
				maxOut = plan.MaxOutputTokens
			}
			if maxOut > plan.MaxOutputTokens {
				return 0, d.ErrOutputTokensExceeded
			}
			preparedReq.MaxTokens = int(maxOut)
			if req.ExplicitTemperature != nil {
				preparedReq.Temperature = *req.ExplicitTemperature
			} else if req.Temperature <= 0 {
				preparedReq.Temperature = plan.Temperature
			}
			return maxOut, nil
		},
		func(plan d.GatewayPlan) (int64, error) {
			return d.EstimateChatInputTokens(plan.Protocol, req)
		},
		func(_ d.GatewayPlan) (d.GatewayInvocation, error) {
			return s.opts.Repository.BindInvocation(ctx, preparedReq)
		},
	)
	if err != nil {
		return nil, d.TextGenerationRequest{}, err
	}
	return active, preparedReq, nil
}

func validateChatPlanCapabilities(plan d.GatewayPlan, req d.TextGenerationRequest) error {
	if len(req.Tools) > 0 && !plan.HasCapability("tools") && !plan.HasCapability(string(d.CapabilityToolCalling)) {
		return d.ErrCapability
	}
	if req.ResponseFormat != nil && strings.TrimSpace(req.ResponseFormat.Type) != "" && req.ResponseFormat.Type != d.ResponseFormatText &&
		!plan.HasCapability("structured") && !plan.HasCapability(string(d.CapabilityStructuredOutput)) {
		return d.ErrCapability
	}
	if effort := strings.TrimSpace(req.ReasoningEffort); effort != "" && !plan.SupportsThinkingEffort(effort) {
		return d.ErrCapability
	}
	return nil
}

func (s *GatewayRuntime) heartbeat(a *activeInvocation, deadline time.Time) func() error {
	ctx, cancel := context.WithCancel(a.ctx)
	done := make(chan error, 1)
	go func() {
		ticker := time.NewTicker(d.AdmissionHeartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				done <- nil
				return
			case <-ticker.C:
				if err := s.opts.Budget.Renew(ctx, a.tenantID, a.pending.Reservation.ID, deadline); err != nil {
					a.cancel()
					done <- err
					return
				}
				if err := s.opts.Admission.Renew(ctx, a.pending.Lease); err != nil {
					a.cancel()
					done <- err
					return
				}
			}
		}
	}()
	return func() error { cancel(); return <-done }
}

func (s *GatewayRuntime) generate(ctx context.Context, driver d.Gateway, req d.TextGenerationRequest) (d.TextGenerationResponse, error) {
	a, activeReq, err := s.prepareChatPlanAndBind(ctx, d.InvocationChat, req)
	if err != nil {
		return d.TextGenerationResponse{}, err
	}
	if a.invocation.Response != nil {
		return *a.invocation.Response, nil
	}
	if a.invocation.Receipt != nil {
		return d.TextGenerationResponse{Receipt: a.invocation.Receipt}, d.ErrOutcomeUnknown
	}
	excluded := map[string]bool{}
	maxAttempts := maxFailoverAttempts(a.plan)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		remaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if len(remaining) == 0 {
			if err == nil {
				err = d.ErrPolicy
			}
			return d.TextGenerationResponse{}, err
		}
		if err = s.startAttempt(ctx, a, attempt, remaining); err != nil {
			return d.TextGenerationResponse{}, err
		}
		attemptReq := activeReq
		attemptReq.Dispatch = d.GatewayDispatchFromContext(a.ctx)
		response, callErr := driver.GenerateChat(a.ctx, attemptReq)
		callErr = combineHeartbeatError(ctx, a, callErr)
		a.cancel()

		hadOutput := callErr == nil || strings.TrimSpace(response.Content) != "" || len(response.ToolCalls) > 0
		nextExcluded := a.pending.Lease.ChannelID + "|" + a.pending.Lease.KeyID
		excluded[nextExcluded] = true
		nextRemaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, nextRemaining) {
			if cleanupErr := s.finishAttemptForRetry(ctx, a, response.Usage, 0, true, callErr); cleanupErr != nil {
				return d.TextGenerationResponse{}, errors.Join(callErr, cleanupErr)
			}
			err = callErr
			continue
		}

		err = s.finishInvocation(ctx, a, response.Usage, 0, true, false, hadOutput, callErr, func(receipt *d.Usage) {
			response.Receipt = receipt
		}, func(tx context.Context, _ *d.Usage) error {
			return s.opts.Repository.SaveResult(tx, a.tenantID, a.invocation.ID, response)
		})
		if err != nil {
			// Accounting survives failed calls; generated content and tool calls
			// remain unavailable whenever execution did not complete successfully.
			return d.TextGenerationResponse{Receipt: response.Receipt}, err
		}
		return response, nil
	}
	return d.TextGenerationResponse{}, err
}

func (s *GatewayRuntime) generateStream(ctx context.Context, driver d.Gateway, req d.TextGenerationRequest) error {
	a, activeReq, err := s.prepareChatPlanAndBind(ctx, d.InvocationStream, req)
	if err != nil {
		return err
	}
	if a.invocation.Response != nil {
		return replayStream(req, *a.invocation.Response)
	}
	if a.invocation.Receipt != nil {
		if req.OnReceipt != nil {
			req.OnReceipt(a.invocation.Receipt)
		}
		return d.ErrOutcomeUnknown
	}
	excluded := map[string]bool{}
	maxAttempts := maxFailoverAttempts(a.plan)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		remaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if len(remaining) == 0 {
			if err == nil {
				err = d.ErrPolicy
			}
			return err
		}
		if err = s.startAttempt(ctx, a, attempt, remaining); err != nil {
			return err
		}
		var text, thinking strings.Builder
		var emittedToCaller bool
		response := d.TextGenerationResponse{Model: activeReq.Model}
		attemptReq := activeReq
		attemptReq.Dispatch = d.GatewayDispatchFromContext(a.ctx)
		attemptReq.OnTextChunk = func(chunk string) error {
			text.WriteString(chunk)
			if chunk != "" {
				emittedToCaller = true
			}
			if req.OnTextChunk != nil {
				return req.OnTextChunk(chunk)
			}
			return nil
		}
		attemptReq.OnReasoningChunk = func(chunk string) error {
			thinking.WriteString(chunk)
			if chunk != "" {
				emittedToCaller = true
			}
			if req.OnReasoningChunk != nil {
				return req.OnReasoningChunk(chunk)
			}
			return nil
		}
		// Tool execution and receipt callbacks happen only after durable settlement.
		attemptReq.OnToolCalls = func(calls []d.ToolCall) { response.ToolCalls = calls }
		attemptReq.OnUsage = func(usage *d.TokenUsage) { response.Usage = d.CloneTokenUsage(usage) }
		attemptReq.OnReceipt = nil
		callErr := driver.GenerateChatStream(a.ctx, attemptReq)
		callErr = combineHeartbeatError(ctx, a, callErr)
		a.cancel()

		hadOutput := callErr == nil || emittedToCaller || len(response.ToolCalls) > 0
		nextExcluded := a.pending.Lease.ChannelID + "|" + a.pending.Lease.KeyID
		excluded[nextExcluded] = true
		nextRemaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, nextRemaining) {
			if cleanupErr := s.finishAttemptForRetry(ctx, a, response.Usage, 0, true, callErr); cleanupErr != nil {
				return errors.Join(callErr, cleanupErr)
			}
			err = callErr
			continue
		}

		response.Content, response.Thinking = text.String(), thinking.String()
		err = s.finishInvocation(ctx, a, response.Usage, 0, true, false, hadOutput, callErr, func(receipt *d.Usage) {
			response.Receipt = receipt
		}, func(tx context.Context, _ *d.Usage) error {
			return s.opts.Repository.SaveResult(tx, a.tenantID, a.invocation.ID, response)
		})
		if err != nil {
			if response.Receipt != nil && req.OnReceipt != nil {
				req.OnReceipt(response.Receipt)
			}
			return err
		}
		publishReceipt(req, response)
		return nil
	}
	return err
}

func (s *GatewayRuntime) generateImage(ctx context.Context, driver d.ImageGateway, req d.ImageGenerationRequest) (d.ImageGenerationResponse, error) {
	estImages := imageEstimatedCount(req)
	a, err := s.planAndBindInvocation(
		ctx,
		d.InvocationImage,
		req.TenantID,
		req.ModelID,
		req.PolicyVersionID,
		req.TaskKey,
		req.ExecutionKey,
		req.HasVisionInput(),
		estImages,
		imageRequestParams(req),
		nil,
		func(plan d.GatewayPlan) (int64, error) {
			return d.EstimateImageInputTokens(plan.Protocol, req)
		},
		func(_ d.GatewayPlan) (d.GatewayInvocation, error) {
			return s.opts.Repository.BindOperation(ctx, req.TenantID, req.PolicyVersionID, req.ModelID, req.ExecutionKey, operationBindPayload{
				Kind:    d.InvocationImage,
				Request: req,
			})
		},
	)
	if err != nil {
		return d.ImageGenerationResponse{}, err
	}
	if len(a.invocation.RawResponse) > 0 {
		var replayed d.ImageGenerationResponse
		if err := json.Unmarshal(a.invocation.RawResponse, &replayed); err != nil {
			return d.ImageGenerationResponse{}, err
		}
		return replayed, nil
	}
	if a.invocation.Receipt != nil {
		return d.ImageGenerationResponse{}, d.ErrOutcomeUnknown
	}
	excluded := map[string]bool{}
	maxAttempts := maxFailoverAttempts(a.plan)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		remaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if len(remaining) == 0 {
			if err == nil {
				err = d.ErrPolicy
			}
			return d.ImageGenerationResponse{}, err
		}
		if err = s.startAttempt(ctx, a, attempt, remaining); err != nil {
			return d.ImageGenerationResponse{}, err
		}
		response, callErr := driver.GenerateImage(a.ctx, req)
		callErr = combineHeartbeatError(ctx, a, callErr)
		a.cancel()

		hadOutput := callErr == nil || len(response.Images) > 0
		excluded[a.pending.Lease.ChannelID+"|"+a.pending.Lease.KeyID] = true
		nextRemaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, nextRemaining) {
			if cleanupErr := s.finishAttemptForRetry(ctx, a, response.Usage, 0, false, callErr); cleanupErr != nil {
				return d.ImageGenerationResponse{}, errors.Join(callErr, cleanupErr)
			}
			err = callErr
			continue
		}

		imageCount := int64(len(response.Images))
		if imageCount <= 0 {
			imageCount = estImages
		}
		perImageFixed := isPerImageFixedExpr(a.pending.Reservation.FrozenExprSource)
		err = s.finishInvocation(ctx, a, response.Usage, imageCount, !perImageFixed, false, hadOutput, callErr, nil, func(tx context.Context, receipt *d.Usage) error {
			return s.saveRawOperationResult(tx, a, receipt, response)
		})
		if err != nil {
			return d.ImageGenerationResponse{}, err
		}
		return response, nil
	}
	return d.ImageGenerationResponse{}, err
}

func (s *GatewayRuntime) decide(ctx context.Context, driver d.DecisionGateway, req d.DecisionRequest) (d.DecisionResult, error) {
	a, err := s.planAndBindInvocation(
		ctx,
		d.InvocationDecision,
		req.TenantID,
		req.ModelID,
		req.PolicyVersionID,
		req.TaskKey,
		req.ExecutionKey,
		req.HasVisionInput(),
		0,
		nil,
		nil,
		func(plan d.GatewayPlan) (int64, error) {
			return d.EstimateDecisionInputTokens(plan.Protocol, req)
		},
		func(_ d.GatewayPlan) (d.GatewayInvocation, error) {
			return s.opts.Repository.BindOperation(ctx, req.TenantID, req.PolicyVersionID, req.ModelID, req.ExecutionKey, operationBindPayload{
				Kind:    d.InvocationDecision,
				Request: req,
			})
		},
	)
	if err != nil {
		return d.DecisionResult{}, err
	}
	if len(a.invocation.RawResponse) > 0 {
		var replayed d.DecisionResult
		if err := json.Unmarshal(a.invocation.RawResponse, &replayed); err != nil {
			return d.DecisionResult{}, err
		}
		return replayed, nil
	}
	if a.invocation.Receipt != nil {
		return d.DecisionResult{}, d.ErrOutcomeUnknown
	}
	excluded := map[string]bool{}
	maxAttempts := maxFailoverAttempts(a.plan)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		remaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if len(remaining) == 0 {
			if err == nil {
				err = d.ErrPolicy
			}
			return d.DecisionResult{}, err
		}
		if err = s.startAttempt(ctx, a, attempt, remaining); err != nil {
			return d.DecisionResult{}, err
		}
		response, callErr := driver.Decide(a.ctx, req)
		callErr = combineHeartbeatError(ctx, a, callErr)
		a.cancel()

		hadOutput := callErr == nil || strings.TrimSpace(response.Selected) != "" || len(response.Answers) > 0
		excluded[a.pending.Lease.ChannelID+"|"+a.pending.Lease.KeyID] = true
		nextRemaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, nextRemaining) {
			if cleanupErr := s.finishAttemptForRetry(ctx, a, response.Usage, 0, true, callErr); cleanupErr != nil {
				return d.DecisionResult{}, errors.Join(callErr, cleanupErr)
			}
			err = callErr
			continue
		}

		err = s.finishInvocation(ctx, a, response.Usage, 0, true, false, hadOutput, callErr, nil, func(tx context.Context, receipt *d.Usage) error {
			return s.saveRawOperationResult(tx, a, receipt, response)
		})
		if err != nil {
			return d.DecisionResult{}, err
		}
		return response, nil
	}
	return d.DecisionResult{}, err
}

func (s *GatewayRuntime) embed(ctx context.Context, driver d.EmbeddingGateway, req d.EmbeddingRequest) (d.EmbeddingResult, error) {
	a, err := s.planAndBindInvocation(
		ctx,
		d.InvocationEmbedding,
		req.TenantID,
		req.ModelID,
		req.PolicyVersionID,
		req.TaskKey,
		req.ExecutionKey,
		req.HasVisionInput(),
		0,
		nil,
		func(plan d.GatewayPlan) (int64, error) {
			if req.Dimensions > 0 && plan.EmbeddingDimensions != nil && int64(req.Dimensions) != *plan.EmbeddingDimensions {
				return 0, d.ErrCapability
			}
			return 0, nil
		},
		func(plan d.GatewayPlan) (int64, error) {
			return d.EstimateEmbeddingInputTokens(plan.Protocol, req)
		},
		func(_ d.GatewayPlan) (d.GatewayInvocation, error) {
			return s.opts.Repository.BindOperation(ctx, req.TenantID, req.PolicyVersionID, req.ModelID, req.ExecutionKey, operationBindPayload{
				Kind:    d.InvocationEmbedding,
				Request: req,
			})
		},
	)
	if err != nil {
		return d.EmbeddingResult{}, err
	}
	if len(a.invocation.RawResponse) > 0 {
		var replayed d.EmbeddingResult
		if err := json.Unmarshal(a.invocation.RawResponse, &replayed); err != nil {
			return d.EmbeddingResult{}, err
		}
		return replayed, nil
	}
	if a.invocation.Receipt != nil {
		return d.EmbeddingResult{}, d.ErrOutcomeUnknown
	}
	excluded := map[string]bool{}
	maxAttempts := maxFailoverAttempts(a.plan)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		remaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if len(remaining) == 0 {
			if err == nil {
				err = d.ErrPolicy
			}
			return d.EmbeddingResult{}, err
		}
		if err = s.startAttempt(ctx, a, attempt, remaining); err != nil {
			return d.EmbeddingResult{}, err
		}
		response, callErr := driver.Embeddings(a.ctx, req)
		callErr = combineHeartbeatError(ctx, a, callErr)
		a.cancel()

		hadOutput := callErr == nil || len(response.Vectors) > 0
		excluded[a.pending.Lease.ChannelID+"|"+a.pending.Lease.KeyID] = true
		nextRemaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, nextRemaining) {
			if cleanupErr := s.finishAttemptForRetry(ctx, a, response.Usage, 0, true, callErr); cleanupErr != nil {
				return d.EmbeddingResult{}, errors.Join(callErr, cleanupErr)
			}
			err = callErr
			continue
		}

		err = s.finishInvocation(ctx, a, response.Usage, 0, true, false, hadOutput, callErr, nil, func(tx context.Context, receipt *d.Usage) error {
			return s.saveRawOperationResult(tx, a, receipt, response)
		})
		if err != nil {
			return d.EmbeddingResult{}, err
		}
		return response, nil
	}
	return d.EmbeddingResult{}, err
}

func (s *GatewayRuntime) rerank(ctx context.Context, driver d.RerankGateway, req d.RerankRequest) (d.RerankResult, error) {
	a, err := s.planAndBindInvocation(
		ctx,
		d.InvocationRerank,
		req.TenantID,
		req.ModelID,
		req.PolicyVersionID,
		req.TaskKey,
		req.ExecutionKey,
		false,
		0,
		nil,
		nil,
		func(_ d.GatewayPlan) (int64, error) {
			return d.EstimateRerankInputTokens(req)
		},
		func(_ d.GatewayPlan) (d.GatewayInvocation, error) {
			return s.opts.Repository.BindOperation(ctx, req.TenantID, req.PolicyVersionID, req.ModelID, req.ExecutionKey, operationBindPayload{
				Kind:    d.InvocationRerank,
				Request: req,
			})
		},
	)
	if err != nil {
		return d.RerankResult{}, err
	}
	if len(a.invocation.RawResponse) > 0 {
		var replayed d.RerankResult
		if err := json.Unmarshal(a.invocation.RawResponse, &replayed); err != nil {
			return d.RerankResult{}, err
		}
		return replayed, nil
	}
	if a.invocation.Receipt != nil {
		return d.RerankResult{}, d.ErrOutcomeUnknown
	}
	excluded := map[string]bool{}
	maxAttempts := maxFailoverAttempts(a.plan)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		remaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if len(remaining) == 0 {
			if err == nil {
				err = d.ErrPolicy
			}
			return d.RerankResult{}, err
		}
		if err = s.startAttempt(ctx, a, attempt, remaining); err != nil {
			return d.RerankResult{}, err
		}
		response, callErr := driver.Rerank(a.ctx, req)
		callErr = combineHeartbeatError(ctx, a, callErr)
		a.cancel()

		hadOutput := callErr == nil || len(response.Results) > 0
		excluded[a.pending.Lease.ChannelID+"|"+a.pending.Lease.KeyID] = true
		nextRemaining := excludeCandidatePair(a.plan.Candidates, excluded)
		if s.shouldRetryAttempt(ctx, a, attempt, maxAttempts, hadOutput, callErr, excluded, nextRemaining) {
			if cleanupErr := s.finishAttemptForRetry(ctx, a, response.Usage, 0, true, callErr); cleanupErr != nil {
				return d.RerankResult{}, errors.Join(callErr, cleanupErr)
			}
			err = callErr
			continue
		}

		err = s.finishInvocation(ctx, a, response.Usage, 0, true, false, hadOutput, callErr, nil, func(tx context.Context, receipt *d.Usage) error {
			return s.saveRawOperationResult(tx, a, receipt, response)
		})
		if err != nil {
			return d.RerankResult{}, err
		}
		return response, nil
	}
	return d.RerankResult{}, err
}

type operationBindPayload struct {
	Kind    d.InvocationKind `json:"kind"`
	Request any              `json:"request"`
}

func (s *GatewayRuntime) saveRawOperationResult(tx context.Context, a *activeInvocation, receipt *d.Usage, payload any) error {
	if receipt == nil || receipt.InvocationID != a.invocation.ID {
		return d.ErrInvalid
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return s.opts.Repository.SaveRawResult(tx, a.tenantID, a.invocation.ID, receipt.ID, raw)
}

func isPerImageFixedExpr(exprSource string) bool {
	if strings.TrimSpace(exprSource) == "" {
		return false
	}
	compiled, err := billingexpr.Compile(exprSource)
	if err != nil {
		return false
	}
	refs := compiled.ReferencedVars()
	hasTokenVar := refs.P || refs.C || refs.Cr || refs.Cc || refs.Cc1h || refs.Cc12h ||
		refs.Img || refs.ImgCr || refs.Ai || refs.ImgO || refs.Ao
	return !hasTokenVar
}

func combineHeartbeatError(ctx context.Context, a *activeInvocation, callErr error) error {
	heartbeatErr := a.stopHeartbeat()
	if heartbeatErr != nil && ctx.Err() == nil {
		return errors.Join(d.ErrOutcomeUnknown, heartbeatErr)
	}
	if callErr != nil && a.ctx.Err() != nil {
		return errors.Join(callErr, a.ctx.Err())
	}
	return callErr
}

func replayStream(req d.TextGenerationRequest, response d.TextGenerationResponse) error {
	if req.OnReasoningChunk != nil && response.Thinking != "" {
		if err := req.OnReasoningChunk(response.Thinking); err != nil {
			return err
		}
	}
	if req.OnTextChunk != nil && response.Content != "" {
		if err := req.OnTextChunk(response.Content); err != nil {
			return err
		}
	}
	publishReceipt(req, response)
	return nil
}

func publishReceipt(req d.TextGenerationRequest, response d.TextGenerationResponse) {
	if len(response.ToolCalls) > 0 && req.OnToolCalls != nil {
		req.OnToolCalls(response.ToolCalls)
	}
	if response.Usage != nil && req.OnUsage != nil {
		req.OnUsage(response.Usage)
	}
	if response.Receipt != nil && req.OnReceipt != nil {
		req.OnReceipt(response.Receipt)
	}
}

func measuredTokens(usage *d.TokenUsage) *d.Tokens {
	if usage == nil {
		return nil
	}
	input, output, cached := usage.PromptTokens, usage.CompletionTokens, usage.CachedTokens
	if usage.InputTokens != 0 {
		input = usage.InputTokens
	}
	if usage.OutputTokens != 0 {
		output = usage.OutputTokens
	}
	if usage.PromptCacheHitTokens != 0 {
		cached = usage.PromptCacheHitTokens
	}
	if input == 0 && output == 0 && cached == 0 {
		return nil
	}
	return &d.Tokens{Input: int64(input), Output: int64(output), Cached: int64(cached)}
}

func measuredRawUsage(protocol string, usage *d.TokenUsage, imageCount int64) *billingexpr.RawUsage {
	if usage == nil {
		if imageCount > 0 {
			return &billingexpr.RawUsage{ImageCount: imageCount}
		}
		return nil
	}
	input := int64(usage.PromptTokens)
	if usage.InputTokens != 0 {
		input = int64(usage.InputTokens)
	}
	output := int64(usage.CompletionTokens)
	if usage.OutputTokens != 0 {
		output = int64(usage.OutputTokens)
	}
	cached := int64(usage.CachedTokens)
	if usage.PromptCacheHitTokens != 0 {
		cached = int64(usage.PromptCacheHitTokens)
	}
	raw := &billingexpr.RawUsage{
		InputTokens:            input,
		OutputTokens:           output,
		CachedReadTokens:       cached,
		CacheCreation5mTokens:  int64(usage.CacheCreation5mTokens),
		CacheCreation1hTokens:  int64(usage.CacheCreation1hTokens),
		CacheCreation12hTokens: int64(usage.CacheCreation12hTokens),
		ReasoningTokens:        int64(usage.ReasoningTokens),
		ImageInputTokens:       int64(usage.ImageInputTokens),
		ImageCachedReadTokens:  int64(usage.ImageCachedReadTokens),
		AudioInputTokens:       int64(usage.AudioInputTokens),
		ImageOutputTokens:      int64(usage.ImageOutputTokens),
		AudioOutputTokens:      int64(usage.AudioOutputTokens),
		ImageCount:             imageCount,
	}
	// Anthropic adapters normalize TokenUsage.InputTokens as inclusive (uncached + created + read),
	// whereas billingexpr ProtocolModeExclusive adds cache fields onto RawUsage.InputTokens.
	if strings.EqualFold(strings.TrimSpace(protocol), d.ProtocolAnthropic) {
		cacheTotal := raw.CachedReadTokens + raw.CacheCreation5mTokens + raw.CacheCreation1hTokens + raw.CacheCreation12hTokens
		if raw.InputTokens >= cacheTotal {
			raw.InputTokens -= cacheTotal
		}
	}
	if raw.InputTokens == 0 && raw.OutputTokens == 0 && raw.CachedReadTokens == 0 &&
		raw.CacheCreation5mTokens == 0 && raw.CacheCreation1hTokens == 0 && raw.CacheCreation12hTokens == 0 &&
		raw.ReasoningTokens == 0 && raw.ImageInputTokens == 0 && raw.ImageCachedReadTokens == 0 &&
		raw.AudioInputTokens == 0 && raw.ImageOutputTokens == 0 && raw.AudioOutputTokens == 0 &&
		raw.ImageCount == 0 {
		return nil
	}
	return raw
}

func (s *GatewayRuntime) finishAttemptForRetry(
	ctx context.Context,
	a *activeInvocation,
	usage *d.TokenUsage,
	imageCount int64,
	requireUsage bool,
	callErr error,
) error {
	_, cleanupErr := s.finishInvocationCore(ctx, a, usage, imageCount, requireUsage, false, false, callErr, nil, nil)
	return cleanupErr
}

func (s *GatewayRuntime) finishInvocation(
	ctx context.Context,
	a *activeInvocation,
	usage *d.TokenUsage,
	imageCount int64,
	requireUsage bool,
	useEstimatedSuccess bool,
	hadOutput bool,
	callErr error,
	onReceipt func(*d.Usage),
	saveResult func(tx context.Context, receipt *d.Usage) error,
) error {
	effectiveErr, cleanupErr := s.finishInvocationCore(ctx, a, usage, imageCount, requireUsage, useEstimatedSuccess, hadOutput, callErr, onReceipt, saveResult)
	if cleanupErr != nil {
		return cleanupErr
	}
	return effectiveErr
}

func (s *GatewayRuntime) finishInvocationCore(
	ctx context.Context,
	a *activeInvocation,
	usage *d.TokenUsage,
	imageCount int64,
	requireUsage bool,
	useEstimatedSuccess bool,
	hadOutput bool,
	callErr error,
	onReceipt func(*d.Usage),
	saveResult func(tx context.Context, receipt *d.Usage) error,
) (error, error) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()

	effectiveProtocol := a.dispatchedProtocol
	if effectiveProtocol == "" {
		effectiveProtocol = a.plan.Protocol
	}
	status, reason := "succeeded", "missing_usage"
	outcome := d.ProviderOutcome{Kind: d.OutcomeSuccess}
	tokens := measuredTokens(usage)
	rawUsage := measuredRawUsage(effectiveProtocol, usage, imageCount)
	var estimatedTokens *d.Tokens
	var errorCode *string

	if callErr == nil && useEstimatedSuccess && rawUsage == nil {
		estimatedTokens = &d.Tokens{Input: a.inputTokens}
	}

	effectiveErr := callErr
	if callErr == nil && requireUsage && rawUsage == nil {
		effectiveErr = d.ErrUsageMissing
		status, reason = "unknown", "missing_usage"
		code := "llm.usage_missing"
		errorCode = &code
		outcome.Kind = d.OutcomeServiceFailure
		tokens = nil
		rawUsage = nil
	}

	if callErr != nil {
		status, reason = "unknown", "disconnected"
		code := "llm.upstream_outcome_unknown"
		errorCode = &code
		decision := d.ClassifyUpstreamBreakerError(callErr)
		outcome.Kind = decision.OutcomeKind
		if outcome.Kind == "" {
			outcome.Kind = d.OutcomeNeutral
		}
		if a.kind == d.InvocationDecision && outcome.Kind == d.OutcomeCredentialInvalid {
			// Decision endpoints (/v1beta/decisions, /v1/decisions, /v1/systemone) often share a
			// multi-protocol gateway key with primary chat models. Scope decision auth failures to
			// (model, channel, key) rather than permanently invalidating the entire shared key.
			outcome.Kind = d.OutcomeServiceFailure
		}
		outcome.RetryAfterSeconds = decision.RetryAfterSeconds
		switch {
		case errors.Is(callErr, d.ErrOutcomeUnknown):
			outcome.Kind = d.OutcomeNeutral
		case errors.Is(callErr, context.Canceled):
			status = "cancelled"
			outcome.Kind = d.OutcomeNeutral
		case errors.Is(callErr, d.ErrSecret), errors.Is(callErr, d.ErrPolicy), errors.Is(callErr, d.ErrCapability),
			errors.Is(callErr, d.ErrVisionNotSupported), errors.Is(callErr, d.ErrOutputTokensExceeded),
			errors.Is(callErr, d.ErrInputTokensExceeded), errors.Is(callErr, d.ErrInvalid):
			status = "failed"
			tokens = &d.Tokens{}
			rawUsage = &billingexpr.RawUsage{}
			outcome.Kind = d.OutcomeNeutral
		case errors.Is(callErr, d.ErrUsageMissing):
			status = "unknown"
			reason = "missing_usage"
			code = "llm.usage_missing"
			errorCode = &code
			outcome.Kind = d.OutcomeServiceFailure
		case decision.ClientRejected:
			status = "failed"
			tokens = &d.Tokens{}
			rawUsage = &billingexpr.RawUsage{}
		default:
			if !hadOutput && rawUsage == nil {
				// Upstream 5xx, timeout, or transport failure before emitting any output:
				// refund 100% of the reserved hold instead of charging max_output_tokens.
				status = "failed"
				tokens = &d.Tokens{}
				rawUsage = &billingexpr.RawUsage{}
			}
		}
		if !hadOutput && rawUsage == nil && errors.Is(callErr, context.Canceled) {
			tokens = &d.Tokens{}
			rawUsage = &billingexpr.RawUsage{}
		}
	}

	version := a.pending.Lease.KeyVersion
	in := d.SettlementInput{
		Settlement: d.Settlement{
			TenantID:       a.tenantID,
			ReservationID:  a.pending.Reservation.ID,
			TraceID:        strings.ReplaceAll(uuid.NewString(), "-", ""),
			Status:         status,
			Tokens:         tokens,
			RawUsage:       rawUsage,
			Protocol:       effectiveProtocol,
			RequestParams:  a.requestParams,
			EstimateReason: reason,
			ErrorCode:      errorCode,
			DurationMS:     time.Since(a.started).Milliseconds(),
		},
		SecretVersion:   &version,
		EstimatedTokens: estimatedTokens,
	}
	var settledReceipt *d.Usage
	settleErr := s.opts.UoW.Within(cleanup, func(tx context.Context) error {
		receipt, err := s.opts.Budget.SettleWithMetadata(tx, in)
		if err != nil {
			return err
		}
		if receipt == nil {
			return d.ErrBudgetState
		}
		settledReceipt = receipt
		if onReceipt != nil {
			onReceipt(receipt)
		}
		if effectiveErr == nil && saveResult != nil {
			return saveResult(tx, receipt)
		}
		return nil
	})
	reportErr := s.opts.Admission.Report(cleanup, a.pending.Lease, outcome)
	releaseErr := s.opts.Admission.Release(cleanup, a.pending.Lease)
	if settleErr != nil {
		// Settle may have returned a row before SaveResult or transaction commit
		// failed. Never expose a receipt that was rolled back.
		if onReceipt != nil {
			onReceipt(nil)
		}
		_ = settledReceipt
		return effectiveErr, errors.Join(d.ErrOutcomeUnknown, settleErr, reportErr, releaseErr)
	}
	if reportErr != nil || releaseErr != nil {
		return effectiveErr, errors.Join(d.ErrCapacityUnavailable, effectiveErr, reportErr, releaseErr)
	}
	return effectiveErr, nil
}

func normalizeEstimateError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, d.ErrInputTokensExceeded) || strings.Contains(err.Error(), d.ErrInputTokensExceeded.Error()) {
		return d.ErrInputTokensExceeded
	}
	return d.ErrInvalid
}

func chatRequestParams(req d.TextGenerationRequest) map[string]any {
	params := map[string]any{}
	if v := strings.TrimSpace(req.ServiceTier); v != "" {
		params["service_tier"] = v
	}
	if req.FastMode {
		params["fast"] = true
		params["fast_mode"] = true
	}
	if v := strings.TrimSpace(req.ReasoningEffort); v != "" {
		params["reasoning_effort"] = v
	}
	if req.ThinkingEnabled != nil {
		params["thinking_enabled"] = *req.ThinkingEnabled
	}
	if len(params) == 0 {
		return nil
	}
	return params
}

func imageRequestParams(req d.ImageGenerationRequest) map[string]any {
	params := map[string]any{}
	if v := strings.TrimSpace(req.Quality); v != "" {
		params["quality"] = v
	}
	if v := strings.TrimSpace(req.Size); v != "" {
		params["size"] = v
	}
	if v := strings.TrimSpace(req.AspectRatio); v != "" {
		params["aspect_ratio"] = v
	}
	if v := strings.TrimSpace(req.ImageSize); v != "" {
		params["image_size"] = v
	}
	if v := strings.TrimSpace(req.OutputFormat); v != "" {
		params["output_format"] = v
	}
	if v := strings.TrimSpace(req.Background); v != "" {
		params["background"] = v
	}
	if v := strings.TrimSpace(req.Complexity); v != "" {
		params["complexity"] = v
	}
	if v := strings.TrimSpace(req.Mode); v != "" {
		params["mode"] = v
	}
	if req.N > 0 {
		params["n"] = req.N
	}
	if len(params) == 0 {
		return nil
	}
	return params
}

func imageEstimatedCount(req d.ImageGenerationRequest) int64 {
	if req.N > 0 {
		return int64(req.N)
	}
	return 1
}

func runtimePublicError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, d.ErrOutcomeUnknown) {
		return budgetPublic(d.ErrOutcomeUnknown)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return pe.Wrap(context.DeadlineExceeded, 504, "llm.upstream_timeout", "errors.llm.upstream_timeout")
	}
	if errors.Is(err, context.Canceled) {
		return pe.Wrap(context.Canceled, 502, "llm.upstream_outcome_unknown", "errors.llm.upstream_outcome_unknown")
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || strings.Contains(err.Error(), "llm_call_failed") {
		return budgetPublic(d.ErrOutcomeUnknown)
	}
	var upstream d.HTTPStatusError
	if errors.As(err, &upstream) {
		if upstream.ProviderHTTPStatus() == 429 {
			return budgetPublic(d.ErrCapacity)
		}
		return pe.Contract(502, "llm.upstream_protocol_error", nil)
	}
	var failure *d.AdmissionFailure
	if errors.As(err, &failure) {
		result := budgetPublic(err)
		if app, ok := result.(*pe.AppError); ok {
			app.Details = map[string]any{"retry_after_seconds": failure.RetryAfterSeconds}
		}
		return result
	}
	return budgetPublic(err)
}
