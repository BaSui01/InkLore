package domain

import (
	"InkLore/internal/llm/billingexpr"
	"context"
	"errors"
	"math/big"
	"time"
)

const MaxMicros int64 = 9000000000000000
const MaxPrice int64 = 1000000000000
const MaxRevision int64 = 9007199254740991

var (
	ErrInvalid              = errors.New("llm.invalid_configuration")
	ErrConflict             = errors.New("llm.version_conflict")
	ErrInUse                = errors.New("llm.resource_in_use")
	ErrNotFound             = errors.New("platform.resource_not_found")
	ErrCapacity             = errors.New("llm.capacity_exceeded")
	ErrCapacityUnavailable  = errors.New("llm.capacity_unavailable")
	ErrBudget               = errors.New("llm.budget_exceeded")
	ErrBudgetMissing        = errors.New("llm.budget_not_configured")
	ErrCommitted            = errors.New("llm.budget_below_committed")
	ErrPricing              = errors.New("llm.pricing_missing")
	ErrPricingConflict      = errors.New("llm.pricing_effective_conflict")
	ErrPolicy               = errors.New("llm.policy_unavailable")
	ErrCapability           = errors.New("llm.capability_mismatch")
	ErrSecret               = errors.New("llm.secret_unavailable")
	ErrStructured           = errors.New("llm.structured_output_invalid")
	ErrOutcomeUnknown       = errors.New("llm.upstream_outcome_unknown")
	ErrBudgetState          = errors.New("llm.budget_state_invalid")
	ErrChannelUnavailable   = errors.New("llm.channel_unavailable")
	ErrVisionNotSupported   = errors.New("llm.vision_not_supported")
	ErrOutputTokensExceeded = errors.New("llm.output_tokens_exceeded")
	ErrInputTokensExceeded  = errors.New("llm.input_tokens_exceeded")
	ErrUsageMissing         = errors.New("llm.usage_missing")
	ErrWalletInsufficient   = errors.New("llm.wallet_insufficient")
	ErrBillingGroupInvalid  = errors.New("llm.billing_group_invalid")
)

type Tokens struct{ Input, Output, Cached int64 }

// Cost uses exact intermediate arithmetic and independently rounds each term up.
func Cost(price PriceSnapshot, t Tokens) (int64, error) {
	if t.Input < 0 || t.Output < 0 || t.Cached < 0 || t.Cached > t.Input || t.Input > 2147483647 || t.Output > 2147483647 {
		return 0, ErrInvalid
	}
	sum := new(big.Int)
	for _, pair := range [][2]int64{{t.Input - t.Cached, price.InputMicrosPerMillion}, {t.Cached, price.CacheMicrosPerMillion}, {t.Output, price.OutputMicrosPerMillion}} {
		if pair[1] < 0 || pair[1] > MaxPrice {
			return 0, ErrInvalid
		}
		product := new(big.Int).Mul(big.NewInt(pair[0]), big.NewInt(pair[1]))
		product.Add(product, big.NewInt(999999))
		product.Quo(product, big.NewInt(1000000))
		sum.Add(sum, product)
	}
	if !sum.IsInt64() || sum.Int64() > MaxMicros {
		return 0, ErrInvalid
	}
	return sum.Int64(), nil
}

type ReserveInput struct {
	RunBilling                                       *RunBilling
	TenantID, InvocationID, PolicyVersionID, ModelID string
	ChannelID                                        string
	ActorUserID                                      *string
	Attempt                                          int
	InputTokens, MaxOutputTokens                     int64
	EstimatedImageCount                              int64
	MaxCostMicros                                    *int64
	Protocol                                         string
	RequestParams                                    map[string]any
	RequestHeaders                                   map[string]string
}

type Reservation struct {
	ID, TenantID, InvocationID, PolicyVersionID, ModelID, PricingRevisionID, BusinessDate, Status string
	ChannelID, KeyID                                                                              *string
	Protocol                                                                                      string
	ActorUserID, BillingGroupCode                                                                 *string
	FrozenExprSource                                                                              string
	FrozenGroupRatio                                                                              float64
	FrozenUSDToCNYRate                                                                            float64
	ReservedNanoUSD                                                                               int64
	SettledNanoUSD                                                                                *int64
	Attempt                                                                                       int
	ReservedMicros                                                                                int64
	LeaseUntil                                                                                    time.Time
	Fresh                                                                                         bool
	Revision                                                                                      int64
}

