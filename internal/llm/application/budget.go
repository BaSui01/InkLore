package application

import (
	d "InkLore/internal/llm/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/timeutil"
	"InkLore/internal/platform/uow"
	"context"
	"errors"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
)

type BudgetOptions struct {
	Repository d.BudgetRepository
	UoW        UnitOfWork
	Identity   Authorizer
	OnEvent    func(context.Context, d.BudgetEvent) error
	Now        func() time.Time
}
type Budget struct{ opts BudgetOptions }

// RecoverReservations is a trusted worker entry, never an HTTP operation. Every
// row is rechecked under locks; a renewed live lease is not reclaimed. Crash
// receipts report unknown tokens as zero, estimated=crash, and no secret version.
func (s *Budget) RecoverReservations(ctx context.Context, limit int) (int, error) {
	rows, err := s.opts.Repository.Expired(ctx, s.opts.Now(), limit)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, v := range rows {
		if v.Status == "reserved" {
			if err = s.release(ctx, v.TenantID, v.ID, true); err != nil {
				return count, err
			}
		} else {
			code := "llm.upstream_outcome_unknown"
			_, err = s.SettleWithMetadata(ctx, d.SettlementInput{Settlement: d.Settlement{TenantID: v.TenantID, ReservationID: v.ID, TraceID: strings.ReplaceAll(uuid.NewString(), "-", ""), Status: "unknown", EstimateReason: "crash", ErrorCode: &code}, OnlyExpired: true})
			if err != nil {
				return count, err
			}
		}
		count++
	}
	return count, nil
}

func NewBudget(o BudgetOptions) (*Budget, error) {
	if o.Repository == nil || o.UoW == nil || o.Identity == nil || o.OnEvent == nil {
		return nil, errors.New("llm: budget dependencies required")
	}
	if o.Now == nil {
		o.Now = timeutil.Now
	}
	return &Budget{opts: o}, nil
}
func (s *Budget) Authorize(ctx context.Context, p identity.Principal, write bool) (identity.Principal, error) {
	roles := []string{"operator", "auditor"}
	if write {
		roles = []string{"operator"}
	}
	return s.opts.Identity.Authorize(ctx, p, "admin", roles...)
}
func (s *Budget) Get(ctx context.Context, p identity.Principal) (d.Budget, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return d.Budget{}, err
	}
	v, err := s.opts.Repository.Get(ctx, p.TenantID, s.opts.Now())
	return v, public(err)
}

const (
	reserveInputTokensUpperCap  int64 = 10_000_000
	reserveOutputTokensUpperCap int64 = 1_000_000
	reserveImageCountUpperCap   int64 = 128
)

var billingGroupCodeRegex = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

func budgetPublic(err error) error {
	if err == nil {
		return nil
	}
	for _, pair := range []struct {
		err    error
		status int
	}{
		{d.ErrChannelUnavailable, 503},
		{d.ErrVisionNotSupported, 422},
		{d.ErrOutputTokensExceeded, 422},
		{d.ErrInputTokensExceeded, 422},
		{d.ErrUsageMissing, 502},
		{d.ErrWalletInsufficient, 429},
		{d.ErrBillingGroupInvalid, 422},
	} {
		if errors.Is(err, pair.err) {
			return pe.Contract(pair.status, pair.err.Error(), nil)
		}
	}
	return public(err)
}

