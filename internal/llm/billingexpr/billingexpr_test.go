package billingexpr

import (
	"sync"
	"testing"
	"time"
)

func TestCompileTemplatesAndEvaluate(t *testing.T) {
	t.Run("template 1: claude exclusive tiered + 5m/1h cache", func(t *testing.T) {
		exprStr := `v1:(len > 200000 ? tier("gt_200k", p*6 + cr*0.6 + cc*7.5 + cc1h*12 + c*22.5) : tier("base", p*3 + cr*0.3 + cc*3.75 + cc1h*6 + c*15))`
		compiled, err := Compile(exprStr)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		if len(compiled.Hash()) != 64 {
			t.Fatalf("expected 64-char sha256 hash, got %q", compiled.Hash())
		}
		refs := compiled.ReferencedVars()
		if !refs.Len || !refs.P || !refs.Cr || !refs.Cc || !refs.Cc1h || !refs.C || refs.Cc12h || refs.Img {
			t.Fatalf("unexpected referenced vars: %+v", refs)
		}

		// Base tier: total len = 100k + 50k + 10k + 5k = 165k <= 200k
		// USD = 0.1*3 + 0.05*0.3 + 0.01*3.75 + 0.005*6 + 0.02*15
		//     = 0.3 + 0.015 + 0.0375 + 0.03 + 0.3 = 0.6825 USD = 682_500_000 nano_usd
		res, err := Settle(compiled, RawUsage{
			InputTokens:           100_000,
			CachedReadTokens:      50_000,
			CacheCreation5mTokens: 10_000,
			CacheCreation1hTokens: 5_000,
			OutputTokens:          20_000,
		}, ProtocolModeExclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle failed: %v", err)
		}
		if res.MatchedTier != "base" {
			t.Fatalf("expected tier base, got %q", res.MatchedTier)
		}
		if res.NormalizedVars.Len != 165_000 {
			t.Fatalf("expected len 165000, got %d", res.NormalizedVars.Len)
		}
		if res.BaseNanoUSD != 682_500_000 || res.FinalNanoUSD != 682_500_000 {
			t.Fatalf("expected 682500000 nano_usd, got base=%d final=%d", res.BaseNanoUSD, res.FinalNanoUSD)
		}
		// 682_500_000 * 7.2 / 1000 = 4_914_000 micros
		if res.CostMicros != 4_914_000 {
			t.Fatalf("expected 4914000 micros, got %d", res.CostMicros)
		}

		// High tier: total len = 150k + 60k = 210k > 200k
		// USD = 0.15*6 + 0.06*0.6 + 0.01*22.5 = 0.9 + 0.036 + 0.225 = 1.161 USD
		resHigh, err := Settle(compiled, RawUsage{
			InputTokens:      150_000,
			CachedReadTokens: 60_000,
			OutputTokens:     10_000,
		}, ProtocolModeExclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle high tier failed: %v", err)
		}
		if resHigh.MatchedTier != "gt_200k" {
			t.Fatalf("expected tier gt_200k, got %q", resHigh.MatchedTier)
		}
		if resHigh.FinalNanoUSD != 1_161_000_000 {
			t.Fatalf("expected 1161000000 nano_usd, got %d", resHigh.FinalNanoUSD)
		}
	})

	t.Run("template 2: openai inclusive cache + fast tier multiplier", func(t *testing.T) {
		exprStr := `v1:tier("default", p*2.5 + cr*0.25 + c*10) ||| (param("service_tier") == "fast" ? 2.0 : 1.0)`
		compiled, err := Compile(exprStr)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		// Inclusive: input=100k includes cached_read=40k -> p=60k (0.06M), cr=40k (0.04M), c=10k (0.01M)
		// Base USD = 0.06*2.5 + 0.04*0.25 + 0.01*10 = 0.15 + 0.01 + 0.1 = 0.26 USD
		// With fast multiplier 2.0 -> 0.52 USD = 520_000_000 nano_usd
		res, err := Settle(compiled, RawUsage{
			InputTokens:      100_000,
			CachedReadTokens: 40_000,
			OutputTokens:     10_000,
		}, ProtocolModeInclusive, EvalContext{
			RequestParams: map[string]any{"service_tier": "fast"},
		}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle failed: %v", err)
		}
		if res.MatchedTier != "default" || res.RequestMultiplier != 2.0 {
			t.Fatalf("unexpected tier/multiplier: %+v", res)
		}
		if res.BaseNanoUSD != 260_000_000 || res.FinalNanoUSD != 520_000_000 {
			t.Fatalf("expected base=260000000 final=520000000, got base=%d final=%d", res.BaseNanoUSD, res.FinalNanoUSD)
		}
	})

	t.Run("template 3a: token image model", func(t *testing.T) {
		compiled, err := Compile(`v1:tier("token_image", p*5 + img*10 + img_o*40)`)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		// Inclusive input=1000 includes img=600 -> p=400, img=600; output=2000 includes img_o=2000 -> c=0, img_o=2000
		// USD = 0.0004*5 + 0.0006*10 + 0.002*40 = 0.002 + 0.006 + 0.08 = 0.088 USD = 88_000_000 nano_usd
		res, err := Settle(compiled, RawUsage{
			InputTokens:       1_000,
			ImageInputTokens:  600,
			OutputTokens:      2_000,
			ImageOutputTokens: 2_000,
		}, ProtocolModeInclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle failed: %v", err)
		}
		if res.FinalNanoUSD != 88_000_000 {
			t.Fatalf("expected 88000000 nano_usd, got %d", res.FinalNanoUSD)
		}
	})

	t.Run("template 3b: per-image fixed model", func(t *testing.T) {
		compiled, err := Compile(`v1:tier("per_image", (param("quality") == "high" ? fixed(0.08) : fixed(0.04)) * image_count)`)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		resHigh, err := Settle(compiled, RawUsage{ImageCount: 3}, ProtocolModeInclusive, EvalContext{
			RequestParams: map[string]any{"quality": "high"},
		}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle failed: %v", err)
		}
		if resHigh.FinalNanoUSD != 240_000_000 {
			t.Fatalf("expected 240000000 nano_usd, got %d", resHigh.FinalNanoUSD)
		}

		resDefault, err := Settle(compiled, RawUsage{ImageCount: 2}, ProtocolModeInclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle default failed: %v", err)
		}
		if resDefault.FinalNanoUSD != 80_000_000 {
			t.Fatalf("expected 80000000 nano_usd, got %d", resDefault.FinalNanoUSD)
		}
	})

	t.Run("template 4: decision model", func(t *testing.T) {
		compiled, err := Compile(`v1:tier("system_one", p*0.10 + img*0.10)`)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		res, err := Settle(compiled, RawUsage{
			InputTokens:      500_000,
			ImageInputTokens: 200_000,
			OutputTokens:     0,
		}, ProtocolModeInclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle failed: %v", err)
		}
		// 0.3*0.10 + 0.2*0.10 = 0.05 USD = 50_000_000 nano_usd
		if res.FinalNanoUSD != 50_000_000 {
			t.Fatalf("expected 50000000 nano_usd, got %d", res.FinalNanoUSD)
		}
	})

	t.Run("template 5: embedding and rerank", func(t *testing.T) {
		emb, err := Compile(`v1:tier("embedding", p*0.13)`)
		if err != nil {
			t.Fatalf("Compile embedding failed: %v", err)
		}
		resEmb, err := Settle(emb, RawUsage{InputTokens: 1_000_000}, ProtocolModeInclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle embedding failed: %v", err)
		}
		if resEmb.FinalNanoUSD != 130_000_000 {
			t.Fatalf("expected 130000000 nano_usd, got %d", resEmb.FinalNanoUSD)
		}

		rerank, err := Compile(`v1:tier("rerank", p*0.05)`)
		if err != nil {
			t.Fatalf("Compile rerank failed: %v", err)
		}
		resRerank, err := Settle(rerank, RawUsage{InputTokens: 2_000_000}, ProtocolModeInclusive, EvalContext{}, 1.0, 7.2)
		if err != nil {
			t.Fatalf("Settle rerank failed: %v", err)
		}
		if resRerank.FinalNanoUSD != 100_000_000 {
			t.Fatalf("expected 100000000 nano_usd, got %d", resRerank.FinalNanoUSD)
		}
	})
}

