package billingexpr

import (
	"context"
	"fmt"
	"math"
	"math/big"
	"strconv"

	"github.com/expr-lang/expr"
)

var (
	bigOne        = big.NewInt(1)
	bigNanoPerUSD = big.NewRat(NanoUSDPerUSD, 1)
)

// EvaluateUSD normalizes raw usage and evaluates the compiled billing expression
// to produce a pre-group-ratio USDQuote.
func EvaluateUSD(compiled *CompiledExpr, raw RawUsage, mode ProtocolMode, evalCtx EvalContext) (USDQuote, error) {
	if compiled == nil || compiled.mainProgram == nil {
		return USDQuote{}, fmt.Errorf("billingexpr: compiled expression is nil")
	}

	normVars, err := Normalize(raw, mode, compiled.referencedVars)
	if err != nil {
		return USDQuote{}, err
	}

	state := &evalState{ctx: evalCtx}
	ctx := context.WithValue(context.Background(), evalStateKey{}, state)
	env := newEvalEnv(ctx, normVars)

	mainOut, err := expr.Run(compiled.mainProgram, env)
	if err != nil {
		return USDQuote{}, fmt.Errorf("billingexpr: evaluate main expression: %w", err)
	}
	baseUSD, err := toFiniteFloat64(mainOut)
	if err != nil {
		return USDQuote{}, fmt.Errorf("billingexpr: main expression result: %w", err)
	}
	if baseUSD < 0 {
		return USDQuote{}, fmt.Errorf("billingexpr: main expression produced negative cost %v", baseUSD)
	}

	reqMult := 1.0
	if compiled.multProgram != nil {
		multOut, err := expr.Run(compiled.multProgram, env)
		if err != nil {
			return USDQuote{}, fmt.Errorf("billingexpr: evaluate multiplier expression: %w", err)
		}
		reqMult, err = toFiniteFloat64(multOut)
		if err != nil {
			return USDQuote{}, fmt.Errorf("billingexpr: multiplier expression result: %w", err)
		}
		if reqMult < 0 {
			return USDQuote{}, fmt.Errorf("billingexpr: multiplier expression produced negative value %v", reqMult)
		}
	}

	baseRat, err := ratFromFloat64(baseUSD)
	if err != nil {
		return USDQuote{}, fmt.Errorf("billingexpr: base cost conversion: %w", err)
	}
	baseRat.Mul(baseRat, bigNanoPerUSD)
	baseNanoUSD, err := roundRatToInt64(baseRat)
	if err != nil {
		return USDQuote{}, fmt.Errorf("billingexpr: base nano_usd overflow: %w", err)
	}

	return USDQuote{
		MatchedTier:       state.matchedTier,
		NormalizedVars:    normVars,
		BaseUSD:           baseUSD,
		RequestMultiplier: reqMult,
		BaseNanoUSD:       baseNanoUSD,
		CompiledASTHash:   compiled.compiledASTHash,
	}, nil
}

// PreConsumeHoldNanoUSD computes the Phase 1 ceiling hold in nano-USD:
// ceil(baseUSD * requestMultiplier * groupRatio * preConsumeMultiplier * 1e9).
func (q USDQuote) PreConsumeHoldNanoUSD(groupRatio, preConsumeMultiplier float64) (int64, error) {
	if err := validateNonNegativeFinite("group_ratio", groupRatio); err != nil {
		return 0, err
	}
	if math.IsNaN(preConsumeMultiplier) || math.IsInf(preConsumeMultiplier, 0) || preConsumeMultiplier < 1.0 {
		return 0, fmt.Errorf("billingexpr: pre_consume_multiplier must be finite and >= 1.0, got %v", preConsumeMultiplier)
	}
	totalRat, err := q.scaledNanoUSDRat(groupRatio, preConsumeMultiplier)
	if err != nil {
		return 0, err
	}
	return ceilRatToInt64(totalRat)
}

