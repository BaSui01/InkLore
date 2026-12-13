package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
)

func TestCompileRuleAndNewMatcher(t *testing.T) {
	t.Parallel()

	rules := []Rule{
		{ID: "r1", Kind: RuleKindSensitiveLiteral, Expression: "禁词", Enabled: true},
		{ID: "r2", Kind: RuleKindAIPhrase, Expression: "内心深处", Weight: 15, Enabled: true},
		{ID: "r3", Kind: RuleKindAIPattern, Expression: `总而言之[，,]`, Weight: 20, Enabled: true},
		{ID: "r4", Kind: RuleKindAIPattern, Expression: `[invalid`, Enabled: false}, // disabled skipped
	}
	matcher, err := NewMatcher(rules)
	if err != nil {
		t.Fatalf("NewMatcher valid rules: %v", err)
	}
	if len(matcher.literalRules) != 2 || len(matcher.patternRules) != 1 {
		t.Fatalf("unexpected compiled counts: literals=%d patterns=%d", len(matcher.literalRules), len(matcher.patternRules))
	}

	invalidCases := []struct {
		name string
		rule Rule
	}{
		{"empty_literal", Rule{ID: "x", Kind: RuleKindSensitiveLiteral, Expression: "", Enabled: true}},
		{"too_long_literal", Rule{ID: "x", Kind: RuleKindAIPhrase, Expression: strings.Repeat("字", 65), Enabled: true}},
		{"bad_regex", Rule{ID: "x", Kind: RuleKindAIPattern, Expression: "(unclosed", Enabled: true}},
		{"unknown_kind", Rule{ID: "x", Kind: "unknown", Expression: "abc", Enabled: true}},
	}
	for _, tc := range invalidCases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if _, err := CompileRule(tc.rule); !errors.Is(err, ErrInvalidRule) {
				t.Fatalf("expected ErrInvalidRule, got %v", err)
			}
		})
	}

	manyPatterns := make([]Rule, MaxPatterns+1)
	for i := range manyPatterns {
		manyPatterns[i] = Rule{ID: "p", Kind: RuleKindAIPattern, Expression: "a", Enabled: true}
	}
	if _, err := NewMatcher(manyPatterns); !errors.Is(err, ErrRuleLimitExceeded) {
		t.Fatalf("expected ErrRuleLimitExceeded for >MaxPatterns, got %v", err)
	}
}

func TestMatcherRuneOffsetsOverlapsAndLimits(t *testing.T) {
	t.Parallel()

	rules := []Rule{
		{ID: "b-lit", Kind: RuleKindSensitiveLiteral, Expression: "哈哈", Enabled: true},
		{ID: "a-dup", Kind: RuleKindAIPhrase, Expression: "中文", Weight: 10, Enabled: true},
		{ID: "c-re", Kind: RuleKindAIPattern, Expression: `总而言之[，,]`, Weight: 20, Enabled: true},
	}
	m, err := NewMatcher(rules)
	if err != nil {
		t.Fatalf("NewMatcher: %v", err)
	}

	text := "中文哈哈哈，总而言之，继续"
	matches, totalRunes, err := m.Match(text)
	if err != nil {
		t.Fatalf("Match: %v", err)
	}
	textRunes := []rune(text)
	if totalRunes != len(textRunes) {
		t.Fatalf("totalRunes=%d want %d", totalRunes, len(textRunes))
	}
	// Expect: [0,2) "中文", [2,4) "哈哈", [3,5) "哈哈", [6,11) "总而言之，"
	if len(matches) != 4 {
		t.Fatalf("expected 4 matches, got %d (%#v)", len(matches), matches)
	}
	for _, match := range matches {
		got := string(textRunes[match.StartOffset:match.EndOffset])
		if got != match.Rule.Expression && !strings.HasPrefix(got, "总而言之") {
			t.Fatalf("rune slice mismatch for rule %s: got %q", match.Rule.ID, got)
		}
	}
	if matches[1].StartOffset != 2 || matches[2].StartOffset != 3 {
		t.Fatalf("overlapping matches should advance by rune offset: %#v", matches)
	}

	oversized := strings.Repeat("a", MaxTextRunes+1)
	if _, _, err := m.Match(oversized); !errors.Is(err, ErrTextTooLarge) {
		t.Fatalf("expected ErrTextTooLarge, got %v", err)
	}
}

func TestValidateAndApplyPatchesUTF8(t *testing.T) {
	t.Parallel()

	src := "甲乙丙丁戊己"
	// Pass unsorted valid patches; ApplyPatches must sort and verify rune bounds cleanly.
	patches := []Patch{
		{StartOffset: 4, EndOffset: 6, OldText: "戊己", NewText: "庚辛壬"},
		{StartOffset: 1, EndOffset: 3, OldText: "乙丙", NewText: "X"},
	}
	cand, sum, err := ApplyPatches(src, patches)
	if err != nil {
		t.Fatalf("ApplyPatches: %v", err)
	}
	if cand != "甲X丁庚辛壬" {
		t.Fatalf("unexpected candidate text %q", cand)
	}
	wantSum := sha256.Sum256([]byte(cand))
	if sum != hex.EncodeToString(wantSum[:]) {
		t.Fatalf("candidate hash mismatch: %q", sum)
	}

	if _, err := ValidatePatches(src, []Patch{{StartOffset: 0, EndOffset: 2, OldText: "不对"}}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("old_text mismatch should return ErrInvalidPatch, got %v", err)
	}
	if _, err := ValidatePatches(src, []Patch{
		{StartOffset: 0, EndOffset: 3, OldText: "甲乙丙"},
		{StartOffset: 2, EndOffset: 4, OldText: "丙丁"},
	}); !errors.Is(err, ErrOverlappingPatch) {
		t.Fatalf("overlapping patches should return ErrOverlappingPatch, got %v", err)
	}
	tooMany := make([]Patch, 101)
	if _, err := ValidatePatches(src, tooMany); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf(">100 patches should return ErrInvalidPatch, got %v", err)
	}
}

func TestScoreAndChecksumDeterminism(t *testing.T) {
	t.Parallel()

	matches := []RawMatch{
		{Rule: Rule{ID: "sens", Kind: RuleKindSensitiveLiteral, Weight: 100}},
		{Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 20}},
		{Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 20}},
		{Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 20}},
		{Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 20}}, // 4th hit capped at 3
		{Rule: Rule{ID: "ai2", Kind: RuleKindAIPattern, Weight: 0}}, // <=0 weight defaults to 10
	}
	// weighted = 3*20 + 1*10 = 70; denom = max(100, 100) = 100 -> score = 70
	if got := CalculateAIFlavorScore(matches, 50); got != 70 {
		t.Fatalf("CalculateAIFlavorScore = %d, want 70", got)
	}
	if got := CalculateAIFlavorScore([]RawMatch{{Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 50}}, {Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 50}}, {Rule: Rule{ID: "ai1", Kind: RuleKindAIPhrase, Weight: 50}}}, 100); got != 100 {
		t.Fatalf("expected score capped at 100, got %d", got)
	}

	r1 := Rule{ID: "1", Kind: RuleKindAIPhrase, Expression: "a", Enabled: true}
	r2 := Rule{ID: "2", Kind: RuleKindSensitiveLiteral, Expression: "b", Enabled: false}
	if c1, c2 := CalculateRuleSetChecksum([]Rule{r1, r2}), CalculateRuleSetChecksum([]Rule{r2, r1}); c1 != c2 || len(c1) != 64 {
		t.Fatalf("checksum not deterministic: %q vs %q", c1, c2)
	}
}