func TestASTSafetyInvariants(t *testing.T) {
	rejected := []struct {
		name string
		expr string
	}{
		{"missing v1 prefix", `p*3 + c*15`},
		{"empty main", `v1:   `},
		{"empty multiplier", `v1:p*3 |||   `},
		{"multiple separators", `v1:p*3 ||| 1.0 ||| 2.0`},
		{"fixed times p", `v1:fixed(0.1) * p`},
		{"p times fixed", `v1:p * fixed(0.1)`},
		{"fixed times grouped tokens", `v1:(fixed(0.08) + 0.02) * (p + c)`},
		{"conditional fixed times c", `v1:(param("q") == "high" ? fixed(0.08) : fixed(0.04)) * c`},
		{"tier wrapped fixed times cr", `v1:tier("x", fixed(0.05)) * cr`},
		{"max fixed times len", `v1:max(fixed(0.05), 0.01) * len`},
		{"fixed divided by p", `v1:fixed(0.1) / p`},
		{"token inside fixed arg", `v1:fixed(0.1 * p)`},
		{"token condition inside fixed arg", `v1:fixed(len > 100 ? 0.1 : 0.05)`},
		{"fixed in multiplier", `v1:p*3 ||| fixed(0.1)`},
		{"variable aliasing let", `v1:let x = p; fixed(0.1) * x`},
		{"disallowed builtin now", `v1:now().Hour() * p`},
		{"disallowed builtin fromJSON", `v1:fromJSON("1") + p`},
		{"disallowed $env", `v1:$env["p"]`},
		{"disallowed predicate", `v1:all([1, 2], # > 0) ? 1 : 0`},
		{"unknown variable", `v1:unknown_var * 3`},
		{"non-numeric return", `v1:"hello"`},
		{"direct internal ctx", `v1:__billing_ctx__ != nil ? 1 : 0`},
	}

	for _, tc := range rejected {
		t.Run("reject_"+tc.name, func(t *testing.T) {
			if _, err := Compile(tc.expr); err == nil {
				t.Fatalf("expected Compile(%q) to fail, but it succeeded", tc.expr)
			}
		})
	}

	allowed := []struct {
		name string
		expr string
	}{
		{"fixed standalone", `v1:fixed(0.05)`},
		{"fixed added to tokens", `v1:p*3 + c*15 + fixed(0.01)`},
		{"fixed times image_count", `v1:fixed(0.04) * image_count`},
		{"fixed with len tier times image_count", `v1:(len > 200000 ? fixed(0.08) : fixed(0.04)) * image_count`},
		{"fixed with request multiplier", `v1:fixed(0.05) ||| (param("fast") == "true" ? 2.0 : 1.0)`},
		{"math builtins", `v1:max(fixed(0.01), min(ceil(p*10), floor(c*20)) + abs(-0.5))`},
	}

	for _, tc := range allowed {
		t.Run("allow_"+tc.name, func(t *testing.T) {
			if _, err := Compile(tc.expr); err != nil {
				t.Fatalf("expected Compile(%q) to succeed, got error: %v", tc.expr, err)
			}
		})
	}
}

