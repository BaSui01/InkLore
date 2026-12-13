package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"strings"
	"time"

	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/timeutil"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type BudgetRepository struct{ manager *uow.Manager }

func NewBudgetRepository(m *uow.Manager) *BudgetRepository { return &BudgetRepository{manager: m} }
func (r *BudgetRepository) budgetDB(ctx context.Context, write bool) (*gorm.DB, error) {
	var db *gorm.DB
	var err error
	if write {
		db, err = r.manager.Require(ctx)
	} else {
		db, err = r.manager.DB(ctx)
	}
	if err != nil {
		return nil, err
	}
	return db.Session(&gorm.Session{Logger: logger.Discard}), nil
}

type budgetHead struct {
	ID                         string
	Revision, DailyLimitMicros int64
	USDToCNYRate               float64
	CreatedAt, UpdatedAt       time.Time
}
type budgetDay struct {
	Revision, LimitSnapshotMicros, ReservedMicros, SpentMicros int64
	OverBudget                                                 bool
}

func budgetDate(now time.Time) string { return timeutil.InBeijing(now).Format("2006-01-02") }
func budgetRow(h budgetHead, day budgetDay, date string) d.Budget {
	remaining := h.DailyLimitMicros - day.SpentMicros - day.ReservedMicros
	if remaining < 0 {
		remaining = 0
	}
	return d.Budget{
		ID:               h.ID,
		Revision:         h.Revision,
		CreatedAt:        timeutil.FormatAPI(h.CreatedAt),
		UpdatedAt:        timeutil.FormatAPI(h.UpdatedAt),
		DailyLimitMicros: h.DailyLimitMicros,
		BusinessDate:     date,
		SpentMicros:      day.SpentMicros,
		ReservedMicros:   day.ReservedMicros,
		RemainingMicros:  remaining,
		OverBudget:       day.OverBudget,
		Currency:         "CNY",
		USDToCNYRate:     h.USDToCNYRate,
	}
}
func budgetOne(q *gorm.DB) error {
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return d.ErrConflict
	}
	return nil
}
func budgetLock(db *gorm.DB, tenant string) (budgetHead, error) {
	var h budgetHead
	q := db.Raw("SELECT id,revision,daily_limit_micros,usd_to_cny_rate,created_at,updated_at FROM llm_budgets WHERE tenant_id=? FOR UPDATE", tenant).Scan(&h)
	if q.Error != nil {
		return h, q.Error
	}
	if q.RowsAffected != 1 {
		return h, d.ErrBudgetMissing
	}
	return h, nil
}
func budgetLockDay(db *gorm.DB, tenant, date string, limit int64, create bool) (budgetDay, error) {
	var day budgetDay
	if create {
		if err := db.Exec("INSERT INTO llm_budget_days(tenant_id,business_date,limit_snapshot_micros) VALUES(?,?::date,?) ON CONFLICT(tenant_id,business_date) DO NOTHING", tenant, date, limit).Error; err != nil {
			return day, err
		}
	}
	q := db.Raw("SELECT * FROM llm_budget_days WHERE tenant_id=? AND business_date=?::date FOR UPDATE", tenant, date).Scan(&day)
	if q.Error != nil {
		return day, q.Error
	}
	if q.RowsAffected != 1 {
		return day, errors.New("llm: budget day missing")
	}
	return day, nil
}
func (r *BudgetRepository) Get(ctx context.Context, t string, now time.Time) (d.Budget, error) {
	db, err := r.budgetDB(ctx, false)
	if err != nil {
		return d.Budget{}, err
	}
	var scan struct {
		ID                                                      string
		Revision, DailyLimitMicros, ReservedMicros, SpentMicros int64
		USDToCNYRate                                            float64
		CreatedAt, UpdatedAt                                    time.Time
		OverBudget                                              bool
	}
	q := db.Raw("SELECT b.id,b.revision,b.daily_limit_micros,b.usd_to_cny_rate,b.created_at,b.updated_at,coalesce(d.reserved_micros,0) AS reserved_micros,coalesce(d.spent_micros,0) AS spent_micros,coalesce(d.over_budget,false) AS over_budget FROM llm_budgets b LEFT JOIN llm_budget_days d ON d.tenant_id=b.tenant_id AND d.business_date=?::date WHERE b.tenant_id=?", budgetDate(now), t).Scan(&scan)
	if q.Error != nil {
		return d.Budget{}, q.Error
	}
	if q.RowsAffected != 1 {
		return d.Budget{}, d.ErrBudgetMissing
	}
	h := budgetHead{ID: scan.ID, Revision: scan.Revision, DailyLimitMicros: scan.DailyLimitMicros, USDToCNYRate: scan.USDToCNYRate, CreatedAt: scan.CreatedAt, UpdatedAt: scan.UpdatedAt}
	day := budgetDay{ReservedMicros: scan.ReservedMicros, SpentMicros: scan.SpentMicros, OverBudget: scan.OverBudget}
	return budgetRow(h, day, budgetDate(now)), nil
}
func ensureDefaultBillingGroupIfEmpty(db *gorm.DB, tenant string, now time.Time) (string, bool, error) {
	var totalGroups int64
	if err := db.Raw("SELECT COUNT(*) FROM llm_billing_groups WHERE tenant_id=?", tenant).Scan(&totalGroups).Error; err != nil {
		return "", false, dbError(err)
	}
	if totalGroups > 0 {
		return "", false, nil
	}
	id := uuid.NewString()
	if err := db.Exec(
		"INSERT INTO llm_billing_groups(id,tenant_id,code,name,group_ratio,pre_consume_multiplier,is_default,revision,created_at,updated_at) VALUES(?::uuid,?::uuid,'default','默认分组',1.0,1.0,true,1,?,?) ON CONFLICT (tenant_id, code) DO NOTHING",
		id, tenant, now, now,
	).Error; err != nil {
		return "", false, dbError(err)
	}
	return "default", true, nil
}

func (r *BudgetRepository) Provision(ctx context.Context, t string, now time.Time) error {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return err
	}
	if err := db.Exec("INSERT INTO llm_budgets(tenant_id,daily_limit_micros,created_at,updated_at) VALUES(?,0,?,?) ON CONFLICT(tenant_id) DO NOTHING", t, now, now).Error; err != nil {
		return err
	}
	_, _, err = ensureDefaultBillingGroupIfEmpty(db, t, now)
	return err
}
func (r *BudgetRepository) Configure(ctx context.Context, t string, in d.BudgetUpdate, now time.Time) (d.Budget, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return d.Budget{}, err
	}
	h, err := budgetLock(db, t)
	if err != nil {
		return d.Budget{}, err
	}
	if h.Revision != in.ExpectedRevision || h.Revision >= d.MaxRevision {
		return d.Budget{}, d.ErrConflict
	}
	date := budgetDate(now)
	day, err := budgetLockDay(db, t, date, h.DailyLimitMicros, true)
	if err != nil {
		return d.Budget{}, err
	}
	if in.DailyLimitMicros > 0 && (day.SpentMicros > in.DailyLimitMicros || day.ReservedMicros > in.DailyLimitMicros-day.SpentMicros) {
		return d.Budget{}, d.ErrCommitted
	}
	if day.Revision >= d.MaxRevision {
		return d.Budget{}, d.ErrConflict
	}
	if in.USDToCNYRate != nil {
		err = budgetOne(db.Exec("UPDATE llm_budgets SET daily_limit_micros=?,usd_to_cny_rate=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND revision=?", in.DailyLimitMicros, *in.USDToCNYRate, now, t, h.Revision))
		h.USDToCNYRate = *in.USDToCNYRate
	} else {
		err = budgetOne(db.Exec("UPDATE llm_budgets SET daily_limit_micros=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND revision=?", in.DailyLimitMicros, now, t, h.Revision))
	}
	if err != nil {
		return d.Budget{}, err
	}
	if err = budgetOne(db.Exec("UPDATE llm_budget_days SET limit_snapshot_micros=?,over_budget=false,revision=revision+1,updated_at=? WHERE tenant_id=? AND business_date=?::date AND revision=?", in.DailyLimitMicros, now, t, date, day.Revision)); err != nil {
		return d.Budget{}, err
	}
	h.Revision++
	h.DailyLimitMicros = in.DailyLimitMicros
	h.UpdatedAt = now
	day.OverBudget = false
	return budgetRow(h, day, date), nil
}

type budgetReservation struct {
	AgentRunID, AgentNodeID                                                                       *string
	RunLimitMicros                                                                                int64
	ID, TenantID, InvocationID, PolicyVersionID, ModelID, PricingRevisionID, BusinessDate, Status string
	ChannelID, KeyID, Protocol                                                                    *string
	ActorUserID, BillingGroupCode                                                                 *string
	FrozenExprSource                                                                              string
	FrozenGroupRatio                                                                              float64
	FrozenUSDToCNYRate                                                                            float64
	ReservedNanoUSD                                                                               int64
	SettledNanoUSD                                                                                *int64
	Attempt                                                                                       int
	ReservedMicros, Revision                                                                      int64
	CreatedAt, LeaseUntil                                                                         time.Time
	DispatchedAt                                                                                  *time.Time
}

func (v budgetReservation) public() d.Reservation {
	proto := ""
	if v.Protocol != nil {
		proto = strings.TrimSpace(*v.Protocol)
	}
	return d.Reservation{
		Revision:           v.Revision,
		ID:                 v.ID,
		TenantID:           v.TenantID,
		InvocationID:       v.InvocationID,
		PolicyVersionID:    v.PolicyVersionID,
		ModelID:            v.ModelID,
		PricingRevisionID:  v.PricingRevisionID,
		BusinessDate:       v.BusinessDate,
		Status:             v.Status,
		ChannelID:          v.ChannelID,
		KeyID:              v.KeyID,
		Protocol:           proto,
		ActorUserID:        v.ActorUserID,
		BillingGroupCode:   v.BillingGroupCode,
		FrozenExprSource:   v.FrozenExprSource,
		FrozenGroupRatio:   v.FrozenGroupRatio,
		FrozenUSDToCNYRate: v.FrozenUSDToCNYRate,
		ReservedNanoUSD:    v.ReservedNanoUSD,
		SettledNanoUSD:     v.SettledNanoUSD,
		Attempt:            v.Attempt,
		ReservedMicros:     v.ReservedMicros,
		LeaseUntil:         v.LeaseUntil.UTC(),
	}
}

const budgetReservationSelect = "SELECT id,tenant_id,invocation_id,COALESCE(policy_version_id::text,'') AS policy_version_id,model_id,pricing_revision_id,business_date::text AS business_date,status,channel_id,key_id,protocol,actor_user_id,billing_group_code,COALESCE(frozen_expr_source,'') AS frozen_expr_source,COALESCE(frozen_group_ratio,1.0) AS frozen_group_ratio,COALESCE(frozen_usd_to_cny_rate,0) AS frozen_usd_to_cny_rate,reserved_nano_usd,settled_nano_usd,attempt,reserved_micros,revision,created_at,lease_until,dispatched_at,agent_run_id,agent_node_id,run_limit_micros FROM llm_reservations"

