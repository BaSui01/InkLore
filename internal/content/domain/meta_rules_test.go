package domain

import "testing"

func TestNormalizeTags(t *testing.T) {
	got := NormalizeTags([]string{" 架空历史 ", "", "权谋", "架空历史", "群像"})
	if len(got) != 3 || got[0] != "架空历史" || got[1] != "权谋" || got[2] != "群像" {
		t.Fatalf("unexpected tags: %v", got)
	}
	if empty := NormalizeTags(nil); empty == nil || len(empty) != 0 {
		t.Fatalf("expected empty non-nil slice, got %v", empty)
	}
}

func TestValidateNovelExtras(t *testing.T) {
	validID := "11111111-1111-4111-8111-111111111111"
	if err := ValidateNovelExtras("一句高概念卖点", []string{"权谋", "历史"}, "冷峻写实", "第三人称限知", "男频", "唐风夜雨长街", &validID); err != nil {
		t.Fatalf("expected valid novel extras, got %v", err)
	}
	badID := "not-a-uuid"
	if err := ValidateNovelExtras("", nil, "", "", "", "", &badID); err == nil {
		t.Fatal("expected invalid cover_file_id to fail")
	}
	tooManyTags := make([]string, 21)
	for i := range tooManyTags {
		tooManyTags[i] = "t"
	}
	if err := ValidateNovelExtras("", tooManyTags, "", "", "", "", nil); err == nil {
		t.Fatal("expected >20 tags to fail")
	}
}

func TestValidateChapterExtras(t *testing.T) {
	if err := ValidateChapterExtras("章节大纲", "本章摘要", "贞观三年·秋"); err != nil {
		t.Fatalf("expected valid chapter extras, got %v", err)
	}
	long := make([]rune, 121)
	for i := range long {
		long[i] = 'a'
	}
	if err := ValidateChapterExtras("", "", string(long)); err == nil {
		t.Fatal("expected >120 story_time runes to fail")
	}
}
