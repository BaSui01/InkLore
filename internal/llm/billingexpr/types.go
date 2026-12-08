package billingexpr

import (
	"time"

	"github.com/expr-lang/expr/vm"
)

// NanoUSDPerUSD is the fixed-point scale factor for 1 USD in nano-USD (1e9).
const NanoUSDPerUSD = int64(1_000_000_000)

// TokensPerMillion is the unit divisor for $/1M-token pricing literals (1e6).
const TokensPerMillion = 1_000_000.0

// NanoUSDPerCNYMicro is the base divisor converting nano-USD * usd_to_cny_rate to CNY micros (1e3).
const NanoUSDPerCNYMicro = int64(1_000)

// ProtocolMode identifies whether upstream prompt/input token counts include or
// exclude cached and multimodal sub-counts.
type ProtocolMode string

const (
	// ProtocolModeInclusive applies to OpenAI, OpenAI Responses, and Gemini,
	// where reported input/prompt tokens already include cached and multimodal sub-items.
	ProtocolModeInclusive ProtocolMode = "inclusive"

	// ProtocolModeExclusive applies to Anthropic Claude, where input_tokens
	// excludes cache_read_input_tokens and cache_creation_input_tokens.
	ProtocolModeExclusive ProtocolMode = "exclusive"
)

// RawUsage holds raw token and image counts reported by an upstream provider or
// estimated prior to execution.
type RawUsage struct {
	InputTokens            int64 `json:"input_tokens"`
	OutputTokens           int64 `json:"output_tokens"`
	CachedReadTokens       int64 `json:"cached_read_tokens"`
	CacheCreation5mTokens  int64 `json:"cache_creation_5m_tokens"`
	CacheCreation1hTokens  int64 `json:"cache_creation_1h_tokens"`
	CacheCreation12hTokens int64 `json:"cache_creation_12h_tokens"`
	ReasoningTokens        int64 `json:"reasoning_tokens"`
	ImageInputTokens       int64 `json:"image_input_tokens"`
	ImageCachedReadTokens  int64 `json:"image_cached_read_tokens"`
	AudioInputTokens       int64 `json:"audio_input_tokens"`
	ImageOutputTokens      int64 `json:"image_output_tokens"`
	AudioOutputTokens      int64 `json:"audio_output_tokens"`
	ImageCount             int64 `json:"image_count"`
}

// NormalizedVars holds the normalized variables exposed to billing expressions.
// Token counts (P..Ao) are scaled to millions of tokens so $/1M rate literals
// evaluate directly in USD; Len and ImageCount remain raw counts.
type NormalizedVars struct {
	Len        int64   `expr:"len" json:"len"`
	P          float64 `expr:"p" json:"p"`
	Cr         float64 `expr:"cr" json:"cr"`
	Cc         float64 `expr:"cc" json:"cc"`
	Cc1h       float64 `expr:"cc1h" json:"cc1h"`
	Cc12h      float64 `expr:"cc12h" json:"cc12h"`
	Img        float64 `expr:"img" json:"img"`
	ImgCr      float64 `expr:"img_cr" json:"img_cr"`
	Ai         float64 `expr:"ai" json:"ai"`
	C          float64 `expr:"c" json:"c"`
	ImgO       float64 `expr:"img_o" json:"img_o"`
	Ao         float64 `expr:"ao" json:"ao"`
	ImageCount int64   `expr:"image_count" json:"image_count"`
}

// ReferencedVars records which variables are explicitly referenced in a compiled
// expression's AST so cross-protocol normalization neither double-counts nor drops tokens.
type ReferencedVars struct {
	Len        bool `json:"len,omitempty"`
	P          bool `json:"p,omitempty"`
	Cr         bool `json:"cr,omitempty"`
	Cc         bool `json:"cc,omitempty"`
	Cc1h       bool `json:"cc1h,omitempty"`
	Cc12h      bool `json:"cc12h,omitempty"`
	Img        bool `json:"img,omitempty"`
	ImgCr      bool `json:"img_cr,omitempty"`
	Ai         bool `json:"ai,omitempty"`
	C          bool `json:"c,omitempty"`
	ImgO       bool `json:"img_o,omitempty"`
	Ao         bool `json:"ao,omitempty"`
	ImageCount bool `json:"image_count,omitempty"`
}

// EvalContext supplies request-scoped parameters, headers, and timestamp to
// pure expression functions during evaluation.
type EvalContext struct {
	RequestParams map[string]any
	Headers       map[string]string
	Now           time.Time
}

// CompiledExpr is an immutable, concurrency-safe compiled billing expression.
type CompiledExpr struct {
	source          string
	mainSource      string
	multSource      string
	mainProgram     *vm.Program
	multProgram     *vm.Program
	referencedVars  ReferencedVars
	compiledASTHash string
}

// Source returns the normalized v1 expression source string.
func (c *CompiledExpr) Source() string {
	if c == nil {
		return ""
	}
	return c.source
}

// Hash returns the deterministic SHA-256 hex digest of the normalized source and AST.
func (c *CompiledExpr) Hash() string {
	if c == nil {
		return ""
	}
	return c.compiledASTHash
}

// ReferencedVars returns the variables referenced in the compiled AST.
func (c *CompiledExpr) ReferencedVars() ReferencedVars {
	if c == nil {
		return ReferencedVars{}
	}
	return c.referencedVars
}

// HasMultiplier reports whether the compiled expression includes a ||| multiplier clause.
func (c *CompiledExpr) HasMultiplier() bool {
	return c != nil && c.multProgram != nil
}

// USDQuote captures the pre-group-ratio evaluation output in USD and nano-USD.
type USDQuote struct {
	MatchedTier       string         `json:"matched_tier"`
	NormalizedVars    NormalizedVars `json:"normalized_vars"`
	BaseUSD           float64        `json:"base_usd"`
	RequestMultiplier float64        `json:"request_multiplier"`
	BaseNanoUSD       int64          `json:"base_nano_usd"`
	CompiledASTHash   string         `json:"compiled_ast_hash"`
}

// SettleResult captures the full settlement output including group ratio and CNY conversion.
type SettleResult struct {
	MatchedTier       string         `json:"matched_tier"`
	NormalizedVars    NormalizedVars `json:"normalized_vars"`
	RequestMultiplier float64        `json:"request_multiplier"`
	BaseNanoUSD       int64          `json:"base_nano_usd"`
	FinalNanoUSD      int64          `json:"final_nano_usd"`
	CostMicros        int64          `json:"cost_micros"`
	CompiledASTHash   string         `json:"compiled_ast_hash"`
}

// HoldResult captures the Phase 1 pre-consume hold amounts in both nano-USD and CNY micros.
type HoldResult struct {
	MatchedTier       string         `json:"matched_tier"`
	NormalizedVars    NormalizedVars `json:"normalized_vars"`
	RequestMultiplier float64        `json:"request_multiplier"`
	BaseNanoUSD       int64          `json:"base_nano_usd"`
	HoldNanoUSD       int64          `json:"hold_nano_usd"`
	HoldMicros        int64          `json:"hold_micros"`
	CompiledASTHash   string         `json:"compiled_ast_hash"`
}
