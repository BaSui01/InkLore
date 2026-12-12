package billingexpr

import (
	"fmt"

	"github.com/expr-lang/expr/ast"
)

const billingCtxIdent = "__billing_ctx__"

var tokenVariables = map[string]struct{}{
	"len":    {},
	"p":      {},
	"cr":     {},
	"cc":     {},
	"cc1h":   {},
	"cc12h":  {},
	"img":    {},
	"img_cr": {},
	"ai":     {},
	"c":      {},
	"img_o":  {},
	"ao":     {},
}

var contextAwareFunctions = map[string]struct{}{
	"tier":    {},
	"param":   {},
	"header":  {},
	"hour":    {},
	"minute":  {},
	"weekday": {},
	"month":   {},
	"day":     {},
}

type astScanResult struct {
	refs        ReferencedVars
	hasFixed    bool
	hasTokenVar bool
}

type astIntrospectVisitor struct {
	refs ReferencedVars
	err  error
}

func (v *astIntrospectVisitor) Visit(node *ast.Node) {
	if v.err != nil || node == nil || *node == nil {
		return
	}
	switch n := (*node).(type) {
	case *ast.VariableDeclaratorNode:
		v.err = fmt.Errorf("billingexpr: variable declarations are not allowed")
	case *ast.PredicateNode:
		v.err = fmt.Errorf("billingexpr: predicate expressions are not allowed")
	case *ast.PointerNode:
		v.err = fmt.Errorf("billingexpr: pointer expressions are not allowed")
	case *ast.IdentifierNode:
		switch n.Value {
		case "$env":
			v.err = fmt.Errorf("billingexpr: $env is not allowed")
		case "len":
			v.refs.Len = true
		case "p":
			v.refs.P = true
		case "cr":
			v.refs.Cr = true
		case "cc":
			v.refs.Cc = true
		case "cc1h":
			v.refs.Cc1h = true
		case "cc12h":
			v.refs.Cc12h = true
		case "img":
			v.refs.Img = true
		case "img_cr":
			v.refs.ImgCr = true
		case "ai":
			v.refs.Ai = true
		case "c":
			v.refs.C = true
		case "img_o":
			v.refs.ImgO = true
		case "ao":
			v.refs.Ao = true
		case "image_count":
			v.refs.ImageCount = true
		}
	}
}

func inspectAST(root ast.Node, allowFixed bool) (astScanResult, error) {
	if root == nil {
		return astScanResult{}, fmt.Errorf("billingexpr: empty AST")
	}

	visitor := &astIntrospectVisitor{}
	rootCopy := root
	ast.Walk(&rootCopy, visitor)
	if visitor.err != nil {
		return astScanResult{}, visitor.err
	}

	hasFixed, hasTokenVar, err := checkFixedInvariant(root, allowFixed, false)
	if err != nil {
		return astScanResult{}, err
	}

	return astScanResult{
		refs:        visitor.refs,
		hasFixed:    hasFixed,
		hasTokenVar: hasTokenVar,
	}, nil
}