// Called only under budgetLock, which serializes reserve, dispatch, release
// and settlement for this tenant. Read actual receipts for completed attempts
// and count outstanding holds across nodes and business dates.
func checkRunHold(db *gorm.DB, tenant, runID string, limit, extra int64) error {
	var state struct {
		Consistent bool
		OverLimit  bool
	}
	err := db.Raw(`SELECT COALESCE(bool_and(r.run_limit_micros = ?), true) AS consistent,
		COALESCE(sum(CASE r.status
			WHEN 'settled' THEN u.cost_micros::numeric + COALESCE((
				SELECT sum(a.delta_micros::numeric) FROM llm_usage_adjustments a
				WHERE a.tenant_id=u.tenant_id AND a.usage_id=u.id), 0)
			WHEN 'released' THEN 0
			ELSE r.reserved_micros END), 0) + ? > ? AS over_limit
		FROM llm_reservations r
		LEFT JOIN llm_usage_records u ON u.tenant_id=r.tenant_id AND u.reservation_id=r.id
		WHERE r.tenant_id=? AND r.agent_run_id=?`, limit, extra, limit, tenant, runID).Scan(&state).Error
	if err != nil {
		return err
	}
	if !state.Consistent {
		return d.ErrConflict
	}
	if limit > 0 && state.OverLimit {
		return d.ErrBudget
	}
	return nil
}

type pricingRevisionRow struct {
	ID                     string
	ExprSource             string
	CompiledASTHash        string
	InputMicrosPerMillion  int64
	OutputMicrosPerMillion int64
	CacheMicrosPerMillion  int64
}

func resolveEffectivePricing(db *gorm.DB, tenantID, modelID, channelID, protocol string, now time.Time) (pricingRevisionRow, error) {
	var price pricingRevisionRow
	proto := strings.ToLower(strings.TrimSpace(protocol))
	chID := strings.TrimSpace(channelID)

	if chID != "" {
		q := db.Raw(`SELECT id,expr_source,compiled_ast_hash,input_micros_per_million,output_micros_per_million,cache_micros_per_million
			FROM llm_pricing_revisions
			WHERE tenant_id=? AND model_id=? AND effective_at<=?
			  AND (
				(channel_id=?::uuid AND protocol=?)
				OR (channel_id=?::uuid AND protocol IS NULL)
				OR (channel_id IS NULL AND protocol=?)
				OR (channel_id IS NULL AND protocol IS NULL)
			  )
			ORDER BY CASE
				WHEN channel_id=?::uuid AND protocol=? THEN 0
				WHEN channel_id=?::uuid AND protocol IS NULL THEN 1
				WHEN channel_id IS NULL AND protocol=? THEN 2
				ELSE 3
			END ASC, version DESC
			LIMIT 1`,
			tenantID, modelID, now,
			chID, proto,
			chID,
			proto,
			chID, proto,
			chID,
			proto,
		).Scan(&price)
		if q.Error != nil {
			return price, q.Error
		}
		if q.RowsAffected != 1 {
			return price, d.ErrPricing
		}
		return price, nil
	}

	q := db.Raw(`SELECT id,expr_source,compiled_ast_hash,input_micros_per_million,output_micros_per_million,cache_micros_per_million
		FROM llm_pricing_revisions
		WHERE tenant_id=? AND model_id=? AND effective_at<=?
		  AND channel_id IS NULL AND (protocol=? OR protocol IS NULL)
		ORDER BY (protocol=?) DESC, version DESC
		LIMIT 1`,
		tenantID, modelID, now, proto, proto).Scan(&price)
	if q.Error != nil {
		return price, q.Error
	}
	if q.RowsAffected == 1 {
		return price, nil
	}

	// Fallback when a model only has channel-specific overrides and no global model default.
	q = db.Raw(`SELECT r.id,r.expr_source,r.compiled_ast_hash,r.input_micros_per_million,r.output_micros_per_million,r.cache_micros_per_million
		FROM llm_pricing_revisions r
		JOIN llm_channel_models cm ON cm.tenant_id=r.tenant_id AND cm.channel_id=r.channel_id AND cm.model_id=r.model_id
		JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
		WHERE r.tenant_id=? AND r.model_id=? AND r.effective_at<=?
		  AND cm.enabled AND cm.deleted_at IS NULL AND c.enabled AND c.deleted_at IS NULL
		  AND (r.protocol IS NULL OR r.protocol=COALESCE(NULLIF(cm.protocol,''), c.protocol))
		ORDER BY cm.priority ASC, cm.weight DESC, (r.protocol IS NOT NULL) DESC, r.version DESC
		LIMIT 1`,
		tenantID, modelID, now).Scan(&price)
	if q.Error != nil {
		return price, q.Error
	}
	if q.RowsAffected != 1 {
		return price, d.ErrPricing
	}
	return price, nil
}

func insertWalletTx(db *gorm.DB, tenantID, userID, txKind string, amountNanoUSD, balanceAfterNanoUSD int64, refID *string, note string, now time.Time) error {
	return db.Exec(
		"INSERT INTO llm_wallet_transactions(tenant_id,user_id,tx_kind,amount_nano_usd,balance_after_nano_usd,reference_id,note,created_at) VALUES(?,?,?,?,?,?,?,?)",
		tenantID, userID, txKind, amountNanoUSD, balanceAfterNanoUSD, refID, note, now,
	).Error
}

func sameOptString(a, b *string) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func budgetLockedReservation(db *gorm.DB, t, id string) (budgetDay, budgetReservation, error) {
	var v budgetReservation
	h, err := budgetLock(db, t)
	if err != nil {
		return budgetDay{}, v, err
	}
	q := db.Raw(budgetReservationSelect+" WHERE tenant_id=? AND id=?", t, id).Scan(&v)
	if q.Error != nil {
		return budgetDay{}, v, q.Error
	}
	if q.RowsAffected != 1 {
		return budgetDay{}, v, d.ErrNotFound
	}
	day, err := budgetLockDay(db, t, v.BusinessDate, h.DailyLimitMicros, false)
	if err != nil {
		return day, v, err
	}
	q = db.Raw(budgetReservationSelect+" WHERE tenant_id=? AND id=? FOR UPDATE", t, id).Scan(&v)
	return day, v, q.Error
}

type reserveModelSpec struct {
	MaxOutputTokens  int64
	ContextWindow    int64
	ModelMax         int64
	MaxInputTokens   int64
	MaxRetries       int
	ModelType        string
	ProviderProtocol string
}

func loadReserveModelSpec(db *gorm.DB, in d.ReserveInput) (reserveModelSpec, error) {
	var spec reserveModelSpec
	if in.PolicyVersionID != "" {
		q := db.Raw(`SELECT v.max_output_tokens,v.max_retries,m.context_window,m.max_output_tokens AS model_max,m.max_input_tokens,m.model_type,pr.protocol AS provider_protocol
			FROM llm_task_policy_versions v
			JOIN llm_task_policies p ON p.tenant_id=v.tenant_id AND p.id=v.policy_id
			JOIN llm_models m ON m.tenant_id=v.tenant_id
			JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
			WHERE v.tenant_id=? AND v.id=? AND m.id=?
			AND p.enabled AND p.deleted_at IS NULL AND m.enabled AND m.deleted_at IS NULL AND pr.enabled AND pr.deleted_at IS NULL
			AND v.required_capabilities <@ m.capabilities`,
			in.TenantID, in.PolicyVersionID, in.ModelID).Scan(&spec)
		if q.Error != nil {
			return spec, q.Error
		}
		if q.RowsAffected != 1 {
			return spec, d.ErrPolicy
		}
		if in.Attempt > spec.MaxRetries+1 {
			return spec, d.ErrCapability
		}
		if in.MaxOutputTokens > spec.MaxOutputTokens || in.MaxOutputTokens > spec.ModelMax {
			return spec, d.ErrOutputTokensExceeded
		}
	} else {
		q := db.Raw(`SELECT m.context_window,m.max_output_tokens AS model_max,m.max_input_tokens,m.model_type,pr.protocol AS provider_protocol
			FROM llm_models m
			JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id
			WHERE m.tenant_id=? AND m.id=? AND m.enabled AND m.deleted_at IS NULL AND pr.enabled AND pr.deleted_at IS NULL`,
			in.TenantID, in.ModelID).Scan(&spec)
		if q.Error != nil {
			return spec, q.Error
		}
		if q.RowsAffected != 1 {
			return spec, d.ErrPolicy
		}
		if in.MaxOutputTokens > spec.ModelMax {
			return spec, d.ErrOutputTokensExceeded
		}
	}
	if spec.MaxInputTokens > 0 && in.InputTokens > spec.MaxInputTokens {
		return spec, d.ErrInputTokensExceeded
	}
	if in.InputTokens+in.MaxOutputTokens > spec.ContextWindow {
		return spec, d.ErrInputTokensExceeded
	}
	return spec, nil
}