// SettleNanoUSD computes the Phase 2 rounded settlement amount in nano-USD:
// round(baseUSD * requestMultiplier * groupRatio * 1e9).
func (q USDQuote) SettleNanoUSD(groupRatio float64) (int64, error) {
	if err := validateNonNegativeFinite("group_ratio", groupRatio); err != nil {
		return 0, err
	}
	totalRat, err := q.scaledNanoUSDRat(groupRatio, 1.0)
	if err != nil {
		return 0, err
	}
	return roundRatToInt64(totalRat)
}

// Settle computes both FinalNanoUSD and CostMicros (rounded) for Phase 2 settlement.
func (q USDQuote) Settle(groupRatio, usdToCnyRate float64) (SettleResult, error) {
	finalNano, err := q.SettleNanoUSD(groupRatio)
	if err != nil {
		return SettleResult{}, err
	}
	costMicros, err := NanoUSDToCNYMicrosRound(finalNano, usdToCnyRate)
	if err != nil {
		return SettleResult{}, err
	}
	return SettleResult{
		MatchedTier:       q.MatchedTier,
		NormalizedVars:    q.NormalizedVars,
		RequestMultiplier: q.RequestMultiplier,
		BaseNanoUSD:       q.BaseNanoUSD,
		FinalNanoUSD:      finalNano,
		CostMicros:        costMicros,
		CompiledASTHash:   q.CompiledASTHash,
	}, nil
}

// PreConsumeHold computes both HoldNanoUSD and HoldMicros (ceiling) for Phase 1 pre-consume.
func (q USDQuote) PreConsumeHold(groupRatio, preConsumeMultiplier, usdToCnyRate float64) (HoldResult, error) {
	holdNano, err := q.PreConsumeHoldNanoUSD(groupRatio, preConsumeMultiplier)
	if err != nil {
		return HoldResult{}, err
	}
	holdMicros, err := NanoUSDToCNYMicrosCeil(holdNano, usdToCnyRate)
	if err != nil {
		return HoldResult{}, err
	}
	return HoldResult{
		MatchedTier:       q.MatchedTier,
		NormalizedVars:    q.NormalizedVars,
		RequestMultiplier: q.RequestMultiplier,
		BaseNanoUSD:       q.BaseNanoUSD,
		HoldNanoUSD:       holdNano,
		HoldMicros:        holdMicros,
		CompiledASTHash:   q.CompiledASTHash,
	}, nil
}

// Settle evaluates a compiled expression and settles it to nano-USD and CNY micros.
func Settle(compiled *CompiledExpr, raw RawUsage, mode ProtocolMode, evalCtx EvalContext, groupRatio, usdToCnyRate float64) (SettleResult, error) {
	quote, err := EvaluateUSD(compiled, raw, mode, evalCtx)
	if err != nil {
		return SettleResult{}, err
	}
	return quote.Settle(groupRatio, usdToCnyRate)
}

// PreConsumeHold evaluates an estimated usage and computes the ceiling hold in nano-USD and CNY micros.
func PreConsumeHold(compiled *CompiledExpr, estimated RawUsage, mode ProtocolMode, evalCtx EvalContext, groupRatio, preConsumeMultiplier, usdToCnyRate float64) (HoldResult, error) {
	quote, err := EvaluateUSD(compiled, estimated, mode, evalCtx)
	if err != nil {
		return HoldResult{}, err
	}
	return quote.PreConsumeHold(groupRatio, preConsumeMultiplier, usdToCnyRate)
}

// NanoUSDToCNYMicrosCeil converts nano-USD to CNY micros using ceiling rounding
// for Phase 1 pre-consume holds: ceil(nanoUSD * usdToCnyRate / 1000).
func NanoUSDToCNYMicrosCeil(nanoUSD int64, usdToCnyRate float64) (int64, error) {
	r, err := cnyMicrosRat(nanoUSD, usdToCnyRate)
	if err != nil {
		return 0, err
	}
	return ceilRatToInt64(r)
}

