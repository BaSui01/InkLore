package http

import "testing"

func TestBuildPreferenceProposalsDetectsEditsAndRejectionReason(t *testing.T) {
	props := buildPreferenceProposals(learnPreferencesInput{
		OriginalText:    stringsRepeatTest("环境描写非常冗长并且有很多解释性旁白。", 12),
		EditedText:      "他拔出剑，目光冰冷。“走。”",
		RejectionReason: "减少废话旁白",
	})
	if len(props) < 2 {
		t.Fatalf("expected at least 2 preference proposals, got %+v", props)
	}
	for _, p := range props {
		if p.Category != "style_bible" {
			t.Fatalf("expected style_bible category compatible with knowledge docs, got %q", p.Category)
		}
		if p.Title == "" || p.Content == "" {
			t.Fatalf("expected non-empty title and content: %+v", p)
		}
	}
}

func stringsRepeatTest(s string, count int) string {
	out := ""
	for i := 0; i < count; i++ {
		out += s
	}
	return out
}