func (r *BudgetRepository) Reserve(ctx context.Context, in d.ReserveInput, now time.Time) (d.Reservation, bool, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return d.Reservation{}, false, err
	}
	h, err := budgetLock(db, in.TenantID)
	if err != nil {
		return d.Reservation{}, false, err
	}
	if h.USDToCNYRate <= 0 {
		return d.Reservation{}, false, d.ErrBudgetState
	}
	var runID, nodeID *string
	var runLimit *int64
	if b := in.RunBilling; b != nil {
		runID, nodeID, runLimit = &b.RunID, &b.NodeID, &b.LimitMicros
	}
	var existing budgetReservation
	q := db.Raw(budgetReservationSelect+" WHERE tenant_id=? AND invocation_id=? AND attempt=?", in.TenantID, in.InvocationID, in.Attempt).Scan(&existing)
	if q.Error != nil {
		return d.Reservation{}, false, q.Error
	}
	if q.RowsAffected == 1 {
		_, v, err := budgetLockedReservation(db, in.TenantID, existing.ID)
		if err != nil {
			return d.Reservation{}, false, err
		}
		if v.ModelID != in.ModelID || v.PolicyVersionID != in.PolicyVersionID || !sameOptString(in.ActorUserID, v.ActorUserID) ||
			!sameOptString(runID, v.AgentRunID) || !sameOptString(nodeID, v.AgentNodeID) || (runLimit != nil && v.RunLimitMicros != *runLimit) {
			return d.Reservation{}, false, d.ErrConflict
		}
		if in.MaxCostMicros != nil && v.ReservedMicros > *in.MaxCostMicros {
			return d.Reservation{}, false, d.ErrConflict
		}
		if v.Status != "released" {
			return v.public(), false, nil
		}
	}
	spec, err := loadReserveModelSpec(db, in)
	if err != nil {
		return d.Reservation{}, false, err
	}
	protocol := strings.ToLower(strings.TrimSpace(in.Protocol))
	if protocol == "" {
		protocol = strings.ToLower(strings.TrimSpace(spec.ProviderProtocol))
	}
	price, err := resolveEffectivePricing(db, in.TenantID, in.ModelID, in.ChannelID, protocol, now)
	if err != nil {
		return d.Reservation{}, false, err
	}
	compiled, err := billingexpr.Compile(price.ExprSource)
	if err != nil {
		return d.Reservation{}, false, d.ErrPricing
	}
	mode, err := billingexpr.ProtocolModeForProtocol(protocol)
	if err != nil {
		return d.Reservation{}, false, d.ErrInvalid
	}

	groupRatio := 1.0
	preConsumeMultiplier := 1.0
	var groupCode *string
	var wallet struct {
		GroupCode            string
		BalanceNanoUSD       int64
		Status               string
		Revision             int64
		GroupRatio           float64
		PreConsumeMultiplier float64
	}
	if in.ActorUserID != nil {
		if err = ensureCreatorWalletRow(db, in.TenantID, *in.ActorUserID, now); err != nil {
			return d.Reservation{}, false, err
		}
		q = db.Raw(`SELECT w.group_code,w.balance_nano_usd,w.status,w.revision,g.group_ratio,g.pre_consume_multiplier
			FROM llm_user_wallets w
			JOIN llm_billing_groups g ON g.tenant_id=w.tenant_id AND g.code=w.group_code
			WHERE w.tenant_id=? AND w.user_id=? FOR UPDATE OF w`, in.TenantID, *in.ActorUserID).Scan(&wallet)
		if q.Error != nil {
			return d.Reservation{}, false, q.Error
		}
		if q.RowsAffected != 1 {
			return d.Reservation{}, false, d.ErrWalletInsufficient
		}
		groupRatio = wallet.GroupRatio
		preConsumeMultiplier = wallet.PreConsumeMultiplier
		groupCode = &wallet.GroupCode
	}

	estimatedRaw := billingexpr.RawUsage{
		InputTokens:  in.InputTokens,
		OutputTokens: in.MaxOutputTokens,
		ImageCount:   in.EstimatedImageCount,
	}
	evalCtx := billingexpr.EvalContext{
		RequestParams: in.RequestParams,
		Headers:       in.RequestHeaders,
		Now:           now,
	}
	hold, err := billingexpr.PreConsumeHold(compiled, estimatedRaw, mode, evalCtx, groupRatio, preConsumeMultiplier, h.USDToCNYRate)
	if err != nil {
		return d.Reservation{}, false, d.ErrPricing
	}
	if in.MaxCostMicros != nil && hold.HoldMicros > *in.MaxCostMicros {
		return d.Reservation{}, false, d.ErrBudget
	}
	if runID != nil {
		if err := checkRunHold(db, in.TenantID, *runID, *runLimit, hold.HoldMicros); err != nil {
			return d.Reservation{}, false, err
		}
	}
	if in.ActorUserID != nil && (wallet.Status != "active" || wallet.BalanceNanoUSD < hold.HoldNanoUSD) {
		return d.Reservation{}, false, d.ErrWalletInsufficient
	}

	date := budgetDate(now)
	day, err := budgetLockDay(db, in.TenantID, date, h.DailyLimitMicros, true)
	if err != nil {
		return d.Reservation{}, false, err
	}
	if hold.HoldMicros > math.MaxInt64-day.ReservedMicros {
		return d.Reservation{}, false, d.ErrBudgetState
	}
	enforceTenantDailyCap := day.LimitSnapshotMicros > 0 || in.ActorUserID == nil
	if enforceTenantDailyCap && (day.OverBudget || day.SpentMicros > day.LimitSnapshotMicros || day.ReservedMicros > day.LimitSnapshotMicros-day.SpentMicros || hold.HoldMicros > day.LimitSnapshotMicros-day.SpentMicros-day.ReservedMicros) {
		return d.Reservation{}, false, d.ErrBudget
	}
	if day.Revision >= d.MaxRevision {
		return d.Reservation{}, false, d.ErrConflict
	}
	if err = budgetOne(db.Exec("UPDATE llm_budget_days SET reserved_micros=reserved_micros+?,revision=revision+1,updated_at=? WHERE tenant_id=? AND business_date=?::date AND revision=?", hold.HoldMicros, now, in.TenantID, date, day.Revision)); err != nil {
		return d.Reservation{}, false, err
	}
	var policyVersionPtr *string
	if in.PolicyVersionID != "" {
		policyVersionPtr = &in.PolicyVersionID
	}
	var protocolPtr *string
	if protocol != "" {
		protocolPtr = &protocol
	}
	var id string
	if existing.ID != "" {
		// Only an undispatched, released attempt can be reserved again. Its
		// caller identity/request hash is unchanged; no usage was ever charged.
		q = db.Raw(`UPDATE llm_reservations
			SET business_date=?::date,pricing_revision_id=?,protocol=?,reserved_micros=?,
				actor_user_id=?,billing_group_code=?,frozen_expr_source=?,frozen_group_ratio=?,
				frozen_usd_to_cny_rate=?,reserved_nano_usd=?,settled_nano_usd=NULL,
				status='reserved',lease_until=?,finished_at=NULL,revision=revision+1,updated_at=?
			WHERE tenant_id=? AND id=? AND status='released' RETURNING id`,
			date, price.ID, protocolPtr, hold.HoldMicros,
			in.ActorUserID, groupCode, price.ExprSource, groupRatio,
			h.USDToCNYRate, hold.HoldNanoUSD,
			now.Add(30*time.Second), now, in.TenantID, existing.ID).Scan(&id)
	} else {
		q = db.Raw(`INSERT INTO llm_reservations(
				tenant_id,invocation_id,attempt,business_date,policy_version_id,model_id,
				pricing_revision_id,protocol,reserved_micros,actor_user_id,billing_group_code,
				frozen_expr_source,frozen_group_ratio,frozen_usd_to_cny_rate,reserved_nano_usd,
				status,lease_until,created_at,updated_at,agent_run_id,agent_node_id,run_limit_micros
			) VALUES(?,?,?,?::date,?,?,?,?,?,?,?,?,?,?,?,'reserved',?,?,?,?,?,?) RETURNING id`,
			in.TenantID, in.InvocationID, in.Attempt, date, policyVersionPtr, in.ModelID,
			price.ID, protocolPtr, hold.HoldMicros, in.ActorUserID, groupCode,
			price.ExprSource, groupRatio, h.USDToCNYRate, hold.HoldNanoUSD,
			now.Add(30*time.Second), now, now, runID, nodeID, runLimit).Scan(&id)
	}
	if q.Error != nil {
		return d.Reservation{}, false, q.Error
	}
	if in.ActorUserID != nil {
		newBalance := wallet.BalanceNanoUSD - hold.HoldNanoUSD
		if err = budgetOne(db.Exec(`UPDATE llm_user_wallets
			SET balance_nano_usd=?,revision=revision+1,updated_at=?
			WHERE tenant_id=? AND user_id=? AND revision=? AND status='active' AND balance_nano_usd>=?`,
			newBalance, now, in.TenantID, *in.ActorUserID, wallet.Revision, hold.HoldNanoUSD)); err != nil {
			return d.Reservation{}, false, err
		}
		if err = insertWalletTx(db, in.TenantID, *in.ActorUserID, "pre_consume_hold", -hold.HoldNanoUSD, newBalance, &id, "pre_consume_hold", now); err != nil {
			return d.Reservation{}, false, err
		}
	}
	var v budgetReservation
	err = db.Raw(budgetReservationSelect+" WHERE tenant_id=? AND id=?", in.TenantID, id).Scan(&v).Error
	return v.public(), true, err
}
func (r *BudgetRepository) MarkDispatch(ctx context.Context, in d.DispatchInput, now time.Time) (d.Reservation, bool, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return d.Reservation{}, false, err
	}
	day, v, err := budgetLockedReservation(db, in.TenantID, in.ReservationID)
	if err != nil {
		return d.Reservation{}, false, err
	}
	if v.Status == "dispatched" {
		if v.ChannelID == nil || v.KeyID == nil || *v.ChannelID != in.ChannelID || *v.KeyID != in.KeyID {
			return v.public(), false, d.ErrConflict
		}
		return v.public(), false, nil
	}
	if v.Status != "reserved" || !v.LeaseUntil.After(now) || v.Revision >= d.MaxRevision {
		return v.public(), false, d.ErrBudgetState
	}
	var dispatchInfo struct {
		TimeoutSeconds int
		Protocol       string
	}
	if v.PolicyVersionID != "" {
		q := db.Raw(`SELECT pv.timeout_seconds,
			COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol) AS protocol
		FROM llm_channel_models cm
        JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
        JOIN llm_keys k ON k.tenant_id=c.tenant_id AND k.channel_id=c.id
        JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
        JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
        JOIN llm_task_policy_versions pv ON pv.tenant_id=cm.tenant_id AND pv.id=?
        JOIN llm_task_policies p ON p.tenant_id=pv.tenant_id AND p.id=pv.policy_id
        WHERE cm.tenant_id=? AND cm.channel_id=? AND k.id=? AND cm.model_id=?
        AND (m.provider_id=c.provider_id OR btrim(cm.upstream_model)<>'' OR btrim(m.upstream_name)<>'')
        AND pv.required_capabilities <@ m.capabilities
        AND (? = '' OR COALESCE(NULLIF(cm.protocol, ''), c.protocol) = ?)
        AND EXISTS (
            SELECT 1 FROM llm_key_protocols kp
            WHERE kp.tenant_id=k.tenant_id AND kp.key_id=k.id AND kp.protocol = COALESCE(NULLIF(cm.protocol, ''), c.protocol)
        )
        AND (
            NOT EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id)
            OR EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id)
        )
        AND cm.enabled AND cm.deleted_at IS NULL AND c.enabled AND k.enabled AND m.enabled AND pr.enabled AND p.enabled
        AND c.deleted_at IS NULL AND k.deleted_at IS NULL AND m.deleted_at IS NULL AND pr.deleted_at IS NULL AND p.deleted_at IS NULL
        AND k.health<>'invalid' AND k.fingerprint IS NOT NULL AND (?='' OR k.secret_version=?)
        ORDER BY EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id) DESC, cm.priority ASC, COALESCE(NULLIF(cm.protocol, ''), c.protocol) ASC
        LIMIT 1
        FOR SHARE OF cm,c,k,m,pr,p`, v.PolicyVersionID, in.TenantID, in.ChannelID, in.KeyID, v.ModelID, in.Protocol, in.Protocol, in.SecretVersion, in.SecretVersion).Scan(&dispatchInfo)
		if q.Error != nil {
			return v.public(), false, q.Error
		}
		if q.RowsAffected != 1 {
			return v.public(), false, d.ErrPolicy
		}
	} else {
		q := db.Raw(`SELECT 180 AS timeout_seconds,
			COALESCE(NULLIF(cm.protocol, ''), NULLIF(c.protocol, ''), pr.protocol) AS protocol
		FROM llm_channel_models cm
        JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id
        JOIN llm_keys k ON k.tenant_id=c.tenant_id AND k.channel_id=c.id
        JOIN llm_models m ON m.tenant_id=cm.tenant_id AND m.id=cm.model_id
        JOIN llm_providers pr ON pr.tenant_id=c.tenant_id AND pr.id=c.provider_id
        WHERE cm.tenant_id=? AND cm.channel_id=? AND k.id=? AND cm.model_id=?
        AND (m.provider_id=c.provider_id OR btrim(cm.upstream_model)<>'' OR btrim(m.upstream_name)<>'')
        AND (? = '' OR COALESCE(NULLIF(cm.protocol, ''), c.protocol) = ?)
        AND EXISTS (
            SELECT 1 FROM llm_key_protocols kp
            WHERE kp.tenant_id=k.tenant_id AND kp.key_id=k.id AND kp.protocol = COALESCE(NULLIF(cm.protocol, ''), c.protocol)
        )
        AND (
            NOT EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id)
            OR EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id)
        )
        AND cm.enabled AND cm.deleted_at IS NULL AND c.enabled AND k.enabled AND m.enabled AND pr.enabled
        AND c.deleted_at IS NULL AND k.deleted_at IS NULL AND m.deleted_at IS NULL AND pr.deleted_at IS NULL
        AND k.health<>'invalid' AND k.fingerprint IS NOT NULL AND (?='' OR k.secret_version=?)
        ORDER BY EXISTS (SELECT 1 FROM llm_key_models km WHERE km.tenant_id=k.tenant_id AND km.key_id=k.id AND km.model_id=cm.model_id) DESC, cm.priority ASC, COALESCE(NULLIF(cm.protocol, ''), c.protocol) ASC
        LIMIT 1
        FOR SHARE OF cm,c,k,m,pr`, in.TenantID, in.ChannelID, in.KeyID, v.ModelID, in.Protocol, in.Protocol, in.SecretVersion, in.SecretVersion).Scan(&dispatchInfo)
		if q.Error != nil {
			return v.public(), false, q.Error
		}
		if q.RowsAffected != 1 {
			return v.public(), false, d.ErrPolicy
		}
	}
	timeout := dispatchInfo.TimeoutSeconds
	if !in.Deadline.After(now) || in.Deadline.After(now.Add(time.Duration(timeout)*time.Second)) {
		return v.public(), false, d.ErrInvalid
	}
	routeProtocol := strings.ToLower(strings.TrimSpace(dispatchInfo.Protocol))
	routePrice, err := resolveEffectivePricing(db, in.TenantID, v.ModelID, in.ChannelID, routeProtocol, now)
	if err != nil {
		return v.public(), false, err
	}

	lease := in.Deadline.Add(30 * time.Second)
	var protoPtr *string
	if routeProtocol != "" {
		protoPtr = &routeProtocol
	}

	if routePrice.ID != v.PricingRevisionID {
		compiled, err := billingexpr.Compile(routePrice.ExprSource)
		if err != nil {
			return v.public(), false, d.ErrPricing
		}
		mode, err := billingexpr.ProtocolModeForProtocol(routeProtocol)
		if err != nil {
			return v.public(), false, d.ErrInvalid
		}
		groupRatio := v.FrozenGroupRatio
		if v.FrozenExprSource == "" && groupRatio == 0 {
			groupRatio = 1.0
		}
		preConsumeMultiplier := 1.0
		if v.BillingGroupCode != nil && strings.TrimSpace(*v.BillingGroupCode) != "" {
			var mult float64
			mq := db.Raw("SELECT pre_consume_multiplier FROM llm_billing_groups WHERE tenant_id=? AND code=?", in.TenantID, *v.BillingGroupCode).Scan(&mult)
			if mq.Error != nil {
				return v.public(), false, mq.Error
			}
			if mq.RowsAffected == 1 && mult >= 1.0 {
				preConsumeMultiplier = mult
			}
		}
		usdToCNYRate := v.FrozenUSDToCNYRate
		if usdToCNYRate <= 0 {
			if err = db.Raw("SELECT usd_to_cny_rate FROM llm_budgets WHERE tenant_id=?", in.TenantID).Scan(&usdToCNYRate).Error; err != nil {
				return v.public(), false, err
			}
			if usdToCNYRate <= 0 {
				return v.public(), false, d.ErrBudgetState
			}
		}
		estimatedRaw := billingexpr.RawUsage{
			InputTokens:  in.InputTokens,
			OutputTokens: in.MaxOutputTokens,
			ImageCount:   in.EstimatedImageCount,
		}
		evalCtx := billingexpr.EvalContext{
			RequestParams: in.RequestParams,
			Headers:       in.RequestHeaders,
			Now:           now,
		}
		newHold, err := billingexpr.PreConsumeHold(compiled, estimatedRaw, mode, evalCtx, groupRatio, preConsumeMultiplier, usdToCNYRate)
		if err != nil {
			return v.public(), false, d.ErrPricing
		}
		deltaMicros := newHold.HoldMicros - v.ReservedMicros
		deltaNanoUSD := newHold.HoldNanoUSD - v.ReservedNanoUSD
		if v.AgentRunID != nil && deltaMicros > 0 {
			if err := checkRunHold(db, in.TenantID, *v.AgentRunID, v.RunLimitMicros, deltaMicros); err != nil {
				return v.public(), false, err
			}
		}

		if deltaMicros != 0 {
			if day.Revision >= d.MaxRevision || day.ReservedMicros+deltaMicros < 0 || (deltaMicros > 0 && deltaMicros > math.MaxInt64-day.ReservedMicros) {
				return v.public(), false, d.ErrBudgetState
			}
			enforceTenantDailyCap := day.LimitSnapshotMicros > 0 || v.ActorUserID == nil
			if deltaMicros > 0 && enforceTenantDailyCap {
				if day.OverBudget || day.SpentMicros > day.LimitSnapshotMicros || day.ReservedMicros > day.LimitSnapshotMicros-day.SpentMicros || deltaMicros > day.LimitSnapshotMicros-day.SpentMicros-day.ReservedMicros {
					return v.public(), false, d.ErrBudget
				}
			}
			if err = budgetOne(db.Exec("UPDATE llm_budget_days SET reserved_micros=reserved_micros+?,revision=revision+1,updated_at=? WHERE tenant_id=? AND business_date=?::date AND revision=?", deltaMicros, now, in.TenantID, v.BusinessDate, day.Revision)); err != nil {
				return v.public(), false, err
			}
		}
		if v.ActorUserID != nil && deltaNanoUSD != 0 {
			var wallet struct {
				BalanceNanoUSD int64
				Status         string
				Revision       int64
			}
			wq := db.Raw("SELECT balance_nano_usd,status,revision FROM llm_user_wallets WHERE tenant_id=? AND user_id=? FOR UPDATE", in.TenantID, *v.ActorUserID).Scan(&wallet)
			if wq.Error != nil {
				return v.public(), false, wq.Error
			}
			if wq.RowsAffected != 1 {
				return v.public(), false, d.ErrWalletInsufficient
			}
			if deltaNanoUSD > 0 && (wallet.Status != "active" || wallet.BalanceNanoUSD < deltaNanoUSD) {
				return v.public(), false, d.ErrWalletInsufficient
			}
			newBalance := wallet.BalanceNanoUSD - deltaNanoUSD
			if newBalance < 0 {
				return v.public(), false, d.ErrBudgetState
			}
			if err = budgetOne(db.Exec("UPDATE llm_user_wallets SET balance_nano_usd=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND user_id=? AND revision=?", newBalance, now, in.TenantID, *v.ActorUserID, wallet.Revision)); err != nil {
				return v.public(), false, err
			}
			txKind := "pre_consume_hold"
			if deltaNanoUSD < 0 {
				txKind = "release_hold"
			}
			if err = insertWalletTx(db, in.TenantID, *v.ActorUserID, txKind, -deltaNanoUSD, newBalance, &v.ID, "route_pricing_adjust", now); err != nil {
				return v.public(), false, err
			}
		}

		err = budgetOne(db.Exec(`UPDATE llm_reservations
			SET status='dispatched',channel_id=?,key_id=?,protocol=?,pricing_revision_id=?,
				frozen_expr_source=?,reserved_micros=?,reserved_nano_usd=?,
				dispatched_at=?,lease_until=?,revision=revision+1,updated_at=?
			WHERE tenant_id=? AND id=? AND revision=?`,
			in.ChannelID, in.KeyID, protoPtr, routePrice.ID,
			routePrice.ExprSource, newHold.HoldMicros, newHold.HoldNanoUSD,
			now, lease, now, in.TenantID, v.ID, v.Revision))
		v.PricingRevisionID = routePrice.ID
		v.FrozenExprSource = routePrice.ExprSource
		v.ReservedMicros = newHold.HoldMicros
		v.ReservedNanoUSD = newHold.HoldNanoUSD
	} else {
		err = budgetOne(db.Exec("UPDATE llm_reservations SET status='dispatched',channel_id=?,key_id=?,protocol=?,dispatched_at=?,lease_until=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND id=? AND revision=?", in.ChannelID, in.KeyID, protoPtr, now, lease, now, in.TenantID, v.ID, v.Revision))
	}
	v.Revision++
	v.Status = "dispatched"
	v.ChannelID = &in.ChannelID
	v.KeyID = &in.KeyID
	v.Protocol = protoPtr
	v.LeaseUntil = lease
	return v.public(), true, err
}
func (r *BudgetRepository) Renew(ctx context.Context, t, id string, deadline, now time.Time) error {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return err
	}
	_, v, err := budgetLockedReservation(db, t, id)
	if err != nil {
		return err
	}
	if v.Status != "dispatched" || v.DispatchedAt == nil || !v.LeaseUntil.After(now) {
		return d.ErrBudgetState
	}
	timeout := 180
	if v.PolicyVersionID != "" {
		if err = db.Raw("SELECT timeout_seconds FROM llm_task_policy_versions WHERE tenant_id=? AND id=?", t, v.PolicyVersionID).Scan(&timeout).Error; err != nil {
			return err
		}
	}
	if !deadline.After(now) || deadline.After(v.DispatchedAt.Add(time.Duration(timeout)*time.Second)) {
		return d.ErrInvalid
	}
	return budgetOne(db.Exec("UPDATE llm_reservations SET lease_until=GREATEST(lease_until,?),updated_at=? WHERE tenant_id=? AND id=? AND status='dispatched'", deadline.Add(30*time.Second), now, t, id))
}
func (r *BudgetRepository) Release(ctx context.Context, t, id string, now time.Time, onlyExpired bool) (int64, error) {
	return r.release(ctx, t, id, now, onlyExpired, nil)
}