func TestNormalizationInclusiveVsExclusive(t *testing.T) {
	t.Run("inclusive unreferenced cache stays in p and unreferenced img_o stays in c", func(t *testing.T) {
		compiled, err := Compile(`v1:p*2 + c*10`)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		norm, err := Normalize(RawUsage{
			InputTokens:       1_000,
			CachedReadTokens:  400,
			ImageInputTokens:  300,
			OutputTokens:      500,
			ImageOutputTokens: 200,
		}, ProtocolModeInclusive, compiled.ReferencedVars())
		if err != nil {
			t.Fatalf("Normalize failed: %v", err)
		}
		if norm.Len != 1_000 {
			t.Fatalf("expected len=1000, got %d", norm.Len)
		}
		if norm.P != 0.001 || norm.Cr != 0 || norm.Img != 0 {
			t.Fatalf("expected p=0.001 cr=0 img=0, got p=%v cr=%v img=%v", norm.P, norm.Cr, norm.Img)
		}
		if norm.C != 0.0005 || norm.ImgO != 0 {
			t.Fatalf("expected c=0.0005 img_o=0, got c=%v img_o=%v", norm.C, norm.ImgO)
		}
	})

	t.Run("inclusive floor at zero when sub-items exceed total", func(t *testing.T) {
		compiled, err := Compile(`v1:p*2 + cr*0.2 + img*5 + c*10 + img_o*20`)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		norm, err := Normalize(RawUsage{
			InputTokens:       500,
			CachedReadTokens:  400,
			ImageInputTokens:  300,
			OutputTokens:      100,
			ImageOutputTokens: 200,
		}, ProtocolModeInclusive, compiled.ReferencedVars())
		if err != nil {
			t.Fatalf("Normalize failed: %v", err)
		}
		if norm.P != 0 || norm.C != 0 {
			t.Fatalf("expected p=0 c=0, got p=%v c=%v", norm.P, norm.C)
		}
		if norm.Cr != 0.0004 || norm.Img != 0.0003 || norm.ImgO != 0.0002 {
			t.Fatalf("unexpected sub-items: %+v", norm)
		}
	})

	t.Run("exclusive folds unreferenced cache fields back into p", func(t *testing.T) {
		// Only cr and cc referenced; cc1h is NOT referenced!
		compiled, err := Compile(`v1:p*3 + cr*0.3 + cc*3.75 + c*15`)
		if err != nil {
			t.Fatalf("Compile failed: %v", err)
		}
		norm, err := Normalize(RawUsage{
			InputTokens:           1_000,
			CachedReadTokens:      400,
			CacheCreation5mTokens: 200,
			CacheCreation1hTokens: 300,
			OutputTokens:          100,
		}, ProtocolModeExclusive, compiled.ReferencedVars())
		if err != nil {
			t.Fatalf("Normalize failed: %v", err)
		}
		if norm.Len != 1_900 {
			t.Fatalf("expected len=1900, got %d", norm.Len)
		}
		// p should be 1000 + 300 (unreferenced cc1h) = 1300 -> 0.0013
		if norm.P != 0.0013 || norm.Cr != 0.0004 || norm.Cc != 0.0002 || norm.Cc1h != 0 {
			t.Fatalf("unexpected exclusive normalized vars: %+v", norm)
		}
	})

	t.Run("protocol mode mapping is fail-closed", func(t *testing.T) {
		for _, p := range []string{"openai", "responses", "gemini", "interactions", "typesafe"} {
			m, err := ProtocolModeForProtocol(p)
			if err != nil || m != ProtocolModeInclusive {
				t.Fatalf("protocol %q: got (%q, %v)", p, m, err)
			}
		}
		m, err := ProtocolModeForProtocol("anthropic")
		if err != nil || m != ProtocolModeExclusive {
			t.Fatalf("protocol anthropic: got (%q, %v)", m, err)
		}
		if _, err := ProtocolModeForProtocol("ollama"); err == nil {
			t.Fatalf("expected unknown protocol to fail")
		}
	})
}