// checkFixedInvariant recursively tracks (hasFixed, hasTokenVar) for each subtree
// and enforces that fixed(...) is never multiplied, divided, or parameterized by
// any token variable.
func checkFixedInvariant(node ast.Node, allowFixed bool, insideFixedArg bool) (bool, bool, error) {
	if node == nil {
		return false, false, nil
	}

	switch n := node.(type) {
	case *ast.NilNode, *ast.IntegerNode, *ast.FloatNode, *ast.BoolNode, *ast.StringNode, *ast.BytesNode, *ast.ConstantNode:
		return false, false, nil

	case *ast.IdentifierNode:
		if n.Value == billingCtxIdent {
			return false, false, fmt.Errorf("billingexpr: internal context identifier is not allowed directly")
		}
		_, isToken := tokenVariables[n.Value]
		return false, isToken, nil

	case *ast.UnaryNode:
		return checkFixedInvariant(n.Node, allowFixed, insideFixedArg)

	case *ast.ChainNode:
		return checkFixedInvariant(n.Node, allowFixed, insideFixedArg)

	case *ast.BinaryNode:
		lFixed, lToken, err := checkFixedInvariant(n.Left, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		rFixed, rToken, err := checkFixedInvariant(n.Right, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		switch n.Operator {
		case "*", "/", "**", "^":
			if (lFixed && rToken) || (rFixed && lToken) {
				return false, false, fmt.Errorf("billingexpr: fixed() cannot be multiplied or divided by token variables")
			}
		}
		return lFixed || rFixed, lToken || rToken, nil

	case *ast.ConditionalNode:
		cFixed, cToken, err := checkFixedInvariant(n.Cond, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		e1Fixed, e1Token, err := checkFixedInvariant(n.Exp1, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		e2Fixed, e2Token, err := checkFixedInvariant(n.Exp2, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		// Inside fixed(...), even a token-dependent condition is forbidden.
		// Outside fixed(...), a condition like (len > 200000 ? fixed(0.08) : fixed(0.04))
		// selects a fixed rate without multiplying fixed() by token counts.
		if insideFixedArg {
			return cFixed || e1Fixed || e2Fixed, cToken || e1Token || e2Token, nil
		}
		return e1Fixed || e2Fixed, e1Token || e2Token, nil

	case *ast.CallNode:
		fnIdent, ok := n.Callee.(*ast.IdentifierNode)
		if !ok {
			return false, false, fmt.Errorf("billingexpr: only direct function calls are allowed")
		}
		fnName := fnIdent.Value

		argStart := 0
		if _, hasCtx := contextAwareFunctions[fnName]; hasCtx {
			if len(n.Arguments) == 0 {
				return false, false, fmt.Errorf("billingexpr: missing injected context for %s", fnName)
			}
			ctxArg, ok := n.Arguments[0].(*ast.IdentifierNode)
			if !ok || ctxArg.Value != billingCtxIdent {
				return false, false, fmt.Errorf("billingexpr: invalid context argument for %s", fnName)
			}
			argStart = 1
		}

		if fnName == "fixed" {
			if !allowFixed {
				return false, false, fmt.Errorf("billingexpr: fixed() is not allowed in multiplier expression")
			}
			if len(n.Arguments) != 1 {
				return false, false, fmt.Errorf("billingexpr: fixed() expects 1 argument")
			}
			_, argToken, err := checkFixedInvariant(n.Arguments[0], allowFixed, true)
			if err != nil {
				return false, false, err
			}
			if argToken {
				return false, false, fmt.Errorf("billingexpr: fixed() argument cannot reference token variables")
			}
			return true, false, nil
		}

		if fnName == "tier" {
			if len(n.Arguments) != 3 {
				return false, false, fmt.Errorf("billingexpr: tier() expects 2 arguments")
			}
			nameFixed, nameToken, err := checkFixedInvariant(n.Arguments[1], allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			costFixed, costToken, err := checkFixedInvariant(n.Arguments[2], allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			return nameFixed || costFixed, nameToken || costToken, nil
		}

		var anyFixed, anyToken bool
		for i := argStart; i < len(n.Arguments); i++ {
			f, t, err := checkFixedInvariant(n.Arguments[i], allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			anyFixed = anyFixed || f
			anyToken = anyToken || t
		}
		return anyFixed, anyToken, nil

	case *ast.BuiltinNode:
		var anyFixed, anyToken bool
		for _, arg := range n.Arguments {
			f, t, err := checkFixedInvariant(arg, allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			anyFixed = anyFixed || f
			anyToken = anyToken || t
		}
		return anyFixed, anyToken, nil

	case *ast.MemberNode:
		nFixed, nToken, err := checkFixedInvariant(n.Node, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		pFixed, pToken, err := checkFixedInvariant(n.Property, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		return nFixed || pFixed, nToken || pToken, nil

	case *ast.SliceNode:
		nFixed, nToken, err := checkFixedInvariant(n.Node, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		fFixed, fToken, err := checkFixedInvariant(n.From, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		tFixed, tToken, err := checkFixedInvariant(n.To, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		return nFixed || fFixed || tFixed, nToken || fToken || tToken, nil

	case *ast.ArrayNode:
		var anyFixed, anyToken bool
		for _, elem := range n.Nodes {
			f, t, err := checkFixedInvariant(elem, allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			anyFixed = anyFixed || f
			anyToken = anyToken || t
		}
		return anyFixed, anyToken, nil

	case *ast.MapNode:
		var anyFixed, anyToken bool
		for _, pair := range n.Pairs {
			f, t, err := checkFixedInvariant(pair, allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			anyFixed = anyFixed || f
			anyToken = anyToken || t
		}
		return anyFixed, anyToken, nil

	case *ast.PairNode:
		kFixed, kToken, err := checkFixedInvariant(n.Key, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		vFixed, vToken, err := checkFixedInvariant(n.Value, allowFixed, insideFixedArg)
		if err != nil {
			return false, false, err
		}
		return kFixed || vFixed, kToken || vToken, nil

	case *ast.SequenceNode:
		var anyFixed, anyToken bool
		for _, sub := range n.Nodes {
			f, t, err := checkFixedInvariant(sub, allowFixed, insideFixedArg)
			if err != nil {
				return false, false, err
			}
			anyFixed = anyFixed || f
			anyToken = anyToken || t
		}
		return anyFixed, anyToken, nil

	default:
		return false, false, fmt.Errorf("billingexpr: unsupported AST node %T", node)
	}
}

func mergeReferencedVars(a, b ReferencedVars) ReferencedVars {
	return ReferencedVars{
		Len:        a.Len || b.Len,
		P:          a.P || b.P,
		Cr:         a.Cr || b.Cr,
		Cc:         a.Cc || b.Cc,
		Cc1h:       a.Cc1h || b.Cc1h,
		Cc12h:      a.Cc12h || b.Cc12h,
		Img:        a.Img || b.Img,
		ImgCr:      a.ImgCr || b.ImgCr,
		Ai:         a.Ai || b.Ai,
		C:          a.C || b.C,
		ImgO:       a.ImgO || b.ImgO,
		Ao:         a.Ao || b.Ao,
		ImageCount: a.ImageCount || b.ImageCount,
	}
}