func (r *BudgetRepository) ReleasePrepared(ctx context.Context, expected d.Reservation, now time.Time) (int64, error) {
	return r.release(ctx, expected.TenantID, expected.ID, now, false, &expected)
}

func (r *BudgetRepository) release(ctx context.Context, t, id string, now time.Time, onlyExpired bool, expected *d.Reservation) (int64, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return 0, err
	}
	day, v, err := budgetLockedReservation(db, t, id)
	if err != nil {
		return 0, err
	}
	if expected != nil {
		if v.InvocationID != expected.InvocationID || v.PolicyVersionID != expected.PolicyVersionID || v.ModelID != expected.ModelID || v.Attempt != expected.Attempt || v.PricingRevisionID != expected.PricingRevisionID || v.ReservedMicros != expected.ReservedMicros || v.ReservedNanoUSD != expected.ReservedNanoUSD || v.DispatchedAt != nil || v.ChannelID != nil || v.KeyID != nil {
			return 0, d.ErrBudgetState
		}
		// Repeating the same completed abort is harmless, but a re-reserved row
		// has a newer revision and belongs to another admission owner.
		if v.Status == "released" && v.Revision == expected.Revision+1 {
			return 0, nil
		}
		if v.Status != "reserved" || v.Revision != expected.Revision {
			return 0, d.ErrBudgetState
		}
	}
	if v.Status == "released" || v.Status == "settled" {
		return 0, nil
	}
	if onlyExpired && v.LeaseUntil.After(now) {
		return 0, nil
	}
	if v.Status != "reserved" {
		return 0, d.ErrBudgetState
	}
	if day.ReservedMicros < v.ReservedMicros || day.Revision >= d.MaxRevision || v.Revision >= d.MaxRevision {
		return 0, d.ErrBudgetState
	}
	if err = budgetOne(db.Exec("UPDATE llm_budget_days SET reserved_micros=reserved_micros-?,revision=revision+1,updated_at=? WHERE tenant_id=? AND business_date=?::date AND revision=?", v.ReservedMicros, now, t, v.BusinessDate, day.Revision)); err != nil {
		return 0, err
	}
	if v.ReservedNanoUSD > 0 && v.ActorUserID != nil {
		var wallet struct {
			BalanceNanoUSD int64
			Revision       int64
		}
		q := db.Raw("SELECT balance_nano_usd,revision FROM llm_user_wallets WHERE tenant_id=? AND user_id=? FOR UPDATE", t, *v.ActorUserID).Scan(&wallet)
		if q.Error != nil {
			return 0, q.Error
		}
		if q.RowsAffected == 1 {
			newBalance := wallet.BalanceNanoUSD + v.ReservedNanoUSD
			if err = budgetOne(db.Exec("UPDATE llm_user_wallets SET balance_nano_usd=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND user_id=? AND revision=?", newBalance, now, t, *v.ActorUserID, wallet.Revision)); err != nil {
				return 0, err
			}
			if err = insertWalletTx(db, t, *v.ActorUserID, "release_hold", v.ReservedNanoUSD, newBalance, &v.ID, "release_hold", now); err != nil {
				return 0, err
			}
		}
	}
	return v.Revision + 1, budgetOne(db.Exec("UPDATE llm_reservations SET status='released',finished_at=?,updated_at=?,revision=revision+1 WHERE tenant_id=? AND id=? AND revision=?", now, now, t, id, v.Revision))
}
func (r *BudgetRepository) Expired(ctx context.Context, now time.Time, limit int) ([]d.Reservation, error) {
	if limit < 1 || limit > 100 {
		return nil, d.ErrInvalid
	}
	db, err := r.budgetDB(ctx, false)
	if err != nil {
		return nil, err
	}
	var rows []budgetReservation
	err = db.Raw(budgetReservationSelect+" WHERE status IN ('reserved','dispatched') AND lease_until<=? ORDER BY lease_until,id LIMIT ?", now, limit).Scan(&rows).Error
	out := []d.Reservation{}
	for _, v := range rows {
		out = append(out, v.public())
	}
	return out, err
}