func TestEvalContextFunctionsAndTimezone(t *testing.T) {
	// 2026-12-07 16:30:00 UTC == 2026-12-08 00:30:00 Asia/Shanghai (Tuesday = 2)
	utcTime := time.Date(2026, 12, 7, 16, 30, 0, 0, time.UTC)

	compiled, err := Compile(`v1:tier("ctx", p*1) ||| (
		param("generation_config.image_config.size") == "2K" &&
		param("items.0.tier") == "pro" &&
		param("a\\.b") == 1 &&
		has(header("X-Client-Tags"), "vip") &&
		hour() == 0 &&
		minute() == 30 &&
		day() == 8 &&
		month() == 12 &&
		weekday() == 2 &&
		hour("UTC") == 16 &&
		day("UTC") == 7 ? 0.5 : 1.0
	)`)
	if err != nil {
		t.Fatalf("Compile failed: %v", err)
	}

	res, err := Settle(compiled, RawUsage{InputTokens: 1_000_000}, ProtocolModeInclusive, EvalContext{
		RequestParams: map[string]any{
			"generation_config": map[string]any{
				"image_config": map[string]any{"size": "2K"},
			},
			"items": []any{
				map[string]any{"tier": "pro"},
			},
			"a.b": 1,
		},
		Headers: map[string]string{
			"x-client-tags": "web,vip,beta",
		},
		Now: utcTime,
	}, 1.0, 7.2)
	if err != nil {
		t.Fatalf("Settle failed: %v", err)
	}
	if res.RequestMultiplier != 0.5 || res.FinalNanoUSD != 500_000_000 {
		t.Fatalf("expected multiplier 0.5 and 500000000 nano_usd, got %+v", res)
	}

	// Missing param / header should safely evaluate false branch without error.
	resFallback, err := Settle(compiled, RawUsage{InputTokens: 1_000_000}, ProtocolModeInclusive, EvalContext{
		Now: utcTime,
	}, 1.0, 7.2)
	if err != nil {
		t.Fatalf("Settle missing ctx failed: %v", err)
	}
	if resFallback.RequestMultiplier != 1.0 || resFallback.FinalNanoUSD != 1_000_000_000 {
		t.Fatalf("expected multiplier 1.0 and 1000000000 nano_usd, got %+v", resFallback)
	}
}