func (s *Budget) Configure(ctx context.Context, p identity.Principal, in d.BudgetUpdate) (d.Budget, error) {
	var out d.Budget
	if in.ExpectedRevision < 1 || in.ExpectedRevision >= d.MaxRevision || in.DailyLimitMicros < 0 || in.DailyLimitMicros > d.MaxMicros {
		return out, budgetPublic(d.ErrInvalid)
	}
	if in.USDToCNYRate != nil && (math.IsNaN(*in.USDToCNYRate) || math.IsInf(*in.USDToCNYRate, 0) || *in.USDToCNYRate <= 0 || *in.USDToCNYRate > 1000) {
		return out, budgetPublic(d.ErrInvalid)
	}
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		out, err = s.opts.Repository.Configure(tx, p.TenantID, in, s.opts.Now())
		if err != nil {
			return err
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: p.TenantID, ResourceID: out.ID, Action: "llm.budget_configured", Revision: out.Revision})
	})
	return out, budgetPublic(err)
}
func (s *Budget) Provision(ctx context.Context, tenant string) error {
	if !uow.InTransaction(ctx) {
		return uow.ErrTransactionRequired
	}
	if !scope.ValidID(tenant) {
		return d.ErrInvalid
	}
	return s.opts.UoW.Within(ctx, func(tx context.Context) error { return s.opts.Repository.Provision(tx, tenant, s.opts.Now()) })
}
func (s *Budget) Reserve(ctx context.Context, in d.ReserveInput) (d.Reservation, error) {
	var out d.Reservation
	if b := in.RunBilling; b != nil && (!scope.ValidID(b.RunID) || !scope.ValidID(b.NodeID) || b.LimitMicros < 0 || b.LimitMicros > d.MaxMicros) {
		return out, d.ErrInvalid
	}
	if !scope.ValidID(in.TenantID) || !scope.ValidID(in.InvocationID) || (in.PolicyVersionID != "" && !scope.ValidID(in.PolicyVersionID)) || !scope.ValidID(in.ModelID) || (in.ActorUserID != nil && !scope.ValidID(*in.ActorUserID)) || in.Attempt < 1 || in.Attempt > 4 || in.InputTokens < 0 || in.InputTokens > reserveInputTokensUpperCap || in.MaxOutputTokens < 0 || in.MaxOutputTokens > reserveOutputTokensUpperCap || in.EstimatedImageCount < 0 || in.EstimatedImageCount > reserveImageCountUpperCap || (in.MaxCostMicros != nil && (*in.MaxCostMicros < 0 || *in.MaxCostMicros > d.MaxMicros)) {
		return out, d.ErrInvalid
	}
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		v, changed, err := s.opts.Repository.Reserve(tx, in, s.opts.Now())
		out = v
		out.Fresh = changed
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: in.TenantID, ResourceID: v.ID, Action: "llm.budget_reserved", Revision: v.Revision})
	})
	return out, err
}
func (s *Budget) MarkDispatch(ctx context.Context, in d.DispatchInput) (d.Reservation, error) {
	var out d.Reservation
	if !scope.ValidID(in.TenantID) || !scope.ValidID(in.ReservationID) || !scope.ValidID(in.ChannelID) || !scope.ValidID(in.KeyID) {
		return out, d.ErrInvalid
	}
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		v, changed, err := s.opts.Repository.MarkDispatch(tx, in, s.opts.Now())
		out = v
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: in.TenantID, ResourceID: v.ID, Action: "llm.budget_dispatched", Revision: v.Revision})
	})
	return out, err
}
func (s *Budget) Renew(ctx context.Context, tenant, id string, deadline time.Time) error {
	if !scope.ValidID(tenant) || !scope.ValidID(id) {
		return d.ErrInvalid
	}
	return s.opts.UoW.Within(ctx, func(tx context.Context) error { return s.opts.Repository.Renew(tx, tenant, id, deadline, s.opts.Now()) })
}
func (s *Budget) Release(ctx context.Context, tenant, id string) error {
	return s.release(ctx, tenant, id, false)
}

// ReleasePrepared proves that this exact reservation generation never
// dispatched. A settled row or a newer owner is not evidence of a safe abort.
func (s *Budget) ReleasePrepared(ctx context.Context, expected d.Reservation) error {
	if !scope.ValidID(expected.TenantID) || !scope.ValidID(expected.ID) || !expected.Fresh || expected.Status != "reserved" || expected.Revision < 1 || expected.Revision >= d.MaxRevision {
		return d.ErrInvalid
	}
	return s.opts.UoW.Within(ctx, func(tx context.Context) error {
		revision, err := s.opts.Repository.ReleasePrepared(tx, expected, s.opts.Now())
		if err != nil || revision == 0 {
			return err
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: expected.TenantID, ResourceID: expected.ID, Action: "llm.budget_released", Revision: revision})
	})
}