var budgetTrace = regexp.MustCompile("^[0-9a-f]{32}$")
var budgetErrorCode = regexp.MustCompile("^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]{0,100}$")

func budgetUsage(db *gorm.DB, t, reservation string) (*d.Usage, error) {
	var raw string
	q := db.Raw("SELECT row_to_json(u)::text FROM llm_usage_records u WHERE tenant_id=? AND reservation_id=?", t, reservation).Scan(&raw)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, nil
	}
	var out d.Usage
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, err
	}
	for _, field := range []*string{&out.CreatedAt, &out.UpdatedAt} {
		if stamp, err := time.Parse(time.RFC3339Nano, *field); err == nil {
			*field = timeutil.FormatAPI(stamp)
		}
	}
	return &out, nil
}
func budgetRawUsageValid(raw billingexpr.RawUsage, contextWindow, outputCap int64) bool {
	if raw.InputTokens < 0 || raw.OutputTokens < 0 || raw.CachedReadTokens < 0 ||
		raw.CacheCreation5mTokens < 0 || raw.CacheCreation1hTokens < 0 || raw.CacheCreation12hTokens < 0 ||
		raw.ReasoningTokens < 0 || raw.ImageInputTokens < 0 || raw.ImageCachedReadTokens < 0 ||
		raw.AudioInputTokens < 0 || raw.ImageOutputTokens < 0 || raw.AudioOutputTokens < 0 ||
		raw.ImageCount < 0 || raw.ImageCount > 128 {
		return false
	}
	if contextWindow > 0 && raw.InputTokens > contextWindow {
		return false
	}
	if raw.InputTokens > 10_000_000 || raw.OutputTokens > 1_000_000 {
		return false
	}
	if outputCap >= 0 && raw.OutputTokens > outputCap {
		return false
	}
	return true
}

func (r *BudgetRepository) Settle(ctx context.Context, in d.SettlementInput, now time.Time) (*d.Usage, bool, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return nil, false, err
	}
	day, v, err := budgetLockedReservation(db, in.TenantID, in.ReservationID)
	if err != nil {
		return nil, false, err
	}
	receipt, err := budgetUsage(db, in.TenantID, v.ID)
	if err != nil {
		return nil, false, err
	}
	if v.Status == "settled" {
		if receipt == nil {
			return nil, false, d.ErrBudgetState
		}
		return receipt, false, nil
	}
	if v.Status == "released" {
		return receipt, false, nil
	}
	if receipt != nil {
		return nil, false, d.ErrBudgetState
	}
	if in.OnlyExpired && v.LeaseUntil.After(now) {
		return nil, false, nil
	}
	if v.Status != "dispatched" {
		return nil, false, d.ErrBudgetState
	}
	if !budgetTrace.MatchString(in.TraceID) || in.DurationMS < 0 || (in.ActorID != nil && !scope.ValidID(*in.ActorID)) || (in.ErrorCode != nil && !budgetErrorCode.MatchString(*in.ErrorCode)) {
		return nil, false, d.ErrInvalid
	}
	switch in.Status {
	case "succeeded", "failed", "cancelled", "unknown":
	default:
		return nil, false, d.ErrInvalid
	}
	if in.SecretVersion != nil && (len(*in.SecretVersion) < 1 || len(*in.SecretVersion) > 64) {
		return nil, false, d.ErrInvalid
	}
	var price struct {
		ExprSource             string
		CompiledASTHash        string
		InputMicrosPerMillion  int64
		OutputMicrosPerMillion int64
		CacheMicrosPerMillion  int64
	}
	q := db.Raw("SELECT expr_source,compiled_ast_hash,input_micros_per_million,output_micros_per_million,cache_micros_per_million FROM llm_pricing_revisions WHERE tenant_id=? AND id=? AND model_id=?", in.TenantID, v.PricingRevisionID, v.ModelID).Scan(&price)
	if q.Error != nil {
		return nil, false, q.Error
	}
	if q.RowsAffected != 1 {
		return nil, false, d.ErrPricing
	}
	var modelInfo struct {
		ContextWindow    int64
		MaxOutputTokens  int64
		ProviderProtocol string
	}
	q = db.Raw("SELECT m.context_window,m.max_output_tokens,pr.protocol AS provider_protocol FROM llm_models m JOIN llm_providers pr ON pr.tenant_id=m.tenant_id AND pr.id=m.provider_id WHERE m.tenant_id=? AND m.id=?", in.TenantID, v.ModelID).Scan(&modelInfo)
	if q.Error != nil {
		return nil, false, q.Error
	}
	if q.RowsAffected != 1 {
		return nil, false, &d.BudgetDependencyGap{Capability: "model"}
	}
	outputCap := modelInfo.MaxOutputTokens
	if v.PolicyVersionID != "" {
		var policyOutputCap int64
		q = db.Raw("SELECT max_output_tokens FROM llm_task_policy_versions WHERE tenant_id=? AND id=?", in.TenantID, v.PolicyVersionID).Scan(&policyOutputCap)
		if q.Error != nil {
			return nil, false, q.Error
		}
		if q.RowsAffected != 1 {
			return nil, false, &d.BudgetDependencyGap{Capability: "policy_version"}
		}
		outputCap = policyOutputCap
	}

	exprSource := v.FrozenExprSource
	if exprSource == "" {
		exprSource = price.ExprSource
	}
	groupRatio := v.FrozenGroupRatio
	if v.FrozenExprSource == "" && groupRatio == 0 {
		groupRatio = 1.0
	}
	usdToCNYRate := v.FrozenUSDToCNYRate
	if usdToCNYRate <= 0 {
		if err = db.Raw("SELECT usd_to_cny_rate FROM llm_budgets WHERE tenant_id=?", in.TenantID).Scan(&usdToCNYRate).Error; err != nil {
			return nil, false, err
		}
		if usdToCNYRate <= 0 {
			return nil, false, d.ErrBudgetState
		}
	}
	protocol := ""
	if v.Protocol != nil && strings.TrimSpace(*v.Protocol) != "" {
		protocol = strings.ToLower(strings.TrimSpace(*v.Protocol))
	} else if trimmedIn := strings.TrimSpace(in.Protocol); trimmedIn != "" {
		protocol = strings.ToLower(trimmedIn)
	} else {
		protocol = strings.ToLower(strings.TrimSpace(modelInfo.ProviderProtocol))
	}

	var inputRaw *billingexpr.RawUsage
	if in.RawUsage != nil {
		cp := *in.RawUsage
		inputRaw = &cp
	} else if in.Tokens != nil {
		inputRaw = &billingexpr.RawUsage{
			InputTokens:      in.Tokens.Input,
			OutputTokens:     in.Tokens.Output,
			CachedReadTokens: in.Tokens.Cached,
		}
	}

	estimated := false
	reason := ""
	rawUsage := billingexpr.RawUsage{}
	costMicros := v.ReservedMicros
	costNanoUSD := v.ReservedNanoUSD
	var billingTrace map[string]any

	if inputRaw == nil {
		estimated = true
		reason = in.EstimateReason
		if reason == "" {
			reason = "missing_usage"
		}
	} else if !budgetRawUsageValid(*inputRaw, modelInfo.ContextWindow, outputCap) {
		estimated = true
		reason = "invalid_usage"
	} else {
		rawUsage = *inputRaw
		compiled, cErr := billingexpr.Compile(exprSource)
		mode, mErr := billingexpr.ProtocolModeForProtocol(protocol)
		if cErr != nil || mErr != nil {
			estimated = true
			reason = "invalid_usage"
			rawUsage = billingexpr.RawUsage{}
		} else {
			evalCtx := billingexpr.EvalContext{
				RequestParams: in.RequestParams,
				Headers:       in.RequestHeaders,
				Now:           now,
			}
			settled, sErr := billingexpr.Settle(compiled, rawUsage, mode, evalCtx, groupRatio, usdToCNYRate)
			if sErr != nil {
				estimated = true
				reason = "invalid_usage"
				rawUsage = billingexpr.RawUsage{}
			} else {
				costNanoUSD = settled.FinalNanoUSD
				costMicros = settled.CostMicros
				billingTrace = map[string]any{
					"matched_tier":        settled.MatchedTier,
					"raw_usage":           rawUsage,
					"normalized_vars":     settled.NormalizedVars,
					"request_multiplier":  settled.RequestMultiplier,
					"group_ratio":         groupRatio,
					"usd_to_cny_rate":     usdToCNYRate,
					"base_nano_usd":       settled.BaseNanoUSD,
					"final_nano_usd":      settled.FinalNanoUSD,
					"cost_micros":         settled.CostMicros,
					"image_count":         rawUsage.ImageCount,
					"compiled_ast_hash":   settled.CompiledASTHash,
					"protocol":            protocol,
					"channel_id":          v.ChannelID,
					"pricing_revision_id": v.PricingRevisionID,
				}
			}
		}
	}

	var reasonPtr *string
	if estimated {
		switch reason {
		case "missing_usage", "disconnected", "crash", "invalid_usage", "tokenizer_unavailable":
		default:
			return nil, false, d.ErrInvalid
		}
		reasonPtr = &reason
		if in.EstimatedTokens != nil {
			cand := billingexpr.RawUsage{
				InputTokens:      in.EstimatedTokens.Input,
				OutputTokens:     in.EstimatedTokens.Output,
				CachedReadTokens: in.EstimatedTokens.Cached,
			}
			if budgetRawUsageValid(cand, modelInfo.ContextWindow, outputCap) {
				rawUsage = cand
			}
		}
		billingTrace = map[string]any{
			"matched_tier":    "estimated",
			"estimated":       true,
			"estimate_reason": reason,
			"raw_usage":       rawUsage,
			"group_ratio":     groupRatio,
			"usd_to_cny_rate": usdToCNYRate,
			"final_nano_usd":  costNanoUSD,
			"cost_micros":     costMicros,
			"image_count":     rawUsage.ImageCount,
			"protocol":        protocol,
		}
	}

	if v.ActorUserID != nil {
		var wallet struct {
			BalanceNanoUSD       int64
			TotalConsumedNanoUSD int64
			Revision             int64
		}
		wq := db.Raw("SELECT balance_nano_usd,total_consumed_nano_usd,revision FROM llm_user_wallets WHERE tenant_id=? AND user_id=? FOR UPDATE", in.TenantID, *v.ActorUserID).Scan(&wallet)
		if wq.Error != nil {
			return nil, false, wq.Error
		}
		if wq.RowsAffected == 1 {
			reservedNano := v.ReservedNanoUSD
			switch {
			case costNanoUSD < reservedNano:
				refund := reservedNano - costNanoUSD
				newBalance := wallet.BalanceNanoUSD + refund
				newConsumed := wallet.TotalConsumedNanoUSD + costNanoUSD
				if err = budgetOne(db.Exec("UPDATE llm_user_wallets SET balance_nano_usd=?,total_consumed_nano_usd=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND user_id=? AND revision=?", newBalance, newConsumed, now, in.TenantID, *v.ActorUserID, wallet.Revision)); err != nil {
					return nil, false, err
				}
				if err = insertWalletTx(db, in.TenantID, *v.ActorUserID, "settle_refund", refund, newBalance, &v.ID, "settle_refund", now); err != nil {
					return nil, false, err
				}
			case costNanoUSD > reservedNano:
				extra := costNanoUSD - reservedNano
				deducted := extra
				if wallet.BalanceNanoUSD < extra {
					deducted = wallet.BalanceNanoUSD
					billingTrace["wallet_shortfall_nano_usd"] = extra - wallet.BalanceNanoUSD
				}
				newBalance := wallet.BalanceNanoUSD - deducted
				newConsumed := wallet.TotalConsumedNanoUSD + reservedNano + deducted
				if err = budgetOne(db.Exec("UPDATE llm_user_wallets SET balance_nano_usd=?,total_consumed_nano_usd=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND user_id=? AND revision=?", newBalance, newConsumed, now, in.TenantID, *v.ActorUserID, wallet.Revision)); err != nil {
					return nil, false, err
				}
				if deducted > 0 {
					if err = insertWalletTx(db, in.TenantID, *v.ActorUserID, "settle_extra_debit", -deducted, newBalance, &v.ID, "settle_extra_debit", now); err != nil {
						return nil, false, err
					}
				}
			default:
				if costNanoUSD > 0 {
					newConsumed := wallet.TotalConsumedNanoUSD + costNanoUSD
					if err = budgetOne(db.Exec("UPDATE llm_user_wallets SET total_consumed_nano_usd=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND user_id=? AND revision=?", newConsumed, now, in.TenantID, *v.ActorUserID, wallet.Revision)); err != nil {
						return nil, false, err
					}
				}
			}
		}
	}

	if day.ReservedMicros < v.ReservedMicros || day.Revision >= d.MaxRevision || v.Revision >= d.MaxRevision || costMicros > math.MaxInt64-day.SpentMicros {
		return nil, false, d.ErrBudgetState
	}
	spent := day.SpentMicros + costMicros
	reserved := day.ReservedMicros - v.ReservedMicros
	over := day.LimitSnapshotMicros > 0 && (spent > day.LimitSnapshotMicros || reserved > day.LimitSnapshotMicros-spent)
	priceSnap := d.PriceSnapshot{
		InputMicrosPerMillion:  price.InputMicrosPerMillion,
		OutputMicrosPerMillion: price.OutputMicrosPerMillion,
		CacheMicrosPerMillion:  price.CacheMicrosPerMillion,
	}
	snapshot, err := json.Marshal(priceSnap)
	if err != nil {
		return nil, false, err
	}
	if in.RouteReason != "" {
		billingTrace["route_reason"] = in.RouteReason
	}
	traceJSON, err := json.Marshal(billingTrace)
	if err != nil {
		return nil, false, err
	}
	if err = budgetOne(db.Exec("UPDATE llm_budget_days SET reserved_micros=?,spent_micros=?,over_budget=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND business_date=?::date AND revision=?", reserved, spent, over, now, in.TenantID, v.BusinessDate, day.Revision)); err != nil {
		return nil, false, err
	}
	actorUserID := in.ActorID
	if actorUserID == nil {
		actorUserID = v.ActorUserID
	}
	var policyVersionPtr *string
	if v.PolicyVersionID != "" {
		policyVersionPtr = &v.PolicyVersionID
	}
	err = db.Exec(`INSERT INTO llm_usage_records(
			tenant_id,invocation_id,attempt,reservation_id,actor_user_id,policy_version_id,model_id,
			channel_id,key_id,pricing_revision_id,secret_version,business_date,
			input_tokens,output_tokens,cached_input_tokens,cache_creation_5m_tokens,cache_creation_1h_tokens,
			cost_nano_usd,cost_micros,currency,price_snapshot,billing_trace,
			estimated,estimate_reason,status,error_code,duration_ms,trace_id,created_at,updated_at
		) VALUES(?,?,?,?,?,?,?,?,?,?,?,?::date,?,?,?,?,?,?,?,'CNY',?::jsonb,?::jsonb,?,?,?,?,?,?,?,?)`,
		in.TenantID, v.InvocationID, v.Attempt, v.ID, actorUserID, policyVersionPtr, v.ModelID,
		v.ChannelID, v.KeyID, v.PricingRevisionID, in.SecretVersion, v.BusinessDate,
		rawUsage.InputTokens, rawUsage.OutputTokens, rawUsage.CachedReadTokens, rawUsage.CacheCreation5mTokens, rawUsage.CacheCreation1hTokens,
		costNanoUSD, costMicros, string(snapshot), string(traceJSON),
		estimated, reasonPtr, in.Status, in.ErrorCode, in.DurationMS, in.TraceID, now, now).Error
	if err != nil {
		return nil, false, err
	}
	if err = budgetOne(db.Exec("UPDATE llm_reservations SET status='settled',settled_nano_usd=?,finished_at=?,updated_at=?,revision=revision+1 WHERE tenant_id=? AND id=? AND revision=?", costNanoUSD, now, now, in.TenantID, v.ID, v.Revision)); err != nil {
		return nil, false, err
	}
	receipt, err = budgetUsage(db, in.TenantID, v.ID)
	if receipt != nil {
		receipt.ReservationRevision = v.Revision + 1
	}
	return receipt, true, err
}