type Settlement struct {
	RouteReason                              string
	TenantID, ReservationID, TraceID, Status string
	ActorID                                  *string
	Tokens                                   *Tokens
	RawUsage                                 *billingexpr.RawUsage
	Protocol                                 string
	RequestParams                            map[string]any
	RequestHeaders                           map[string]string
	EstimateReason                           string
	ErrorCode                                *string
	DurationMS                               int64
}

type Selection struct {
	ChannelID, KeyID, Protocol, BaseURL                    string
	ChannelPriority, ChannelWeight, KeyWeight              int
	ChannelRPM, KeyRPM, ChannelConcurrency, KeyConcurrency int
}

// BudgetUpdate is the complete frozen PUT body; HTTP validates required fields.
type BudgetUpdate struct {
	ExpectedRevision int64    `json:"expected_revision"`
	DailyLimitMicros int64    `json:"daily_limit_micros"`
	USDToCNYRate     *float64 `json:"usd_to_cny_rate,omitempty"`
}

type BillingGroup struct {
	ID                   string  `json:"id"`
	Revision             int64   `json:"revision"`
	CreatedAt            string  `json:"created_at"`
	UpdatedAt            string  `json:"updated_at"`
	Code                 string  `json:"code"`
	Name                 string  `json:"name"`
	GroupRatio           float64 `json:"group_ratio"`
	PreConsumeMultiplier float64 `json:"pre_consume_multiplier"`
	IsDefault            bool    `json:"is_default"`
}

type BillingGroupInput struct {
	Code                 string  `json:"code"`
	Name                 string  `json:"name"`
	GroupRatio           float64 `json:"group_ratio"`
	PreConsumeMultiplier float64 `json:"pre_consume_multiplier"`
	IsDefault            bool    `json:"is_default"`
}

type BillingGroupUpdate struct {
	Code                 string  `json:"code"`
	Name                 string  `json:"name"`
	GroupRatio           float64 `json:"group_ratio"`
	PreConsumeMultiplier float64 `json:"pre_consume_multiplier"`
	IsDefault            bool    `json:"is_default"`
	ExpectedRevision     int64   `json:"expected_revision"`
}

type UserWallet struct {
	UserID                string `json:"user_id"`
	GroupCode             string `json:"group_code"`
	BalanceNanoUSD        int64  `json:"balance_nano_usd"`
	TotalRechargedNanoUSD int64  `json:"total_recharged_nano_usd"`
	TotalConsumedNanoUSD  int64  `json:"total_consumed_nano_usd"`
	Status                string `json:"status"`
	Revision              int64  `json:"revision"`
	UpdatedAt             string `json:"updated_at"`
}

type WalletTransaction struct {
	ID                  string  `json:"id"`
	UserID              string  `json:"user_id"`
	TxKind              string  `json:"tx_kind"`
	AmountNanoUSD       int64   `json:"amount_nano_usd"`
	BalanceAfterNanoUSD int64   `json:"balance_after_nano_usd"`
	ReferenceID         *string `json:"reference_id"`
	Note                string  `json:"note"`
	CreatedAt           string  `json:"created_at"`
}

type WalletAdjustInput struct {
	DeltaNanoUSD     int64   `json:"delta_nano_usd"`
	TxKind           string  `json:"tx_kind,omitempty"`
	GroupCode        *string `json:"group_code,omitempty"`
	Status           *string `json:"status,omitempty"`
	Note             string  `json:"note,omitempty"`
	ExpectedRevision *int64  `json:"expected_revision,omitempty"`
}

type CreatorWalletReceipt struct {
	UsageID           string         `json:"usage_id"`
	ModelID           string         `json:"model_id"`
	MatchedTier       string         `json:"matched_tier"`
	InputTokens       int64          `json:"input_tokens"`
	OutputTokens      int64          `json:"output_tokens"`
	CachedInputTokens int64          `json:"cached_input_tokens"`
	CostNanoUSD       int64          `json:"cost_nano_usd"`
	CostMicros        int64          `json:"cost_micros"`
	Currency          string         `json:"currency"`
	BillingTrace      map[string]any `json:"billing_trace,omitempty"`
	CreatedAt         string         `json:"created_at"`
}

