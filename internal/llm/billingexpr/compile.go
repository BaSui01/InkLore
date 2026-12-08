package billingexpr

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"InkLore/internal/platform/timeutil"

	"github.com/expr-lang/expr"
	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/vm"
)

const maxExprNodes uint = 1024

type evalStateKey struct{}

type evalState struct {
	ctx         EvalContext
	matchedTier string
}

type evalEnv struct {
	BillingCtx context.Context `expr:"__billing_ctx__"`
	Len        int64           `expr:"len"`
	P          float64         `expr:"p"`
	Cr         float64         `expr:"cr"`
	Cc         float64         `expr:"cc"`
	Cc1h       float64         `expr:"cc1h"`
	Cc12h      float64         `expr:"cc12h"`
	Img        float64         `expr:"img"`
	ImgCr      float64         `expr:"img_cr"`
	Ai         float64         `expr:"ai"`
	C          float64         `expr:"c"`
	ImgO       float64         `expr:"img_o"`
	Ao         float64         `expr:"ao"`
	ImageCount int64           `expr:"image_count"`
}

func newEvalEnv(ctx context.Context, vars NormalizedVars) evalEnv {
	return evalEnv{
		BillingCtx: ctx,
		Len:        vars.Len,
		P:          vars.P,
		Cr:         vars.Cr,
		Cc:         vars.Cc,
		Cc1h:       vars.Cc1h,
		Cc12h:      vars.Cc12h,
		Img:        vars.Img,
		ImgCr:      vars.ImgCr,
		Ai:         vars.Ai,
		C:          vars.C,
		ImgO:       vars.ImgO,
		Ao:         vars.Ao,
		ImageCount: vars.ImageCount,
	}
}

// Compile parses, type-checks, AST-validates, and compiles a v1 billing expression.
// Format: "v1:<mainExpr> [||| <multiplierExpr>]".
func Compile(source string) (*CompiledExpr, error) {
	trimmed := strings.TrimSpace(source)
	if !strings.HasPrefix(trimmed, "v1:") {
		return nil, fmt.Errorf("billingexpr: expression must start with v1:")
	}

	body := strings.TrimPrefix(trimmed, "v1:")
	parts := strings.Split(body, "|||")
	if len(parts) > 2 {
		return nil, fmt.Errorf("billingexpr: expression may contain at most one ||| multiplier separator")
	}

	mainSource := strings.TrimSpace(parts[0])
	if mainSource == "" {
		return nil, fmt.Errorf("billingexpr: main expression cannot be empty")
	}
	if strings.Contains(mainSource, billingCtxIdent) {
		return nil, fmt.Errorf("billingexpr: reserved identifier %s is not allowed", billingCtxIdent)
	}

	var multSource string
	hasMult := len(parts) == 2
	if hasMult {
		multSource = strings.TrimSpace(parts[1])
		if multSource == "" {
			return nil, fmt.Errorf("billingexpr: multiplier expression after ||| cannot be empty")
		}
		if strings.Contains(multSource, billingCtxIdent) {
			return nil, fmt.Errorf("billingexpr: reserved identifier %s is not allowed", billingCtxIdent)
		}
	}

	opts := compileOptions()
	mainProg, err := expr.Compile(mainSource, opts...)
	if err != nil {
		return nil, fmt.Errorf("billingexpr: compile main expression: %w", err)
	}

	mainScan, err := inspectAST(mainProg.Node(), true)
	if err != nil {
		return nil, err
	}

	refs := mainScan.refs
	var multProg *vm.Program
	if hasMult {
		multProg, err = expr.Compile(multSource, opts...)
		if err != nil {
			return nil, fmt.Errorf("billingexpr: compile multiplier expression: %w", err)
		}
		multScan, err := inspectAST(multProg.Node(), false)
		if err != nil {
			return nil, err
		}
		refs = mergeReferencedVars(refs, multScan.refs)
	}

	normSource := "v1:" + mainSource
	if hasMult {
		normSource += " ||| " + multSource
	}

	hash := computeCompiledASTHash(normSource, mainProg.Node(), multProg)

	return &CompiledExpr{
		source:          normSource,
		mainSource:      mainSource,
		multSource:      multSource,
		mainProgram:     mainProg,
		multProgram:     multProg,
		referencedVars:  refs,
		compiledASTHash: hash,
	}, nil
}