func (r *BudgetRepository) ListBillingGroups(ctx context.Context, tenant string, q d.BillingGroupListQuery) ([]d.BillingGroup, error) {
	db, err := r.budgetDB(ctx, false)
	if err != nil {
		return nil, err
	}
	query := "SELECT id,revision,created_at,updated_at,code,name,group_ratio,pre_consume_multiplier,is_default FROM llm_billing_groups WHERE tenant_id=?"
	args := []any{tenant}
	if q.BeforeID != "" {
		query += " AND (updated_at,id)<(?::timestamptz,?::uuid)"
		args = append(args, q.BeforeTime, q.BeforeID)
	}
	query += " ORDER BY updated_at DESC,id DESC LIMIT ?"
	args = append(args, q.Limit)
	var rows []struct {
		ID                   string
		Revision             int64
		CreatedAt, UpdatedAt time.Time
		Code, Name           string
		GroupRatio           float64
		PreConsumeMultiplier float64
		IsDefault            bool
	}
	if err = db.Raw(query, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]d.BillingGroup, 0, len(rows))
	for _, row := range rows {
		out = append(out, d.BillingGroup{
			ID:                   row.ID,
			Revision:             row.Revision,
			CreatedAt:            timeutil.FormatAPI(row.CreatedAt),
			UpdatedAt:            timeutil.FormatAPI(row.UpdatedAt),
			Code:                 row.Code,
			Name:                 row.Name,
			GroupRatio:           row.GroupRatio,
			PreConsumeMultiplier: row.PreConsumeMultiplier,
			IsDefault:            row.IsDefault,
		})
	}
	return out, nil
}

func (r *BudgetRepository) CreateBillingGroup(ctx context.Context, tenant string, in d.BillingGroupInput, now time.Time) (d.BillingGroup, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return d.BillingGroup{}, err
	}
	if in.IsDefault {
		if err = db.Exec("UPDATE llm_billing_groups SET is_default=false,revision=revision+1,updated_at=? WHERE tenant_id=? AND is_default=true", now, tenant).Error; err != nil {
			return d.BillingGroup{}, dbError(err)
		}
	}
	id := uuid.NewString()
	err = db.Exec(
		"INSERT INTO llm_billing_groups(id,tenant_id,code,name,group_ratio,pre_consume_multiplier,is_default,revision,created_at,updated_at) VALUES(?::uuid,?::uuid,?,?,?,?,?,1,?,?)",
		id, tenant, in.Code, in.Name, in.GroupRatio, in.PreConsumeMultiplier, in.IsDefault, now, now,
	).Error
	if err != nil {
		return d.BillingGroup{}, dbError(err)
	}
	return r.getBillingGroup(db, tenant, id)
}

func (r *BudgetRepository) UpdateBillingGroup(ctx context.Context, tenant, id string, in d.BillingGroupUpdate, now time.Time) (d.BillingGroup, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return d.BillingGroup{}, err
	}
	var existing struct {
		Revision int64
	}
	q := db.Raw("SELECT revision FROM llm_billing_groups WHERE tenant_id=? AND id=? FOR UPDATE", tenant, id).Scan(&existing)
	if q.Error != nil {
		return d.BillingGroup{}, dbError(q.Error)
	}
	if q.RowsAffected != 1 {
		return d.BillingGroup{}, d.ErrNotFound
	}
	if existing.Revision != in.ExpectedRevision || existing.Revision >= d.MaxRevision {
		return d.BillingGroup{}, d.ErrConflict
	}
	if in.IsDefault {
		if err = db.Exec("UPDATE llm_billing_groups SET is_default=false,revision=revision+1,updated_at=? WHERE tenant_id=? AND is_default=true AND id<>?", now, tenant, id).Error; err != nil {
			return d.BillingGroup{}, dbError(err)
		}
	}
	res := db.Exec(
		"UPDATE llm_billing_groups SET code=?,name=?,group_ratio=?,pre_consume_multiplier=?,is_default=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND id=? AND revision=?",
		in.Code, in.Name, in.GroupRatio, in.PreConsumeMultiplier, in.IsDefault, now, tenant, id, existing.Revision,
	)
	if res.Error != nil {
		return d.BillingGroup{}, dbError(res.Error)
	}
	if res.RowsAffected != 1 {
		return d.BillingGroup{}, d.ErrConflict
	}
	return r.getBillingGroup(db, tenant, id)
}

func (r *BudgetRepository) getBillingGroup(db *gorm.DB, tenant, id string) (d.BillingGroup, error) {
	var row struct {
		ID                   string
		Revision             int64
		CreatedAt, UpdatedAt time.Time
		Code, Name           string
		GroupRatio           float64
		PreConsumeMultiplier float64
		IsDefault            bool
	}
	q := db.Raw("SELECT id,revision,created_at,updated_at,code,name,group_ratio,pre_consume_multiplier,is_default FROM llm_billing_groups WHERE tenant_id=? AND id=?", tenant, id).Scan(&row)
	if q.Error != nil {
		return d.BillingGroup{}, dbError(q.Error)
	}
	if q.RowsAffected != 1 {
		return d.BillingGroup{}, d.ErrNotFound
	}
	return d.BillingGroup{
		ID:                   row.ID,
		Revision:             row.Revision,
		CreatedAt:            timeutil.FormatAPI(row.CreatedAt),
		UpdatedAt:            timeutil.FormatAPI(row.UpdatedAt),
		Code:                 row.Code,
		Name:                 row.Name,
		GroupRatio:           row.GroupRatio,
		PreConsumeMultiplier: row.PreConsumeMultiplier,
		IsDefault:            row.IsDefault,
	}, nil
}