// NanoUSDToCNYMicrosRound converts nano-USD to CNY micros using half-up rounding
// for Phase 2 actual settlement: round(nanoUSD * usdToCnyRate / 1000).
func NanoUSDToCNYMicrosRound(nanoUSD int64, usdToCnyRate float64) (int64, error) {
	r, err := cnyMicrosRat(nanoUSD, usdToCnyRate)
	if err != nil {
		return 0, err
	}
	return roundRatToInt64(r)
}

func (q USDQuote) scaledNanoUSDRat(groupRatio, preConsumeMultiplier float64) (*big.Rat, error) {
	if err := validateNonNegativeFinite("base_usd", q.BaseUSD); err != nil {
		return nil, err
	}
	if err := validateNonNegativeFinite("request_multiplier", q.RequestMultiplier); err != nil {
		return nil, err
	}

	baseRat, err := ratFromFloat64(q.BaseUSD)
	if err != nil {
		return nil, err
	}
	multRat, err := ratFromFloat64(q.RequestMultiplier)
	if err != nil {
		return nil, err
	}
	groupRat, err := ratFromFloat64(groupRatio)
	if err != nil {
		return nil, err
	}
	preRat, err := ratFromFloat64(preConsumeMultiplier)
	if err != nil {
		return nil, err
	}

	out := new(big.Rat).Mul(baseRat, multRat)
	out.Mul(out, bigNanoPerUSD)
	out.Mul(out, groupRat)
	out.Mul(out, preRat)
	return out, nil
}

func cnyMicrosRat(nanoUSD int64, usdToCnyRate float64) (*big.Rat, error) {
	if nanoUSD < 0 {
		return nil, fmt.Errorf("billingexpr: nano_usd cannot be negative (%d)", nanoUSD)
	}
	if math.IsNaN(usdToCnyRate) || math.IsInf(usdToCnyRate, 0) || usdToCnyRate <= 0 {
		return nil, fmt.Errorf("billingexpr: usd_to_cny_rate must be finite and > 0, got %v", usdToCnyRate)
	}
	rateRat, err := ratFromFloat64(usdToCnyRate)
	if err != nil {
		return nil, err
	}
	out := big.NewRat(nanoUSD, NanoUSDPerCNYMicro)
	out.Mul(out, rateRat)
	return out, nil
}

func validateNonNegativeFinite(name string, v float64) error {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return fmt.Errorf("billingexpr: %s must be finite and >= 0, got %v", name, v)
	}
	return nil
}

func ratFromFloat64(v float64) (*big.Rat, error) {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil, fmt.Errorf("billingexpr: non-finite float %v", v)
	}
	if v == 0 {
		return big.NewRat(0, 1), nil
	}
	// Format with 15 significant decimal digits to eliminate binary float64
	// representation artifacts (e.g. 0.1+0.2 = 0.30000000000000004) while
	// preserving sub-nano precision across realistic billing amounts.
	s := strconv.FormatFloat(v, 'g', 15, 64)
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return nil, fmt.Errorf("billingexpr: failed to parse decimal %q", s)
	}
	return r, nil
}

func ceilRatToInt64(r *big.Rat) (int64, error) {
	q, rem := new(big.Int).QuoRem(r.Num(), r.Denom(), new(big.Int))
	if rem.Sign() > 0 {
		q.Add(q, bigOne)
	}
	if !q.IsInt64() {
		return 0, fmt.Errorf("billingexpr: integer overflow")
	}
	return q.Int64(), nil
}

func roundRatToInt64(r *big.Rat) (int64, error) {
	q, rem := new(big.Int).QuoRem(r.Num(), r.Denom(), new(big.Int))
	twiceRem := new(big.Int).Lsh(rem, 1)
	if twiceRem.Cmp(r.Denom()) >= 0 {
		q.Add(q, bigOne)
	}
	if !q.IsInt64() {
		return 0, fmt.Errorf("billingexpr: integer overflow")
	}
	return q.Int64(), nil
}