func TestHoldSettleRoundingAndMicrosConversion(t *testing.T) {
	compiled, err := Compile(`v1:tier("base", p*3 + c*15) ||| (param("fast") == true ? 1.5 : 1.0)`)
	if err != nil {
		t.Fatalf("Compile failed: %v", err)
	}

	// 100 input, 10 output -> BaseUSD = 0.0003 + 0.00015 = 0.00045 USD = 450_000 nano_usd
	// With fast=true (1.5x) and groupRatio=1.0 -> 675_000 nano_usd
	// PreConsumeMultiplier = 1.1 -> 675_000 * 1.1 = 742_500 nano_usd
	hold, err := PreConsumeHold(compiled, RawUsage{
		InputTokens:  100,
		OutputTokens: 10,
	}, ProtocolModeInclusive, EvalContext{
		RequestParams: map[string]any{"fast": true},
	}, 1.0, 1.1, 7.2)
	if err != nil {
		t.Fatalf("PreConsumeHold failed: %v", err)
	}
	if hold.HoldNanoUSD != 742_500 {
		t.Fatalf("expected hold 742500 nano_usd, got %d", hold.HoldNanoUSD)
	}
	// 742_500 * 7.2 / 1000 = 5346.0 exact -> must NOT ceil to 5347!
	if hold.HoldMicros != 5_346 {
		t.Fatalf("expected hold 5346 micros, got %d", hold.HoldMicros)
	}

	// Fractional ceiling vs half-up rounding check:
	// 101 nano_usd * 7.2 / 1000 = 0.7272 -> ceil = 1, round = 1
	// 600 nano_usd * 7.2 / 1000 = 4.32 -> ceil = 5, round = 4
	// 625 nano_usd * 7.2 / 1000 = 4.50 -> ceil = 5, round = 5
	c1, err := NanoUSDToCNYMicrosCeil(600, 7.2)
	if err != nil || c1 != 5 {
		t.Fatalf("expected ceil(4.32)=5, got %d (err=%v)", c1, err)
	}
	r1, err := NanoUSDToCNYMicrosRound(600, 7.2)
	if err != nil || r1 != 4 {
		t.Fatalf("expected round(4.32)=4, got %d (err=%v)", r1, err)
	}
	rHalf, err := NanoUSDToCNYMicrosRound(625, 7.2)
	if err != nil || rHalf != 5 {
		t.Fatalf("expected round(4.50)=5, got %d (err=%v)", rHalf, err)
	}

	// Exact decimal float artifact test: 0.07 USD * 1.0 group ratio -> 70_000_000 (not 70_000_001)
	fixedCompiled, err := Compile(`v1:fixed(0.07)`)
	if err != nil {
		t.Fatalf("Compile fixed failed: %v", err)
	}
	fixedHold, err := PreConsumeHold(fixedCompiled, RawUsage{}, ProtocolModeInclusive, EvalContext{}, 1.0, 1.0, 7.2)
	if err != nil {
		t.Fatalf("PreConsumeHold fixed failed: %v", err)
	}
	if fixedHold.HoldNanoUSD != 70_000_000 || fixedHold.HoldMicros != 504_000 {
		t.Fatalf("expected 70000000 nano_usd and 504000 micros, got %+v", fixedHold)
	}

	// Validation guards
	if _, err := NanoUSDToCNYMicrosRound(-1, 7.2); err == nil {
		t.Fatalf("expected negative nanoUSD error")
	}
	if _, err := NanoUSDToCNYMicrosRound(100, 0); err == nil {
		t.Fatalf("expected zero usdToCnyRate error")
	}
	if _, err := fixedHold.toQuote().PreConsumeHoldNanoUSD(1.0, 0.9); err == nil {
		t.Fatalf("expected preConsumeMultiplier < 1 error")
	}
}

