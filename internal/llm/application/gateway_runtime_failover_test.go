package application

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"testing"
	"time"

	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	pe "InkLore/internal/platform/errors"

	"github.com/google/uuid"
)

type fakeFailoverHTTPStatusErr struct {
	code int
	msg  string
}

func (e fakeFailoverHTTPStatusErr) Error() string           { return e.msg }
func (e fakeFailoverHTTPStatusErr) ProviderHTTPStatus() int { return e.code }

type stubUnitOfWork struct{}

func (stubUnitOfWork) Within(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

type stubRuntimeBudgetRepo struct {
	d.BudgetRepository
	invID       string
	reserves    []d.ReserveInput
	dispatches  []d.DispatchInput
	settlements []d.SettlementInput
	settleErr   error
}

func (r *stubRuntimeBudgetRepo) Reserve(_ context.Context, in d.ReserveInput, _ time.Time) (d.Reservation, bool, error) {
	r.invID = in.InvocationID
	r.reserves = append(r.reserves, in)
	return d.Reservation{
		ID:              uuid.NewString(),
		TenantID:        in.TenantID,
		InvocationID:    in.InvocationID,
		PolicyVersionID: in.PolicyVersionID,
		ModelID:         in.ModelID,
		Attempt:         in.Attempt,
		Status:          "reserved",
		Fresh:           true,
		ReservedMicros:  500,
	}, true, nil
}

func (r *stubRuntimeBudgetRepo) MarkDispatch(_ context.Context, in d.DispatchInput, _ time.Time) (d.Reservation, bool, error) {
	r.dispatches = append(r.dispatches, in)
	ch, key := in.ChannelID, in.KeyID
	return d.Reservation{
		ID:             in.ReservationID,
		TenantID:       in.TenantID,
		ChannelID:      &ch,
		KeyID:          &key,
		Protocol:       in.Protocol,
		Status:         "dispatched",
		ReservedMicros: 500,
	}, false, nil
}

func (r *stubRuntimeBudgetRepo) Renew(context.Context, string, string, time.Time, time.Time) error {
	return nil
}

func (r *stubRuntimeBudgetRepo) ReleasePrepared(context.Context, d.Reservation, time.Time) (int64, error) {
	return 0, nil
}

func (r *stubRuntimeBudgetRepo) Settle(_ context.Context, in d.SettlementInput, _ time.Time) (*d.Usage, bool, error) {
	r.settlements = append(r.settlements, in)
	if r.settleErr != nil {
		return nil, false, r.settleErr
	}
	cost := int64(500)
	if in.RawUsage != nil && in.RawUsage.InputTokens == 0 && in.RawUsage.OutputTokens == 0 {
		cost = 0
	} else if in.RawUsage != nil {
		cost = in.RawUsage.InputTokens + in.RawUsage.OutputTokens
	}
	return &d.Usage{
		ID:            uuid.NewString(),
		InvocationID:  r.invID,
		ReservationID: in.ReservationID,
		Status:        in.Status,
		CostMicros:    cost,
	}, true, nil
}

type stubRuntimeAdmission struct {
	acquires [][]d.Selection
	reports  []d.ProviderOutcome
}

func (a *stubRuntimeAdmission) Acquire(_ context.Context, in d.AdmissionRequest) (d.AdmissionLease, error) {
	a.acquires = append(a.acquires, append([]d.Selection(nil), in.Candidates...))
	sel := in.Candidates[0]
	return d.AdmissionLease{
		TenantID:     in.TenantID,
		InvocationID: in.InvocationID,
		ModelID:      in.ModelID,
		ChannelID:    sel.ChannelID,
		KeyID:        sel.KeyID,
		Protocol:     sel.Protocol,
		KeyVersion:   in.KeyVersions[sel.KeyID],
		BaseURL:      sel.BaseURL,
		Token:        uuid.NewString(),
		Attempt:      in.Attempt,
		ExpiresAt:    time.Now().Add(30 * time.Second),
	}, nil
}

func (a *stubRuntimeAdmission) Renew(context.Context, d.AdmissionLease) error   { return nil }
func (a *stubRuntimeAdmission) Release(context.Context, d.AdmissionLease) error { return nil }
func (a *stubRuntimeAdmission) AbortUndispatched(context.Context, d.AdmissionLease) error {
	return nil
}
func (a *stubRuntimeAdmission) Report(_ context.Context, _ d.AdmissionLease, out d.ProviderOutcome) error {
	a.reports = append(a.reports, out)
	return nil
}

type stubRuntimeRepo struct {
	plan       d.GatewayPlan
	invID      string
	savedResp  *d.TextGenerationResponse
	savedCount int
}

func (r *stubRuntimeRepo) Plan(context.Context, d.TextGenerationRequest) (d.GatewayPlan, error) {
	return r.plan, nil
}

func (r *stubRuntimeRepo) PlanForInvocation(context.Context, d.InvocationKind, string, string, string, string, string) (d.GatewayPlan, error) {
	return r.plan, nil
}

func (r *stubRuntimeRepo) BindInvocation(context.Context, d.TextGenerationRequest) (d.GatewayInvocation, error) {
	return d.GatewayInvocation{ID: r.invID}, nil
}

func (r *stubRuntimeRepo) BindOperation(context.Context, string, string, string, string, any) (d.GatewayInvocation, error) {
	return d.GatewayInvocation{ID: r.invID}, nil
}

func (r *stubRuntimeRepo) SaveResult(_ context.Context, _ string, _ string, resp d.TextGenerationResponse) error {
	r.savedResp = &resp
	r.savedCount++
	return nil
}

func (r *stubRuntimeRepo) SaveRawResult(context.Context, string, string, string, json.RawMessage) error {
	return nil
}

type stubDriver struct {
	d.Gateway
	onChat   func(context.Context, d.TextGenerationRequest) (d.TextGenerationResponse, error)
	onDecide func(context.Context, d.DecisionRequest) (d.DecisionResult, error)
}

func (s *stubDriver) GenerateChat(ctx context.Context, req d.TextGenerationRequest) (d.TextGenerationResponse, error) {
	return s.onChat(ctx, req)
}

func (s *stubDriver) Decide(ctx context.Context, req d.DecisionRequest) (d.DecisionResult, error) {
	return s.onDecide(ctx, req)
}

func newFailoverTestRuntime(plan d.GatewayPlan) (*GatewayRuntime, *stubRuntimeBudgetRepo, *stubRuntimeAdmission, *stubRuntimeRepo) {
	budgetRepo := &stubRuntimeBudgetRepo{}
	budgetSvc := &Budget{opts: BudgetOptions{
		Repository: budgetRepo,
		UoW:        stubUnitOfWork{},
		Now:        time.Now,
		OnEvent:    func(context.Context, d.BudgetEvent) error { return nil },
	}}
	admission := &stubRuntimeAdmission{}
	repo := &stubRuntimeRepo{plan: plan, invID: uuid.NewString()}
	rt, err := NewGatewayRuntime(GatewayRuntimeOptions{
		Budget:     budgetSvc,
		Admission:  admission,
		Repository: repo,
		UoW:        stubUnitOfWork{},
	})
	if err != nil {
		panic(err)
	}
	return rt, budgetRepo, admission, repo
}

func TestGatewayRuntimeFailoverAndPreOutputRefund(t *testing.T) {
	tenantID := uuid.NewString()
	modelID := uuid.NewString()
	ch1, ch2 := uuid.NewString(), uuid.NewString()
	k1, k2 := uuid.NewString(), uuid.NewString()

	plan := d.GatewayPlan{
		InvocationKind:  d.InvocationChat,
		ModelType:       d.ModelTypeLLM,
		Protocol:        d.ProtocolOpenAI,
		Capabilities:    []string{"text", "tools"},
		ContextWindow:   100000,
		MaxOutputTokens: 2000,
		TimeoutSeconds:  30,
		MaxRetries:      2,
		Temperature:     0.7,
		Candidates: []d.Selection{
			{ChannelID: ch1, KeyID: k1, Protocol: d.ProtocolOpenAI, ChannelPriority: 1},
			{ChannelID: ch2, KeyID: k2, Protocol: d.ProtocolOpenAI, ChannelPriority: 2},
		},
		KeyVersions:  map[string]string{k1: "v1", k2: "v1"},
		KeyProtocols: map[string]string{k1: d.ProtocolOpenAI, k2: d.ProtocolOpenAI},
	}

	t.Run("retries backup channel in same request when attempt 1 returns 503 pre-output", func(t *testing.T) {
		rt, budgetRepo, admission, _ := newFailoverTestRuntime(plan)
		zeroTemp := 0.0
		var seenChannels []string
		var seenTemps []float64
		drv := &stubDriver{
			onChat: func(_ context.Context, req d.TextGenerationRequest) (d.TextGenerationResponse, error) {
				seenChannels = append(seenChannels, req.Dispatch.Lease.ChannelID)
				seenTemps = append(seenTemps, req.Temperature)
				if req.Dispatch.Lease.ChannelID == ch1 {
					return d.TextGenerationResponse{}, fakeFailoverHTTPStatusErr{code: 503, msg: "upstream unavailable"}
				}
				return d.TextGenerationResponse{
					Content: "recovered",
					Usage:   &d.TokenUsage{PromptTokens: 12, CompletionTokens: 8},
				}, nil
			},
		}

		resp, err := rt.generate(context.Background(), drv, d.TextGenerationRequest{
			TenantID:            tenantID,
			ModelID:             modelID,
			ExecutionKey:        "failover-1",
			Model:               "test-llm",
			ExplicitTemperature: &zeroTemp,
			Messages:            []d.ChatMessage{{Role: "user", Content: "hi"}},
		})
		if err != nil {
			t.Fatalf("expected failover to succeed, got err: %v", err)
		}
		if resp.Content != "recovered" {
			t.Fatalf("unexpected content: %q", resp.Content)
		}
		if len(seenChannels) != 2 || seenChannels[0] != ch1 || seenChannels[1] != ch2 {
			t.Fatalf("unexpected dispatch order: %v", seenChannels)
		}
		if seenTemps[0] != 0.0 || seenTemps[1] != 0.0 {
			t.Fatalf("expected explicit 0.0 temperature preserved, got: %v", seenTemps)
		}
		if len(budgetRepo.settlements) != 2 {
			t.Fatalf("expected 2 attempt settlements, got %d", len(budgetRepo.settlements))
		}
		if budgetRepo.settlements[0].Status != "failed" || budgetRepo.settlements[0].RawUsage == nil || *budgetRepo.settlements[0].RawUsage != (billingexpr.RawUsage{}) {
			t.Fatalf("attempt 1 503 should settle with 0 RawUsage refund, got: %+v", budgetRepo.settlements[0])
		}
		if budgetRepo.settlements[1].Status != "succeeded" || budgetRepo.settlements[1].RawUsage.OutputTokens != 8 {
			t.Fatalf("attempt 2 settlement mismatch: %+v", budgetRepo.settlements[1])
		}
		if len(admission.reports) != 2 || admission.reports[0].Kind != d.OutcomeServiceFailure || admission.reports[1].Kind != d.OutcomeSuccess {
			t.Fatalf("unexpected admission outcomes: %+v", admission.reports)
		}
	})

	t.Run("single candidate 502 and pre-output cancel refund 100%", func(t *testing.T) {
		singlePlan := plan
		singlePlan.Candidates = plan.Candidates[:1]
		for _, tc := range []struct {
			name       string
			callErr    error
			wantStatus string
		}{
			{name: "upstream 502", callErr: fakeFailoverHTTPStatusErr{code: 502, msg: "bad gateway"}, wantStatus: "failed"},
			{name: "pre-output cancel", callErr: context.Canceled, wantStatus: "cancelled"},
			{name: "timeout", callErr: errors.Join(context.DeadlineExceeded), wantStatus: "failed"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				rt, budgetRepo, _, _ := newFailoverTestRuntime(singlePlan)
				drv := &stubDriver{
					onChat: func(_ context.Context, _ d.TextGenerationRequest) (d.TextGenerationResponse, error) {
						return d.TextGenerationResponse{}, tc.callErr
					},
				}
				_, err := rt.generate(context.Background(), drv, d.TextGenerationRequest{
					TenantID:     tenantID,
					ModelID:      modelID,
					ExecutionKey: "refund-" + tc.name,
					Model:        "test-llm",
					Messages:     []d.ChatMessage{{Role: "user", Content: "hi"}},
				})
				if err == nil {
					t.Fatal("expected error")
				}
				if len(budgetRepo.settlements) != 1 {
					t.Fatalf("expected 1 settlement, got %d", len(budgetRepo.settlements))
				}
				s := budgetRepo.settlements[0]
				if s.Status != tc.wantStatus || s.RawUsage == nil || *s.RawUsage != (billingexpr.RawUsage{}) {
					t.Fatalf("expected %s full-refund zero RawUsage, got: %+v", tc.wantStatus, s)
				}
			})
		}
	})

	t.Run("single candidate transient EOF retries with 0-cost attempt 1 and succeeds", func(t *testing.T) {
		singlePlan := plan
		singlePlan.Candidates = plan.Candidates[:1]
		rt, budgetRepo, _, _ := newFailoverTestRuntime(singlePlan)
		attempts := 0
		drv := &stubDriver{
			onChat: func(_ context.Context, _ d.TextGenerationRequest) (d.TextGenerationResponse, error) {
				attempts++
				if attempts == 1 {
					return d.TextGenerationResponse{}, io.EOF
				}
				return d.TextGenerationResponse{
					Content: "recovered after eof",
					Usage:   &d.TokenUsage{PromptTokens: 12, CompletionTokens: 6, TotalTokens: 18, InputTokens: 12, OutputTokens: 6},
				}, nil
			},
		}
		resp, err := rt.generate(context.Background(), drv, d.TextGenerationRequest{
			TenantID:     tenantID,
			ModelID:      modelID,
			ExecutionKey: "single-eof-retry",
			Model:        "test-llm",
			Messages:     []d.ChatMessage{{Role: "user", Content: "hi"}},
		})
		if err != nil {
			t.Fatalf("expected single-channel transient EOF retry to succeed, got: %v", err)
		}
		if resp.Content != "recovered after eof" || attempts != 2 {
			t.Fatalf("unexpected resp/attempts: %q %d", resp.Content, attempts)
		}
		if len(budgetRepo.settlements) != 2 {
			t.Fatalf("expected 2 settlements, got %d", len(budgetRepo.settlements))
		}
		if budgetRepo.settlements[0].Status != "failed" || budgetRepo.settlements[0].RawUsage == nil || *budgetRepo.settlements[0].RawUsage != (billingexpr.RawUsage{}) {
			t.Fatalf("attempt 1 EOF should refund with zero RawUsage, got: %+v", budgetRepo.settlements[0])
		}
	})

	t.Run("single candidate 429 does not retry and runtimePublicError normalizes EOF", func(t *testing.T) {
		singlePlan := plan
		singlePlan.Candidates = plan.Candidates[:1]
		rt, budgetRepo, _, _ := newFailoverTestRuntime(singlePlan)
		attempts := 0
		drv := &stubDriver{
			onChat: func(_ context.Context, _ d.TextGenerationRequest) (d.TextGenerationResponse, error) {
				attempts++
				return d.TextGenerationResponse{}, fakeFailoverHTTPStatusErr{code: 429, msg: "rate limit"}
			},
		}
		_, err := rt.generate(context.Background(), drv, d.TextGenerationRequest{
			TenantID:     tenantID,
			ModelID:      modelID,
			ExecutionKey: "single-429-no-retry",
			Model:        "test-llm",
			Messages:     []d.ChatMessage{{Role: "user", Content: "hi"}},
		})
		if err == nil || attempts != 1 || len(budgetRepo.settlements) != 1 {
			t.Fatalf("expected single 429 attempt without retry, got err=%v attempts=%d settlements=%d", err, attempts, len(budgetRepo.settlements))
		}
		var appErr *pe.AppError
		if pub := runtimePublicError(io.EOF); !errors.As(pub, &appErr) || appErr.Code != "llm.upstream_outcome_unknown" {
			t.Fatalf("expected runtimePublicError(io.EOF) AppError code llm.upstream_outcome_unknown, got %v", pub)
		}
	})

	t.Run("aborts failover when attempt 1 settlement fails to prevent double charge", func(t *testing.T) {
		rt, budgetRepo, _, _ := newFailoverTestRuntime(plan)
		budgetRepo.settleErr = errors.New("db settle failed")
		var seenChannels []string
		drv := &stubDriver{
			onChat: func(_ context.Context, req d.TextGenerationRequest) (d.TextGenerationResponse, error) {
				seenChannels = append(seenChannels, req.Dispatch.Lease.ChannelID)
				return d.TextGenerationResponse{}, fakeFailoverHTTPStatusErr{code: 503, msg: "upstream unavailable"}
			},
		}
		_, err := rt.generate(context.Background(), drv, d.TextGenerationRequest{
			TenantID:     tenantID,
			ModelID:      modelID,
			ExecutionKey: "failover-settle-err",
			Model:        "test-llm",
			Messages:     []d.ChatMessage{{Role: "user", Content: "hi"}},
		})
		if err == nil || !errors.Is(err, d.ErrOutcomeUnknown) {
			t.Fatalf("expected ErrOutcomeUnknown when attempt 1 settle fails, got %v", err)
		}
		if len(seenChannels) != 1 || len(budgetRepo.reserves) != 1 {
			t.Fatalf("expected failover to abort after attempt 1 settle error, got channels=%v reserves=%d", seenChannels, len(budgetRepo.reserves))
		}
	})

	t.Run("multi-candidate plan fails over on pre-output ErrUnexpectedEOF", func(t *testing.T) {
		rt, budgetRepo, admission, _ := newFailoverTestRuntime(plan)
		var seenChannels []string
		drv := &stubDriver{
			onChat: func(_ context.Context, req d.TextGenerationRequest) (d.TextGenerationResponse, error) {
				seenChannels = append(seenChannels, req.Dispatch.Lease.ChannelID)
				if req.Dispatch.Lease.ChannelID == ch1 {
					return d.TextGenerationResponse{}, io.ErrUnexpectedEOF
				}
				return d.TextGenerationResponse{
					Content: "ok-after-eof",
					Usage:   &d.TokenUsage{PromptTokens: 10, CompletionTokens: 5},
				}, nil
			},
		}
		resp, err := rt.generate(context.Background(), drv, d.TextGenerationRequest{
			TenantID:     tenantID,
			ModelID:      modelID,
			ExecutionKey: "multi-eof-failover",
			Model:        "test-llm",
			Messages:     []d.ChatMessage{{Role: "user", Content: "hi"}},
		})
		if err != nil {
			t.Fatalf("expected multi-candidate ErrUnexpectedEOF failover to succeed, got %v", err)
		}
		if resp.Content != "ok-after-eof" || len(seenChannels) != 2 || seenChannels[0] != ch1 || seenChannels[1] != ch2 {
			t.Fatalf("unexpected failover result resp=%+v channels=%v", resp, seenChannels)
		}
		if len(budgetRepo.settlements) != 2 || len(admission.reports) != 2 || admission.reports[0].Kind != d.OutcomeServiceFailure {
			t.Fatalf("expected attempt 1 ServiceFailure report and 2 settlements, got reports=%+v settlements=%d", admission.reports, len(budgetRepo.settlements))
		}
	})
}