type CreatorWalletTrendPoint struct {
	Bucket            string `json:"bucket"`
	Label             string `json:"label"`
	RequestCount      int64  `json:"request_count"`
	InputTokens       int64  `json:"input_tokens"`
	OutputTokens      int64  `json:"output_tokens"`
	CachedInputTokens int64  `json:"cached_input_tokens"`
	CostNanoUSD       int64  `json:"cost_nano_usd"`
	CostMicros        int64  `json:"cost_micros"`
}

type CreatorWalletModelStat struct {
	ModelID           string `json:"model_id"`
	RequestCount      int64  `json:"request_count"`
	InputTokens       int64  `json:"input_tokens"`
	OutputTokens      int64  `json:"output_tokens"`
	CachedInputTokens int64  `json:"cached_input_tokens"`
	CostNanoUSD       int64  `json:"cost_nano_usd"`
	CostMicros        int64  `json:"cost_micros"`
}

type CreatorWalletAnalytics struct {
	Range             string                    `json:"range"`
	Granularity       string                    `json:"granularity"`
	TotalRequests     int64                     `json:"total_requests"`
	TotalInputTokens  int64                     `json:"total_input_tokens"`
	TotalOutputTokens int64                     `json:"total_output_tokens"`
	TotalCachedTokens int64                     `json:"total_cached_tokens"`
	TotalCostNanoUSD  int64                     `json:"total_cost_nano_usd"`
	TotalCostMicros   int64                     `json:"total_cost_micros"`
	Series            []CreatorWalletTrendPoint `json:"series"`
	ByModel           []CreatorWalletModelStat  `json:"by_model"`
}

type CreatorWalletSummary struct {
	Wallet               UserWallet              `json:"wallet"`
	GroupName            string                  `json:"group_name"`
	GroupRatio           float64                 `json:"group_ratio"`
	PreConsumeMultiplier float64                 `json:"pre_consume_multiplier"`
	USDToCNYRate         float64                 `json:"usd_to_cny_rate"`
	RecentReceipts       []CreatorWalletReceipt  `json:"recent_receipts"`
	ReceiptsTotal        int64                   `json:"receipts_total"`
	ReceiptsPage         int                     `json:"receipts_page"`
	ReceiptsPageSize     int                     `json:"receipts_page_size"`
	Analytics            *CreatorWalletAnalytics `json:"analytics,omitempty"`
}

type BillingGroupListQuery struct {
	Limit      int
	BeforeTime string
	BeforeID   string
}

type WalletListQuery struct {
	Limit      int
	UserID     string
	BeforeTime string
	BeforeID   string
}

type WalletTransactionListQuery struct {
	Limit      int
	UserID     string
	BeforeTime string
	BeforeID   string
}

type BudgetEvent struct {
	TenantID, ResourceID, Action string
	Revision                     int64
	UsageID                      string
}

type DispatchInput struct {
	TenantID, ReservationID, ChannelID, KeyID string
	Protocol                                  string
	SecretVersion                             string
	Deadline                                  time.Time
	InputTokens                               int64
	MaxOutputTokens                           int64
	EstimatedImageCount                       int64
	RequestParams                             map[string]any
	RequestHeaders                            map[string]string
}

// SettlementInput carries only trusted dispatch metadata; never reconstruct a
// rotated secret version from the current key row during crash recovery.
type SettlementInput struct {
	Settlement
	SecretVersion   *string
	EstimatedTokens *Tokens
	OnlyExpired     bool
}

type BudgetRepository interface {
	Get(context.Context, string, time.Time) (Budget, error)
	Provision(context.Context, string, time.Time) error
	Configure(context.Context, string, BudgetUpdate, time.Time) (Budget, error)
	Reserve(context.Context, ReserveInput, time.Time) (Reservation, bool, error)
	MarkDispatch(context.Context, DispatchInput, time.Time) (Reservation, bool, error)
	Renew(context.Context, string, string, time.Time, time.Time) error
	Release(context.Context, string, string, time.Time, bool) (int64, error)
	ReleasePrepared(context.Context, Reservation, time.Time) (int64, error)
	Settle(context.Context, SettlementInput, time.Time) (*Usage, bool, error)
	Expired(context.Context, time.Time, int) ([]Reservation, error)
}