func (s *Budget) release(ctx context.Context, tenant, id string, expired bool) error {
	if !scope.ValidID(tenant) || !scope.ValidID(id) {
		return d.ErrInvalid
	}
	return s.opts.UoW.Within(ctx, func(tx context.Context) error {
		revision, err := s.opts.Repository.Release(tx, tenant, id, s.opts.Now(), expired)
		if err != nil {
			return err
		}
		if revision == 0 {
			return nil
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: tenant, ResourceID: id, Action: "llm.budget_released", Revision: revision})
	})
}
func (s *Budget) Settle(ctx context.Context, in d.Settlement) (*d.Usage, error) {
	return s.SettleWithMetadata(ctx, d.SettlementInput{Settlement: in})
}
func (s *Budget) SettleWithMetadata(ctx context.Context, in d.SettlementInput) (*d.Usage, error) {
	var out *d.Usage
	if !scope.ValidID(in.TenantID) || !scope.ValidID(in.ReservationID) {
		return nil, d.ErrInvalid
	}
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		v, changed, err := s.opts.Repository.Settle(tx, in, s.opts.Now())
		out = v
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: in.TenantID, ResourceID: in.ReservationID, UsageID: v.ID, Action: "llm.budget_settled", Revision: v.ReservationRevision})
	})
	return out, err
}

func validCursorAnchor(beforeTime, beforeID string) bool {
	if beforeID == "" && beforeTime == "" {
		return true
	}
	if !scope.ValidID(beforeID) || beforeTime == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339Nano, beforeTime)
	return err == nil && !t.IsZero()
}

func validateBillingGroupFields(code, name string, groupRatio, preConsumeMultiplier float64) error {
	if len(code) < 1 || len(code) > 64 || !billingGroupCodeRegex.MatchString(code) {
		return d.ErrBillingGroupInvalid
	}
	trimmedName := strings.TrimSpace(name)
	if len(trimmedName) < 1 || len(trimmedName) > 128 {
		return d.ErrBillingGroupInvalid
	}
	if math.IsNaN(groupRatio) || math.IsInf(groupRatio, 0) || groupRatio < 0 || groupRatio > 1000 {
		return d.ErrBillingGroupInvalid
	}
	if math.IsNaN(preConsumeMultiplier) || math.IsInf(preConsumeMultiplier, 0) || preConsumeMultiplier < 1 || preConsumeMultiplier > 100 {
		return d.ErrBillingGroupInvalid
	}
	return nil
}

func (s *Budget) walletRepo() (d.WalletRepository, error) {
	repo, ok := s.opts.Repository.(d.WalletRepository)
	if !ok {
		return nil, d.ErrPolicy
	}
	return repo, nil
}

func (s *Budget) ListBillingGroups(ctx context.Context, p identity.Principal, q d.BillingGroupListQuery) ([]d.BillingGroup, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return nil, err
	}
	if q.Limit < 1 || q.Limit > 101 || !validCursorAnchor(q.BeforeTime, q.BeforeID) {
		return nil, budgetPublic(d.ErrInvalid)
	}
	repo, err := s.walletRepo()
	if err != nil {
		return nil, budgetPublic(err)
	}
	items, err := repo.ListBillingGroups(ctx, p.TenantID, q)
	return items, budgetPublic(err)
}

func (s *Budget) CreateBillingGroup(ctx context.Context, p identity.Principal, in d.BillingGroupInput) (d.BillingGroup, error) {
	var out d.BillingGroup
	if err := validateBillingGroupFields(in.Code, in.Name, in.GroupRatio, in.PreConsumeMultiplier); err != nil {
		return out, budgetPublic(err)
	}
	in.Name = strings.TrimSpace(in.Name)
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		repo, err := s.walletRepo()
		if err != nil {
			return err
		}
		out, err = repo.CreateBillingGroup(tx, p.TenantID, in, s.opts.Now())
		if err != nil {
			return err
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: p.TenantID, ResourceID: out.ID, Action: "llm.billing_group_created", Revision: out.Revision})
	})
	return out, budgetPublic(err)
}

func (s *Budget) UpdateBillingGroup(ctx context.Context, p identity.Principal, id string, in d.BillingGroupUpdate) (d.BillingGroup, error) {
	var out d.BillingGroup
	if !scope.ValidID(id) || in.ExpectedRevision < 1 || in.ExpectedRevision >= d.MaxRevision {
		return out, budgetPublic(d.ErrInvalid)
	}
	if err := validateBillingGroupFields(in.Code, in.Name, in.GroupRatio, in.PreConsumeMultiplier); err != nil {
		return out, budgetPublic(err)
	}
	in.Name = strings.TrimSpace(in.Name)
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		repo, err := s.walletRepo()
		if err != nil {
			return err
		}
		out, err = repo.UpdateBillingGroup(tx, p.TenantID, id, in, s.opts.Now())
		if err != nil {
			return err
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: p.TenantID, ResourceID: out.ID, Action: "llm.billing_group_updated", Revision: out.Revision})
	})
	return out, budgetPublic(err)
}

