package domain

import (
	"strings"
	"testing"
)

func TestSplitKnowledgeChunks(t *testing.T) {
	if got := SplitKnowledgeChunks("   \n ", 700, 100); len(got) != 0 {
		t.Fatalf("expected empty chunks for blank text, got %v", got)
	}
	if got := SplitKnowledgeChunks("唐代科举分为常科与制科。", 700, 100); len(got) != 1 {
		t.Fatalf("expected single chunk for short text, got %d", len(got))
	}

	para := strings.Repeat("长安城坊市分明，东市百工汇聚，西市胡商云集。", 25)
	longText := para + "\n\n" + para
	chunks := SplitKnowledgeChunks(longText, 300, 60)
	if len(chunks) < 2 {
		t.Fatalf("expected multiple overlapping chunks, got %d", len(chunks))
	}
	for i, c := range chunks {
		if strings.TrimSpace(c) == "" {
			t.Fatalf("chunk %d is blank", i)
		}
	}
}

func TestFuseKnowledgeHits_PinnedBoostAndDedup(t *testing.T) {
	vec := []KnowledgeSearchHit{
		{DocID: "d1", ChunkIndex: 0, Title: "Doc 1", Snippet: "s1", Pinned: false},
		{DocID: "d2", ChunkIndex: 0, Title: "Doc 2", Snippet: "s2", Pinned: true},
	}
	lex := []KnowledgeSearchHit{
		{DocID: "d2", ChunkIndex: 0, Title: "Doc 2", Snippet: "s2", Pinned: true},
		{DocID: "d3", ChunkIndex: 1, Title: "Doc 3", Snippet: "s3", Pinned: false},
	}
	fused := FuseKnowledgeHits(vec, lex, 5)
	if len(fused) != 3 {
		t.Fatalf("expected 3 deduplicated hits, got %d", len(fused))
	}
	if fused[0].DocID != "d2" || fused[0].Source != "hybrid" {
		t.Fatalf("expected d2 (pinned + in both lists) first with source=hybrid, got %+v", fused[0])
	}
}

func TestValidateKnowledgeAndMediaEnums(t *testing.T) {
	if err := ValidateMediaKind(MediaKindCover); err != nil {
		t.Fatalf("expected cover valid: %v", err)
	}
	if err := ValidateMediaKind("unknown"); err == nil {
		t.Fatal("expected invalid media kind to fail")
	}
	if err := ValidateKnowledgeDoc(KnowledgeCategoryStyleBible, "文风圣经", "禁止套话", "", []string{"文风"}); err != nil {
		t.Fatalf("expected valid knowledge doc: %v", err)
	}
	if err := ValidateKnowledgeDoc("bad_cat", "title", "content", "", nil); err == nil {
		t.Fatal("expected invalid knowledge category to fail")
	}
}