type WalletRepository interface {
	ListBillingGroups(context.Context, string, BillingGroupListQuery) ([]BillingGroup, error)
	CreateBillingGroup(context.Context, string, BillingGroupInput, time.Time) (BillingGroup, error)
	UpdateBillingGroup(context.Context, string, string, BillingGroupUpdate, time.Time) (BillingGroup, error)
	ListWallets(context.Context, string, WalletListQuery) ([]UserWallet, error)
	ListWalletTransactions(context.Context, string, WalletTransactionListQuery) ([]WalletTransaction, error)
	AdjustWallet(context.Context, string, string, WalletAdjustInput, time.Time) (UserWallet, error)
	GetCreatorWalletSummary(context.Context, string, string) (CreatorWalletSummary, error)
	GetCreatorWalletSummaryPage(context.Context, string, string, int, int) (CreatorWalletSummary, error)
	GetCreatorWalletSummaryQuery(context.Context, string, string, int, int, string) (CreatorWalletSummary, error)
}

// DependencyGap identifies missing trusted inputs without inventing a policy or receipt.
type BudgetDependencyGap struct{ Capability string }

func (e *BudgetDependencyGap) Error() string { return "llm.budget_dependency_missing: " + e.Capability }
func (e *BudgetDependencyGap) Unwrap() error { return ErrPolicy }

const AdmissionLeaseDuration = 30 * time.Second
const AdmissionHeartbeatInterval = 10 * time.Second

// AdmissionRequest contains catalog snapshots only; no prompt or credential.
// All candidates belong to the one model whose attempt budget was reserved.
type AdmissionRequest struct {
	TenantID, InvocationID, ModelID string
	Attempt                         int
	Candidates                      []Selection
	KeyVersions                     map[string]string
}

type AdmissionLease struct {
	TenantID, InvocationID, ModelID, ChannelID, KeyID, Protocol, Token, KeyVersion, BaseURL string
	Attempt                                                                                 int
	ExpiresAt                                                                               time.Time
}

type AdmissionFailure struct {
	Cause             error
	RetryAfterSeconds int64
}

func (e *AdmissionFailure) Error() string { return e.Cause.Error() }
func (e *AdmissionFailure) Unwrap() error { return e.Cause }

type ProviderOutcome struct {
	Kind              string
	RetryAfterSeconds int64
}

const (
	OutcomeSuccess            = "success"
	OutcomeServiceFailure     = "service_failure"
	OutcomeRateLimited        = "rate_limited"
	OutcomeCredentialInvalid  = "credential_invalid"
	OutcomeKeyUnavailable     = "key_unavailable"
	OutcomeBaseURLUnavailable = "base_url_unavailable"
	OutcomeNeutral            = "neutral"
)

type AdmissionPort interface {
	Acquire(context.Context, AdmissionRequest) (AdmissionLease, error)
	Renew(context.Context, AdmissionLease) error
	Release(context.Context, AdmissionLease) error
	// AbortUndispatched may only follow an ownership-fenced PG release proving
	// this prepared reservation never dispatched. Normal release retains dedup.
	AbortUndispatched(context.Context, AdmissionLease) error
	Report(context.Context, AdmissionLease, ProviderOutcome) error
}

// RecoveryProbePort must query persistent PG reservations, including uncancellable
// in-flight dispatches until their maximum invocation deadline. Redis is not proof.
type RecoverySnapshot struct {
	Inflight       bool
	LatestDeadline time.Time
}

type RecoveryProbePort interface {
	AdmissionRecovery(context.Context, string) (RecoverySnapshot, error)
}

// KeyHealthPort persists invalid credentials; the adapter must compare the secret
// version so a late failure cannot invalidate a newly rotated credential.
type KeyHealthPort interface {
	InvalidateCredential(context.Context, string, string, string) error
}