func (r *BudgetRepository) ListWallets(ctx context.Context, tenant string, q d.WalletListQuery) ([]d.UserWallet, error) {
	db, err := r.budgetDB(ctx, false)
	if err != nil {
		return nil, err
	}
	query := "SELECT user_id,group_code,balance_nano_usd,total_recharged_nano_usd,total_consumed_nano_usd,status,revision,updated_at FROM llm_user_wallets WHERE tenant_id=?"
	args := []any{tenant}
	if q.UserID != "" {
		query += " AND user_id=?"
		args = append(args, q.UserID)
	}
	if q.BeforeID != "" {
		query += " AND (updated_at,user_id)<(?::timestamptz,?::uuid)"
		args = append(args, q.BeforeTime, q.BeforeID)
	}
	query += " ORDER BY updated_at DESC,user_id DESC LIMIT ?"
	args = append(args, q.Limit)
	var rows []struct {
		UserID                string
		GroupCode             string
		BalanceNanoUSD        int64
		TotalRechargedNanoUSD int64
		TotalConsumedNanoUSD  int64
		Status                string
		Revision              int64
		UpdatedAt             time.Time
	}
	if err = db.Raw(query, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]d.UserWallet, 0, len(rows))
	for _, row := range rows {
		out = append(out, d.UserWallet{
			UserID:                row.UserID,
			GroupCode:             row.GroupCode,
			BalanceNanoUSD:        row.BalanceNanoUSD,
			TotalRechargedNanoUSD: row.TotalRechargedNanoUSD,
			TotalConsumedNanoUSD:  row.TotalConsumedNanoUSD,
			Status:                row.Status,
			Revision:              row.Revision,
			UpdatedAt:             timeutil.FormatAPI(row.UpdatedAt),
		})
	}
	return out, nil
}

func (r *BudgetRepository) ListWalletTransactions(ctx context.Context, tenant string, q d.WalletTransactionListQuery) ([]d.WalletTransaction, error) {
	db, err := r.budgetDB(ctx, false)
	if err != nil {
		return nil, err
	}
	query := "SELECT id,user_id,tx_kind,amount_nano_usd,balance_after_nano_usd,reference_id,note,created_at FROM llm_wallet_transactions WHERE tenant_id=? AND user_id=?"
	args := []any{tenant, q.UserID}
	if q.BeforeID != "" {
		query += " AND (created_at,id)<(?::timestamptz,?::uuid)"
		args = append(args, q.BeforeTime, q.BeforeID)
	}
	query += " ORDER BY created_at DESC,id DESC LIMIT ?"
	args = append(args, q.Limit)
	var rows []struct {
		ID                  string
		UserID              string
		TxKind              string
		AmountNanoUSD       int64
		BalanceAfterNanoUSD int64
		ReferenceID         *string
		Note                string
		CreatedAt           time.Time
	}
	if err = db.Raw(query, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]d.WalletTransaction, 0, len(rows))
	for _, row := range rows {
		out = append(out, d.WalletTransaction{
			ID:                  row.ID,
			UserID:              row.UserID,
			TxKind:              row.TxKind,
			AmountNanoUSD:       row.AmountNanoUSD,
			BalanceAfterNanoUSD: row.BalanceAfterNanoUSD,
			ReferenceID:         row.ReferenceID,
			Note:                row.Note,
			CreatedAt:           timeutil.FormatAPI(row.CreatedAt),
		})
	}
	return out, nil
}

func (r *BudgetRepository) AdjustWallet(ctx context.Context, tenant, userID string, in d.WalletAdjustInput, now time.Time) (d.UserWallet, error) {
	db, err := r.budgetDB(ctx, true)
	if err != nil {
		return d.UserWallet{}, err
	}
	var wallet struct {
		GroupCode             string
		BalanceNanoUSD        int64
		TotalRechargedNanoUSD int64
		TotalConsumedNanoUSD  int64
		Status                string
		Revision              int64
	}
	wq := db.Raw("SELECT group_code,balance_nano_usd,total_recharged_nano_usd,total_consumed_nano_usd,status,revision FROM llm_user_wallets WHERE tenant_id=? AND user_id=? FOR UPDATE", tenant, userID).Scan(&wallet)
	if wq.Error != nil {
		return d.UserWallet{}, dbError(wq.Error)
	}

	var balanceAfter int64
	if wq.RowsAffected == 0 {
		if in.ExpectedRevision != nil {
			return d.UserWallet{}, d.ErrNotFound
		}
		if in.DeltaNanoUSD < 0 {
			return d.UserWallet{}, d.ErrWalletInsufficient
		}
		var groupCode string
		if in.GroupCode != nil {
			groupCode = *in.GroupCode
			var exists int
			gq := db.Raw("SELECT 1 FROM llm_billing_groups WHERE tenant_id=? AND code=?", tenant, groupCode).Scan(&exists)
			if gq.Error != nil {
				return d.UserWallet{}, dbError(gq.Error)
			}
			if gq.RowsAffected != 1 {
				return d.UserWallet{}, d.ErrBillingGroupInvalid
			}
		} else {
			gq := db.Raw("SELECT code FROM llm_billing_groups WHERE tenant_id=? AND is_default=true LIMIT 1", tenant).Scan(&groupCode)
			if gq.Error != nil {
				return d.UserWallet{}, dbError(gq.Error)
			}
			if gq.RowsAffected != 1 {
				createdCode, created, err := ensureDefaultBillingGroupIfEmpty(db, tenant, now)
				if err != nil {
					return d.UserWallet{}, err
				}
				if !created {
					return d.UserWallet{}, d.ErrBillingGroupInvalid
				}
				groupCode = createdCode
			}
		}
		status := "active"
		if in.Status != nil {
			status = *in.Status
		}
		recharged := int64(0)
		if in.TxKind == "recharge" && in.DeltaNanoUSD > 0 {
			recharged = in.DeltaNanoUSD
		}
		balanceAfter = in.DeltaNanoUSD
		if err = db.Exec(
			"INSERT INTO llm_user_wallets(tenant_id,user_id,group_code,balance_nano_usd,total_recharged_nano_usd,total_consumed_nano_usd,status,revision,updated_at) VALUES(?,?,?,?,?,0,?,1,?)",
			tenant, userID, groupCode, balanceAfter, recharged, status, now,
		).Error; err != nil {
			return d.UserWallet{}, dbError(err)
		}
	} else {
		if in.ExpectedRevision != nil && wallet.Revision != *in.ExpectedRevision {
			return d.UserWallet{}, d.ErrConflict
		}
		if wallet.Revision >= d.MaxRevision {
			return d.UserWallet{}, d.ErrConflict
		}
		groupCode := wallet.GroupCode
		if in.GroupCode != nil {
			groupCode = *in.GroupCode
			var exists int
			gq := db.Raw("SELECT 1 FROM llm_billing_groups WHERE tenant_id=? AND code=?", tenant, groupCode).Scan(&exists)
			if gq.Error != nil {
				return d.UserWallet{}, dbError(gq.Error)
			}
			if gq.RowsAffected != 1 {
				return d.UserWallet{}, d.ErrBillingGroupInvalid
			}
		}
		status := wallet.Status
		if in.Status != nil {
			status = *in.Status
		}
		if in.DeltaNanoUSD > 0 && wallet.BalanceNanoUSD > d.MaxMicros-in.DeltaNanoUSD {
			return d.UserWallet{}, d.ErrInvalid
		}
		balanceAfter = wallet.BalanceNanoUSD + in.DeltaNanoUSD
		if balanceAfter < 0 {
			return d.UserWallet{}, d.ErrWalletInsufficient
		}
		rechargedAdd := int64(0)
		if in.TxKind == "recharge" && in.DeltaNanoUSD > 0 {
			rechargedAdd = in.DeltaNanoUSD
		}
		if err = budgetOne(db.Exec(
			"UPDATE llm_user_wallets SET group_code=?,balance_nano_usd=?,total_recharged_nano_usd=total_recharged_nano_usd+?,status=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND user_id=? AND revision=?",
			groupCode, balanceAfter, rechargedAdd, status, now, tenant, userID, wallet.Revision,
		)); err != nil {
			return d.UserWallet{}, err
		}
	}

	if err = insertWalletTx(db, tenant, userID, in.TxKind, in.DeltaNanoUSD, balanceAfter, nil, in.Note, now); err != nil {
		return d.UserWallet{}, dbError(err)
	}

	var updated struct {
		UserID                string
		GroupCode             string
		BalanceNanoUSD        int64
		TotalRechargedNanoUSD int64
		TotalConsumedNanoUSD  int64
		Status                string
		Revision              int64
		UpdatedAt             time.Time
	}
	if err = db.Raw("SELECT user_id,group_code,balance_nano_usd,total_recharged_nano_usd,total_consumed_nano_usd,status,revision,updated_at FROM llm_user_wallets WHERE tenant_id=? AND user_id=?", tenant, userID).Scan(&updated).Error; err != nil {
		return d.UserWallet{}, dbError(err)
	}
	return d.UserWallet{
		UserID:                updated.UserID,
		GroupCode:             updated.GroupCode,
		BalanceNanoUSD:        updated.BalanceNanoUSD,
		TotalRechargedNanoUSD: updated.TotalRechargedNanoUSD,
		TotalConsumedNanoUSD:  updated.TotalConsumedNanoUSD,
		Status:                updated.Status,
		Revision:              updated.Revision,
		UpdatedAt:             timeutil.FormatAPI(updated.UpdatedAt),
	}, nil
}

func (r *BudgetRepository) GetCreatorWalletSummary(ctx context.Context, tenant, userID string) (d.CreatorWalletSummary, error) {
	return r.GetCreatorWalletSummaryQuery(ctx, tenant, userID, 1, 20, "auto")
}

func (r *BudgetRepository) GetCreatorWalletSummaryPage(ctx context.Context, tenant, userID string, page, pageSize int) (d.CreatorWalletSummary, error) {
	return r.GetCreatorWalletSummaryQuery(ctx, tenant, userID, page, pageSize, "auto")
}

func normalizeWalletAnalyticsRange(rangeKey string) string {
	switch strings.ToLower(strings.TrimSpace(rangeKey)) {
	case "24h", "7d", "30d", "all":
		return strings.ToLower(strings.TrimSpace(rangeKey))
	default:
		return "auto"
	}
}

