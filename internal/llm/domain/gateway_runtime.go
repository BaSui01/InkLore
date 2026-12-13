package domain

import (
	"context"
	"encoding/json"
	"strings"
)

// InvocationKind identifies the single-standard gateway execution pipeline for a model call.
type InvocationKind string

const (
	InvocationChat      InvocationKind = "chat"
	InvocationStream    InvocationKind = "chat_stream"
	InvocationImage     InvocationKind = "image"
	InvocationDecision  InvocationKind = "decision"
	InvocationEmbedding InvocationKind = "embedding"
	InvocationRerank    InvocationKind = "rerank"
)

// ExpectedModelType returns the catalog model_type required for this invocation kind.
func (k InvocationKind) ExpectedModelType() (string, bool) {
	switch k {
	case InvocationChat, InvocationStream:
		return ModelTypeLLM, true
	case InvocationImage:
		return ModelTypeImage, true
	case InvocationDecision:
		return ModelTypeDecision, true
	case InvocationEmbedding:
		return ModelTypeEmbedding, true
	case InvocationRerank:
		return ModelTypeRerank, true
	default:
		return "", false
	}
}

type gatewayDispatchContextKey struct{}
type gatewayActorUserIDContextKey struct{}
type runBillingKey struct{}

// RunBilling is supplied by the worker, never by the provider payload.
// A zero limit allows unlimited spend within the wallet and tenant limits.
type RunBilling struct {
	RunID, NodeID string
	LimitMicros   int64
}

func WithRunBilling(ctx context.Context, billing RunBilling) context.Context {
	return context.WithValue(ctx, runBillingKey{}, billing)
}

func RunBillingFromContext(ctx context.Context) *RunBilling {
	billing, ok := ctx.Value(runBillingKey{}).(RunBilling)
	if !ok {
		return nil
	}
	return &billing
}

// WithGatewayDispatch attaches a leased PG dispatch to ctx for downstream drivers.
func WithGatewayDispatch(ctx context.Context, dispatch GatewayDispatch) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, gatewayDispatchContextKey{}, dispatch)
}

// GatewayDispatchFromContext extracts a leased PG dispatch from ctx when present.
func GatewayDispatchFromContext(ctx context.Context) *GatewayDispatch {
	if ctx == nil {
		return nil
	}
	dispatch, ok := ctx.Value(gatewayDispatchContextKey{}).(GatewayDispatch)
	if !ok || dispatch.ReservationID == "" {
		return nil
	}
	cp := dispatch
	return &cp
}

// WithGatewayActorUserID attaches the acting user ID to ctx for wallet billing.
func WithGatewayActorUserID(ctx context.Context, userID string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	trimmed := strings.TrimSpace(userID)
	if trimmed == "" {
		return ctx
	}
	return context.WithValue(ctx, gatewayActorUserIDContextKey{}, trimmed)
}

// GatewayActorUserIDFromContext extracts the acting user ID from ctx when present.
func GatewayActorUserIDFromContext(ctx context.Context) *string {
	if ctx == nil {
		return nil
	}
	userID, ok := ctx.Value(gatewayActorUserIDContextKey{}).(string)
	if !ok {
		return nil
	}
	trimmed := strings.TrimSpace(userID)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

// GatewayPlan contains catalog metadata only. Secret material is resolved by
// the provider adapter after the selected reservation is marked dispatched.
type GatewayPlan struct {
	ModelName                string
	DataBoundary             string
	RouteClass               string
	InvocationKind           InvocationKind
	ModelType                string
	Protocol                 string
	Capabilities             []string
	Metadata                 map[string]any
	ContextWindow            int64
	MaxInputTokens           int64
	MaxOutputTokens          int64
	EmbeddingDimensions      *int64
	SupportedThinkingEfforts []string
	SupportsVision           bool
	PerImageFixedPricing     bool
	TimeoutSeconds           int
	MaxRetries               int
	Temperature              float64
	PolicyPrimaryModelID     string
	FallbackModelIDs         []string
	Candidates               []Selection
	KeyVersions              map[string]string
	KeyProtocols             map[string]string
}

// HasCapability reports whether the planned model declares cap.
func (p GatewayPlan) HasCapability(cap string) bool {
	target := strings.ToLower(strings.TrimSpace(cap))
	if target == "" {
		return false
	}
	if target == "vision" && p.SupportsVision {
		return true
	}
	for _, c := range p.Capabilities {
		if strings.EqualFold(strings.TrimSpace(c), target) {
			return true
		}
	}
	return false
}

// SupportsThinkingEffort reports whether effort is explicitly enabled on the planned model.
func (p GatewayPlan) SupportsThinkingEffort(effort string) bool {
	target := strings.ToLower(strings.TrimSpace(effort))
	if target == "" {
		return false
	}
	for _, item := range p.SupportedThinkingEfforts {
		if strings.EqualFold(strings.TrimSpace(item), target) {
			return true
		}
	}
	return false
}

type GatewayInvocation struct {
	ID          string
	Response    *TextGenerationResponse
	RawResponse json.RawMessage
	Receipt     *Usage
}

type GatewayDispatch struct {
	ReservationID string
	Lease         AdmissionLease
}

// GatewayRuntimeRepository owns only LLM catalog and invocation data. The
// caller supplies an operation key from its persisted command/node/turn.
type GatewayRuntimeRepository interface {
	Plan(context.Context, TextGenerationRequest) (GatewayPlan, error)
	PlanForInvocation(ctx context.Context, kind InvocationKind, tenantID, modelID, policyVersionID, taskKey, executionKey string) (GatewayPlan, error)
	BindInvocation(context.Context, TextGenerationRequest) (GatewayInvocation, error)
	BindOperation(ctx context.Context, tenantID, policyVersionID, modelID, executionKey string, payload any) (GatewayInvocation, error)
	SaveResult(context.Context, string, string, TextGenerationResponse) error
	SaveRawResult(ctx context.Context, tenantID, invocationID, usageRecordID string, responseJSON json.RawMessage) error
}