func (h HoldResult) toQuote() USDQuote {
	return USDQuote{
		MatchedTier:       h.MatchedTier,
		NormalizedVars:    h.NormalizedVars,
		BaseUSD:           float64(h.BaseNanoUSD) / float64(NanoUSDPerUSD),
		RequestMultiplier: h.RequestMultiplier,
		BaseNanoUSD:       h.BaseNanoUSD,
		CompiledASTHash:   h.CompiledASTHash,
	}
}

func TestCompiledASTHashDeterministicAndConcurrentEval(t *testing.T) {
	c1, err := Compile(`  v1:tier("a", p*3 + c*15)   |||  (param("fast") == "yes" ? 2.0 : 1.0) `)
	if err != nil {
		t.Fatalf("Compile 1 failed: %v", err)
	}
	c2, err := Compile(`v1:tier("a", p*3 + c*15) ||| (param("fast") == "yes" ? 2.0 : 1.0)`)
	if err != nil {
		t.Fatalf("Compile 2 failed: %v", err)
	}
	if c1.Hash() != c2.Hash() {
		t.Fatalf("expected identical AST hash for whitespace variations, got %s vs %s", c1.Hash(), c2.Hash())
	}

	var wg sync.WaitGroup
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			fast := "no"
			expected := int64(3_000_000_000)
			if idx%2 == 0 {
				fast = "yes"
				expected = 6_000_000_000
			}
			res, err := Settle(c1, RawUsage{InputTokens: 1_000_000}, ProtocolModeInclusive, EvalContext{
				RequestParams: map[string]any{"fast": fast},
			}, 1.0, 7.2)
			if err != nil {
				t.Errorf("concurrent Settle failed: %v", err)
				return
			}
			if res.FinalNanoUSD != expected || res.MatchedTier != "a" {
				t.Errorf("unexpected concurrent result: %+v (want %d)", res, expected)
			}
		}(i)
	}
	wg.Wait()
}