func (r *BudgetRepository) GetCreatorWalletSummaryQuery(ctx context.Context, tenant, userID string, page, pageSize int, rangeKey string) (d.CreatorWalletSummary, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	} else if pageSize > 100 {
		pageSize = 100
	}
	rangeKey = normalizeWalletAnalyticsRange(rangeKey)
	db, err := r.budgetDB(ctx, false)
	if err != nil {
		return d.CreatorWalletSummary{}, err
	}
	var usdToCNYRate float64
	bq := db.Raw("SELECT usd_to_cny_rate FROM llm_budgets WHERE tenant_id=?", tenant).Scan(&usdToCNYRate)
	if bq.Error != nil {
		return d.CreatorWalletSummary{}, bq.Error
	}
	if bq.RowsAffected != 1 || usdToCNYRate <= 0 {
		return d.CreatorWalletSummary{}, d.ErrBudgetMissing
	}

	var row struct {
		UserID                string
		GroupCode             string
		BalanceNanoUSD        int64
		TotalRechargedNanoUSD int64
		TotalConsumedNanoUSD  int64
		Status                string
		Revision              int64
		UpdatedAt             time.Time
		GroupName             string
		GroupRatio            float64
		PreConsumeMultiplier  float64
	}
	wq := db.Raw(`SELECT w.user_id,w.group_code,w.balance_nano_usd,w.total_recharged_nano_usd,w.total_consumed_nano_usd,w.status,w.revision,w.updated_at,
			g.name AS group_name,g.group_ratio,g.pre_consume_multiplier
		FROM llm_user_wallets w
		JOIN llm_billing_groups g ON g.tenant_id=w.tenant_id AND g.code=w.group_code
		WHERE w.tenant_id=? AND w.user_id=?`, tenant, userID).Scan(&row)
	if wq.Error != nil {
		return d.CreatorWalletSummary{}, wq.Error
	}
	var wallet d.UserWallet
	if wq.RowsAffected == 1 {
		wallet = d.UserWallet{
			UserID:                row.UserID,
			GroupCode:             row.GroupCode,
			BalanceNanoUSD:        row.BalanceNanoUSD,
			TotalRechargedNanoUSD: row.TotalRechargedNanoUSD,
			TotalConsumedNanoUSD:  row.TotalConsumedNanoUSD,
			Status:                row.Status,
			Revision:              row.Revision,
			UpdatedAt:             timeutil.FormatAPI(row.UpdatedAt),
		}
	} else {
		var def struct {
			Code                 string
			Name                 string
			GroupRatio           float64
			PreConsumeMultiplier float64
			UpdatedAt            time.Time
		}
		gq := db.Raw("SELECT code,name,group_ratio,pre_consume_multiplier,updated_at FROM llm_billing_groups WHERE tenant_id=? AND is_default=true LIMIT 1", tenant).Scan(&def)
		if gq.Error != nil {
			return d.CreatorWalletSummary{}, gq.Error
		}
		if gq.RowsAffected != 1 {
			return d.CreatorWalletSummary{}, d.ErrNotFound
		}
		row.GroupName = def.Name
		row.GroupRatio = def.GroupRatio
		row.PreConsumeMultiplier = def.PreConsumeMultiplier
		wallet = d.UserWallet{
			UserID:    userID,
			GroupCode: def.Code,
			Status:    "active",
			Revision:  1,
			UpdatedAt: timeutil.FormatAPI(def.UpdatedAt),
		}
	}

	var recRows []struct {
		UsageID           string
		ModelID           string
		MatchedTier       string
		InputTokens       int64
		OutputTokens      int64
		CachedInputTokens int64
		CostNanoUSD       int64
		CostMicros        int64
		Currency          string
		BillingTraceJSON  string
		CreatedAt         time.Time
	}
	var totalReceipts int64
	if err = db.Raw(`SELECT COUNT(*) FROM llm_usage_records WHERE tenant_id=? AND actor_user_id=?`, tenant, userID).Scan(&totalReceipts).Error; err != nil {
		return d.CreatorWalletSummary{}, err
	}

	offset := (page - 1) * pageSize
	if err = db.Raw(`SELECT id AS usage_id,model_id,COALESCE(billing_trace->>'matched_tier','') AS matched_tier,
			input_tokens,output_tokens,cached_input_tokens,cost_nano_usd,cost_micros,currency,
			billing_trace::text AS billing_trace_json,created_at
		FROM llm_usage_records
		WHERE tenant_id=? AND actor_user_id=?
		ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`, tenant, userID, pageSize, offset).Scan(&recRows).Error; err != nil {
		return d.CreatorWalletSummary{}, err
	}
	receipts := make([]d.CreatorWalletReceipt, 0, len(recRows))
	for _, rec := range recRows {
		var trace map[string]any
		if rec.BillingTraceJSON != "" {
			_ = json.Unmarshal([]byte(rec.BillingTraceJSON), &trace)
		}
		receipts = append(receipts, d.CreatorWalletReceipt{
			UsageID:           rec.UsageID,
			ModelID:           rec.ModelID,
			MatchedTier:       rec.MatchedTier,
			InputTokens:       rec.InputTokens,
			OutputTokens:      rec.OutputTokens,
			CachedInputTokens: rec.CachedInputTokens,
			CostNanoUSD:       rec.CostNanoUSD,
			CostMicros:        rec.CostMicros,
			Currency:          rec.Currency,
			BillingTrace:      trace,
			CreatedAt:         timeutil.FormatAPI(rec.CreatedAt),
		})
	}

	analytics, err := queryCreatorWalletAnalytics(db, tenant, userID, rangeKey)
	if err != nil {
		return d.CreatorWalletSummary{}, err
	}

	return d.CreatorWalletSummary{
		Wallet:               wallet,
		GroupName:            row.GroupName,
		GroupRatio:           row.GroupRatio,
		PreConsumeMultiplier: row.PreConsumeMultiplier,
		USDToCNYRate:         usdToCNYRate,
		RecentReceipts:       receipts,
		ReceiptsTotal:        totalReceipts,
		ReceiptsPage:         page,
		ReceiptsPageSize:     pageSize,
		Analytics:            analytics,
	}, nil
}

func queryCreatorWalletAnalytics(db *gorm.DB, tenant, userID, rangeKey string) (*d.CreatorWalletAnalytics, error) {
	now := time.Now().UTC()
	var since *time.Time
	switch rangeKey {
	case "24h":
		t := now.Add(-24 * time.Hour)
		since = &t
	case "7d":
		t := now.Add(-7 * 24 * time.Hour)
		since = &t
	case "30d":
		t := now.Add(-30 * 24 * time.Hour)
		since = &t
	}

	whereClause := "tenant_id=? AND actor_user_id=?"
	args := []any{tenant, userID}
	if since != nil {
		whereClause += " AND created_at>=?"
		args = append(args, *since)
	}

	var modelRows []struct {
		ModelID           string
		RequestCount      int64
		InputTokens       int64
		OutputTokens      int64
		CachedInputTokens int64
		CostNanoUSD       int64
		CostMicros        int64
	}
	if err := db.Raw(`SELECT model_id,
			COUNT(*) AS request_count,
			COALESCE(SUM(input_tokens),0) AS input_tokens,
			COALESCE(SUM(output_tokens),0) AS output_tokens,
			COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,
			COALESCE(SUM(cost_nano_usd),0) AS cost_nano_usd,
			COALESCE(SUM(cost_micros),0) AS cost_micros
		FROM llm_usage_records
		WHERE `+whereClause+`
		GROUP BY model_id
		ORDER BY cost_nano_usd DESC, request_count DESC`, args...).Scan(&modelRows).Error; err != nil {
		return nil, err
	}

	byModel := make([]d.CreatorWalletModelStat, 0, len(modelRows))
	analytics := &d.CreatorWalletAnalytics{
		Range:       rangeKey,
		Granularity: "hour",
		Series:      make([]d.CreatorWalletTrendPoint, 0),
		ByModel:     byModel,
	}
	for _, mr := range modelRows {
		analytics.TotalRequests += mr.RequestCount
		analytics.TotalInputTokens += mr.InputTokens
		analytics.TotalOutputTokens += mr.OutputTokens
		analytics.TotalCachedTokens += mr.CachedInputTokens
		analytics.TotalCostNanoUSD += mr.CostNanoUSD
		analytics.TotalCostMicros += mr.CostMicros
		analytics.ByModel = append(analytics.ByModel, d.CreatorWalletModelStat{
			ModelID:           mr.ModelID,
			RequestCount:      mr.RequestCount,
			InputTokens:       mr.InputTokens,
			OutputTokens:      mr.OutputTokens,
			CachedInputTokens: mr.CachedInputTokens,
			CostNanoUSD:       mr.CostNanoUSD,
			CostMicros:        mr.CostMicros,
		})
	}

	var hourlyRows []struct {
		Bucket            string
		RequestCount      int64
		InputTokens       int64
		OutputTokens      int64
		CachedInputTokens int64
		CostNanoUSD       int64
		CostMicros        int64
	}
	if err := db.Raw(`SELECT to_char(date_trunc('hour', created_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM-DD HH24:00') AS bucket,
			COUNT(*) AS request_count,
			COALESCE(SUM(input_tokens),0) AS input_tokens,
			COALESCE(SUM(output_tokens),0) AS output_tokens,
			COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,
			COALESCE(SUM(cost_nano_usd),0) AS cost_nano_usd,
			COALESCE(SUM(cost_micros),0) AS cost_micros
		FROM llm_usage_records
		WHERE `+whereClause+`
		GROUP BY 1
		ORDER BY 1 ASC`, args...).Scan(&hourlyRows).Error; err != nil {
		return nil, err
	}

	distinctDays := make(map[string]struct{}, len(hourlyRows))
	for _, hr := range hourlyRows {
		if len(hr.Bucket) >= 10 {
			distinctDays[hr.Bucket[:10]] = struct{}{}
		}
	}

	useHourly := rangeKey == "24h" || len(distinctDays) <= 2
	if useHourly {
		analytics.Granularity = "hour"
		singleDay := len(distinctDays) <= 1
		for _, hr := range hourlyRows {
			label := hr.Bucket
			if len(hr.Bucket) >= 16 {
				if singleDay {
					label = hr.Bucket[11:16]
				} else {
					label = hr.Bucket[5:7] + "/" + hr.Bucket[8:10] + " " + hr.Bucket[11:16]
				}
			}
			analytics.Series = append(analytics.Series, d.CreatorWalletTrendPoint{
				Bucket:            hr.Bucket,
				Label:             label,
				RequestCount:      hr.RequestCount,
				InputTokens:       hr.InputTokens,
				OutputTokens:      hr.OutputTokens,
				CachedInputTokens: hr.CachedInputTokens,
				CostNanoUSD:       hr.CostNanoUSD,
				CostMicros:        hr.CostMicros,
			})
		}
		return analytics, nil
	}

	analytics.Granularity = "day"
	dayIndex := make(map[string]int, len(distinctDays))
	for _, hr := range hourlyRows {
		dateKey := hr.Bucket
		label := hr.Bucket
		if len(hr.Bucket) >= 10 {
			dateKey = hr.Bucket[:10]
			label = hr.Bucket[5:7] + "/" + hr.Bucket[8:10]
		}
		idx, exists := dayIndex[dateKey]
		if !exists {
			idx = len(analytics.Series)
			dayIndex[dateKey] = idx
			analytics.Series = append(analytics.Series, d.CreatorWalletTrendPoint{
				Bucket: dateKey,
				Label:  label,
			})
		}
		analytics.Series[idx].RequestCount += hr.RequestCount
		analytics.Series[idx].InputTokens += hr.InputTokens
		analytics.Series[idx].OutputTokens += hr.OutputTokens
		analytics.Series[idx].CachedInputTokens += hr.CachedInputTokens
		analytics.Series[idx].CostNanoUSD += hr.CostNanoUSD
		analytics.Series[idx].CostMicros += hr.CostMicros
	}
	return analytics, nil
}

func ensureCreatorWalletRow(db *gorm.DB, tenantID, userID string, now time.Time) error {
	return db.Exec(`INSERT INTO llm_user_wallets(
			tenant_id,user_id,group_code,balance_nano_usd,total_recharged_nano_usd,total_consumed_nano_usd,status,revision,updated_at
		)
		SELECT ?,?,code,0,0,0,'active',1,?
		FROM llm_billing_groups
		WHERE tenant_id=? AND is_default=true
		ORDER BY created_at ASC
		LIMIT 1
		ON CONFLICT(tenant_id,user_id) DO NOTHING`,
		tenantID, userID, now, tenantID).Error
}

var (
	_ d.BudgetRepository = (*BudgetRepository)(nil)
	_ d.WalletRepository = (*BudgetRepository)(nil)
)