func computeCompiledASTHash(normSource string, mainNode ast.Node, multProg *vm.Program) string {
	h := sha256.New()
	_, _ = h.Write([]byte(normSource))
	_, _ = h.Write([]byte("\nMAIN_AST:\n"))
	_, _ = h.Write([]byte(ast.Dump(mainNode)))
	if multProg != nil {
		_, _ = h.Write([]byte("\nMULT_AST:\n"))
		_, _ = h.Write([]byte(ast.Dump(multProg.Node())))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func compileOptions() []expr.Option {
	return []expr.Option{
		expr.Env(evalEnv{}),
		expr.AsFloat64(),
		expr.DisableAllBuiltins(),
		expr.DisableBuiltin("$env"),
		expr.EnableBuiltin("max"),
		expr.EnableBuiltin("min"),
		expr.EnableBuiltin("abs"),
		expr.EnableBuiltin("ceil"),
		expr.EnableBuiltin("floor"),
		expr.MaxNodes(maxExprNodes),
		expr.Function("tier", fnTier,
			new(func(context.Context, string, float64) float64),
			new(func(context.Context, string, int64) float64),
			new(func(context.Context, string, int) float64),
		),
		expr.Function("fixed", fnFixed,
			new(func(float64) float64),
			new(func(int64) float64),
			new(func(int) float64),
		),
		expr.Function("param", fnParam,
			new(func(context.Context, string) any),
		),
		expr.Function("header", fnHeader,
			new(func(context.Context, string) string),
		),
		expr.Function("has", fnHas,
			new(func(any, string) bool),
		),
		expr.Function("hour", timeFieldFn("hour", func(t time.Time) int { return t.Hour() }),
			new(func(context.Context, ...string) int),
		),
		expr.Function("minute", timeFieldFn("minute", func(t time.Time) int { return t.Minute() }),
			new(func(context.Context, ...string) int),
		),
		expr.Function("weekday", timeFieldFn("weekday", func(t time.Time) int { return int(t.Weekday()) }),
			new(func(context.Context, ...string) int),
		),
		expr.Function("month", timeFieldFn("month", func(t time.Time) int { return int(t.Month()) }),
			new(func(context.Context, ...string) int),
		),
		expr.Function("day", timeFieldFn("day", func(t time.Time) int { return t.Day() }),
			new(func(context.Context, ...string) int),
		),
		expr.WithContext(billingCtxIdent),
	}
}

func extractEvalState(arg any) (*evalState, error) {
	ctx, ok := arg.(context.Context)
	if !ok || ctx == nil {
		return nil, fmt.Errorf("billingexpr: missing evaluation context")
	}
	state, ok := ctx.Value(evalStateKey{}).(*evalState)
	if !ok || state == nil {
		return nil, fmt.Errorf("billingexpr: missing evaluation state")
	}
	return state, nil
}

func fnTier(args ...any) (any, error) {
	if len(args) != 3 {
		return nil, fmt.Errorf("tier: expected 2 arguments, got %d", len(args)-1)
	}
	state, err := extractEvalState(args[0])
	if err != nil {
		return nil, err
	}
	name, ok := args[1].(string)
	if !ok {
		return nil, fmt.Errorf("tier: name must be string, got %T", args[1])
	}
	cost, err := toFiniteFloat64(args[2])
	if err != nil {
		return nil, fmt.Errorf("tier: invalid cost: %w", err)
	}
	if cost < 0 {
		return nil, fmt.Errorf("tier: negative cost %v is not allowed", cost)
	}
	state.matchedTier = name
	return cost, nil
}

func fnFixed(args ...any) (any, error) {
	if len(args) != 1 {
		return nil, fmt.Errorf("fixed: expected 1 argument, got %d", len(args))
	}
	amount, err := toFiniteFloat64(args[0])
	if err != nil {
		return nil, fmt.Errorf("fixed: invalid amount: %w", err)
	}
	if amount < 0 {
		return nil, fmt.Errorf("fixed: negative amount %v is not allowed", amount)
	}
	return amount, nil
}

func fnParam(args ...any) (any, error) {
	if len(args) != 2 {
		return nil, fmt.Errorf("param: expected 1 argument, got %d", len(args)-1)
	}
	state, err := extractEvalState(args[0])
	if err != nil {
		return nil, err
	}
	path, ok := args[1].(string)
	if !ok {
		return nil, fmt.Errorf("param: path must be string, got %T", args[1])
	}
	return lookupParamPath(state.ctx.RequestParams, path), nil
}

func fnHeader(args ...any) (any, error) {
	if len(args) != 2 {
		return nil, fmt.Errorf("header: expected 1 argument, got %d", len(args)-1)
	}
	state, err := extractEvalState(args[0])
	if err != nil {
		return nil, err
	}
	key, ok := args[1].(string)
	if !ok {
		return nil, fmt.Errorf("header: key must be string, got %T", args[1])
	}
	if len(state.ctx.Headers) == 0 || key == "" {
		return "", nil
	}
	if val, exists := state.ctx.Headers[key]; exists {
		return val, nil
	}
	for k, v := range state.ctx.Headers {
		if strings.EqualFold(k, key) {
			return v, nil
		}
	}
	return "", nil
}

func fnHas(args ...any) (any, error) {
	if len(args) != 2 {
		return nil, fmt.Errorf("has: expected 2 arguments, got %d", len(args))
	}
	sub, ok := args[1].(string)
	if !ok {
		return nil, fmt.Errorf("has: second argument must be string, got %T", args[1])
	}
	if args[0] == nil {
		return false, nil
	}
	switch v := args[0].(type) {
	case string:
		return strings.Contains(v, sub), nil
	case []string:
		return slices.Contains(v, sub), nil
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s == sub {
				return true, nil
			}
		}
		return false, nil
	default:
		return nil, fmt.Errorf("has: unsupported first argument type %T", args[0])
	}
}

func timeFieldFn(name string, extract func(time.Time) int) func(args ...any) (any, error) {
	return func(args ...any) (any, error) {
		if len(args) < 1 || len(args) > 2 {
			return nil, fmt.Errorf("%s: expected 0 or 1 timezone argument, got %d", name, len(args)-1)
		}
		state, err := extractEvalState(args[0])
		if err != nil {
			return nil, err
		}
		loc := timeutil.BeijingLocation()
		if len(args) == 2 {
			tzName, ok := args[1].(string)
			if !ok {
				return nil, fmt.Errorf("%s: timezone must be string, got %T", name, args[1])
			}
			tzName = strings.TrimSpace(tzName)
			if tzName != "" && tzName != "Asia/Shanghai" {
				loaded, err := time.LoadLocation(tzName)
				if err != nil {
					return nil, fmt.Errorf("%s: invalid timezone %q: %w", name, tzName, err)
				}
				loc = loaded
			}
		}
		now := state.ctx.Now
		if now.IsZero() {
			now = timeutil.Now()
		}
		return extract(now.In(loc)), nil
	}
}

// lookupParamPath resolves a gjson-style dot path against nested maps and slices.
// Escaped dots (\.) are treated as literal key characters.
func lookupParamPath(root map[string]any, path string) any {
	if len(root) == 0 || path == "" {
		return nil
	}
	segments := splitDotPath(path)
	var cur any = root
	for _, seg := range segments {
		switch node := cur.(type) {
		case map[string]any:
			next, ok := node[seg]
			if !ok {
				return nil
			}
			cur = next
		case []any:
			idx, err := strconv.Atoi(seg)
			if err != nil || idx < 0 || idx >= len(node) {
				return nil
			}
			cur = node[idx]
		case []string:
			idx, err := strconv.Atoi(seg)
			if err != nil || idx < 0 || idx >= len(node) {
				return nil
			}
			cur = node[idx]
		case []map[string]any:
			idx, err := strconv.Atoi(seg)
			if err != nil || idx < 0 || idx >= len(node) {
				return nil
			}
			cur = node[idx]
		default:
			return nil
		}
	}
	return cur
}

func splitDotPath(path string) []string {
	var segments []string
	var buf strings.Builder
	escaped := false
	for i := 0; i < len(path); i++ {
		ch := path[i]
		if escaped {
			buf.WriteByte(ch)
			escaped = false
			continue
		}
		if ch == '\\' {
			escaped = true
			continue
		}
		if ch == '.' {
			segments = append(segments, buf.String())
			buf.Reset()
			continue
		}
		buf.WriteByte(ch)
	}
	if escaped {
		buf.WriteByte('\\')
	}
	segments = append(segments, buf.String())
	return segments
}

func toFiniteFloat64(v any) (float64, error) {
	var f float64
	switch n := v.(type) {
	case float64:
		f = n
	case float32:
		f = float64(n)
	case int:
		f = float64(n)
	case int64:
		f = float64(n)
	case int32:
		f = float64(n)
	case uint:
		f = float64(n)
	case uint64:
		f = float64(n)
	default:
		return 0, fmt.Errorf("expected numeric value, got %T", v)
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, fmt.Errorf("non-finite numeric value %v", f)
	}
	return f, nil
}