func (s *Budget) ListWallets(ctx context.Context, p identity.Principal, q d.WalletListQuery) ([]d.UserWallet, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return nil, err
	}
	if q.Limit < 1 || q.Limit > 101 || (q.UserID != "" && !scope.ValidID(q.UserID)) || !validCursorAnchor(q.BeforeTime, q.BeforeID) {
		return nil, budgetPublic(d.ErrInvalid)
	}
	repo, err := s.walletRepo()
	if err != nil {
		return nil, budgetPublic(err)
	}
	items, err := repo.ListWallets(ctx, p.TenantID, q)
	return items, budgetPublic(err)
}

func (s *Budget) ListWalletTransactions(ctx context.Context, p identity.Principal, q d.WalletTransactionListQuery) ([]d.WalletTransaction, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return nil, err
	}
	if q.Limit < 1 || q.Limit > 101 || !scope.ValidID(q.UserID) || !validCursorAnchor(q.BeforeTime, q.BeforeID) {
		return nil, budgetPublic(d.ErrInvalid)
	}
	repo, err := s.walletRepo()
	if err != nil {
		return nil, budgetPublic(err)
	}
	items, err := repo.ListWalletTransactions(ctx, p.TenantID, q)
	return items, budgetPublic(err)
}

func (s *Budget) AdjustWallet(ctx context.Context, p identity.Principal, userID string, in d.WalletAdjustInput) (d.UserWallet, error) {
	var out d.UserWallet
	if !scope.ValidID(userID) || in.DeltaNanoUSD < -d.MaxMicros || in.DeltaNanoUSD > d.MaxMicros || len(in.Note) > 500 {
		return out, budgetPublic(d.ErrInvalid)
	}
	switch in.TxKind {
	case "":
		in.TxKind = "admin_adjust"
	case "recharge":
		if in.DeltaNanoUSD <= 0 {
			return out, budgetPublic(d.ErrInvalid)
		}
	case "admin_adjust":
	default:
		return out, budgetPublic(d.ErrInvalid)
	}
	if in.GroupCode != nil {
		if len(*in.GroupCode) < 1 || len(*in.GroupCode) > 64 || !billingGroupCodeRegex.MatchString(*in.GroupCode) {
			return out, budgetPublic(d.ErrBillingGroupInvalid)
		}
	}
	if in.Status != nil && *in.Status != "active" && *in.Status != "frozen" {
		return out, budgetPublic(d.ErrInvalid)
	}
	if in.ExpectedRevision != nil && (*in.ExpectedRevision < 1 || *in.ExpectedRevision >= d.MaxRevision) {
		return out, budgetPublic(d.ErrInvalid)
	}
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		repo, err := s.walletRepo()
		if err != nil {
			return err
		}
		out, err = repo.AdjustWallet(tx, p.TenantID, userID, in, s.opts.Now())
		if err != nil {
			return err
		}
		return s.opts.OnEvent(tx, d.BudgetEvent{TenantID: p.TenantID, ResourceID: out.UserID, Action: "llm.wallet_adjusted", Revision: out.Revision})
	})
	return out, budgetPublic(err)
}

func (s *Budget) GetCreatorWalletSummary(ctx context.Context, p identity.Principal) (d.CreatorWalletSummary, error) {
	return s.GetCreatorWalletSummaryQuery(ctx, p, 1, 20, "auto")
}

func (s *Budget) GetCreatorWalletSummaryPage(ctx context.Context, p identity.Principal, page, pageSize int) (d.CreatorWalletSummary, error) {
	return s.GetCreatorWalletSummaryQuery(ctx, p, page, pageSize, "auto")
}

func (s *Budget) GetCreatorWalletSummaryQuery(ctx context.Context, p identity.Principal, page, pageSize int, rangeKey string) (d.CreatorWalletSummary, error) {
	var out d.CreatorWalletSummary
	p, err := s.opts.Identity.Authorize(ctx, p, "creator", "creator")
	if err != nil {
		return out, err
	}
	if !scope.ValidID(p.TenantID) || !scope.ValidID(p.UserID) {
		return out, budgetPublic(d.ErrInvalid)
	}
	repo, err := s.walletRepo()
	if err != nil {
		return out, budgetPublic(err)
	}
	out, err = repo.GetCreatorWalletSummaryQuery(ctx, p.TenantID, p.UserID, page, pageSize, rangeKey)
	return out, budgetPublic(err)
}