func TestGatewayRuntimeDecision401ScopesAwayFromKeyInvalidation(t *testing.T) {
	tenantID := uuid.NewString()
	modelID := uuid.NewString()
	ch1 := uuid.NewString()
	key1 := uuid.NewString()

	plan := d.GatewayPlan{
		InvocationKind:  d.InvocationDecision,
		ModelType:       d.ModelTypeDecision,
		Protocol:        d.ProtocolGemini,
		Capabilities:    []string{"decision"},
		ContextWindow:   100000,
		MaxOutputTokens: 0,
		TimeoutSeconds:  10,
		MaxRetries:      0,
		KeyVersions:     map[string]string{key1: "v1"},
		KeyProtocols:    map[string]string{key1: d.ProtocolGemini},
		Candidates: []d.Selection{
			{ChannelID: ch1, KeyID: key1, ChannelPriority: 1, ChannelWeight: 10, KeyWeight: 10, ChannelRPM: 100, KeyRPM: 100, ChannelConcurrency: 10, KeyConcurrency: 10, Protocol: d.ProtocolGemini, BaseURL: "https://ai.basui.online"},
		},
	}

	rt, budgetRepo, admission, _ := newFailoverTestRuntime(plan)
	drv := &stubDriver{
		onDecide: func(_ context.Context, _ d.DecisionRequest) (d.DecisionResult, error) {
			return d.DecisionResult{}, fakeFailoverHTTPStatusErr{code: 401, msg: "Invalid token"}
		},
	}
	_, err := rt.decide(context.Background(), drv, d.DecisionRequest{
		TenantID:     tenantID,
		ModelID:      modelID,
		ExecutionKey: "decision-401-scope",
		Model:        "gemini-decision-1",
		Prompt:       "Should allow?",
		Questions: []d.DecisionQuestion{
			{Name: "allow", Kind: d.DecisionKindBoolean, Prompt: "Should allow?"},
		},
	})
	if err == nil {
		t.Fatal("expected decision 401 error")
	}
	if len(budgetRepo.settlements) != 1 || budgetRepo.settlements[0].Status != "failed" {
		t.Fatalf("expected 1 failed settlement refund (err=%v), got %+v", err, budgetRepo.settlements)
	}
	if len(admission.reports) != 1 || admission.reports[0].Kind != d.OutcomeServiceFailure {
		t.Fatalf("expected decision 401 to report OutcomeServiceFailure instead of OutcomeCredentialInvalid, got %+v", admission.reports)
	}
}
