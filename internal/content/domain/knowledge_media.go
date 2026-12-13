package domain

import (
	"InkLore/internal/platform/scope"
	"fmt"
	"sort"
	"strings"
	"time"
)

const (
	MediaKindCover             = "cover"
	MediaKindIllustration      = "illustration"
	MediaKindCharacterPortrait = "character_portrait"
	MediaKindSceneArt          = "scene_art"

	KnowledgeCategoryStyleBible = "style_bible"
	KnowledgeCategoryResearch   = "research"
	KnowledgeCategoryWorldDoc   = "world_doc"
	KnowledgeCategoryGlossary   = "glossary"
	KnowledgeCategoryWebNote    = "web_note"

	defaultChunkMaxRunes     = 700
	defaultChunkOverlapRunes = 100
	rrfConstant              = 60
	pinnedRRFBoost           = 0.02
)

type MediaAsset struct {
	ID          string     `json:"id"`
	TenantID    string     `json:"tenant_id"`
	OwnerUserID string     `json:"owner_user_id"`
	NovelID     string     `json:"novel_id"`
	ChapterID   *string    `json:"chapter_id"`
	EntityID    *string    `json:"entity_id"`
	Kind        string     `json:"kind"`
	FileID      string     `json:"file_id"`
	Prompt      string     `json:"prompt"`
	Caption     string     `json:"caption"`
	ModelUsed   string     `json:"model_used"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	DeletedAt   *time.Time `json:"deleted_at"`
}

type CreateMediaAsset struct {
	NovelID   string  `json:"novel_id"`
	ChapterID *string `json:"chapter_id"`
	EntityID  *string `json:"entity_id"`
	Kind      string  `json:"kind"`
	FileID    string  `json:"file_id"`
	Prompt    string  `json:"prompt"`
	Caption   string  `json:"caption"`
	ModelUsed string  `json:"model_used"`
}

type MediaAssetPage struct {
	Items []MediaAsset `json:"items"`
}

type KnowledgeDoc struct {
	ID          string     `json:"id"`
	TenantID    string     `json:"tenant_id"`
	OwnerUserID string     `json:"owner_user_id"`
	NovelID     *string    `json:"novel_id"`
	Category    string     `json:"category"`
	Title       string     `json:"title"`
	Content     string     `json:"content"`
	SourceURL   string     `json:"source_url"`
	FileID      *string    `json:"file_id"`
	Tags        []string   `json:"tags" gorm:"-"`
	Pinned      bool       `json:"pinned"`
	Revision    int64      `json:"revision"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	DeletedAt   *time.Time `json:"deleted_at"`
}

type KnowledgeChunk struct {
	ID         string    `json:"id"`
	TenantID   string    `json:"tenant_id"`
	DocID      string    `json:"doc_id"`
	NovelID    *string   `json:"novel_id"`
	ChunkIndex int       `json:"chunk_index"`
	Content    string    `json:"content"`
	Embedding  []float32 `json:"embedding,omitempty"`
}

type CreateKnowledgeDoc struct {
	NovelID   *string  `json:"novel_id"`
	Category  string   `json:"category"`
	Title     string   `json:"title"`
	Content   string   `json:"content"`
	SourceURL string   `json:"source_url"`
	FileID    *string  `json:"file_id"`
	Tags      []string `json:"tags"`
	Pinned    bool     `json:"pinned"`
}

type UpdateKnowledgeDoc struct {
	ExpectedRevision int64    `json:"expected_revision"`
	Category         string   `json:"category"`
	Title            string   `json:"title"`
	Content          string   `json:"content"`
	SourceURL        string   `json:"source_url"`
	Tags             []string `json:"tags"`
	Pinned           bool     `json:"pinned"`
}

type KnowledgeDocPage struct {
	Items      []KnowledgeDoc `json:"items"`
	HasMore    bool           `json:"has_more"`
	NextCursor *string        `json:"next_cursor"`
}

// KnowledgeScope constrains a delegated operation. An empty scope allows
// only global documents. OnlyNovel excludes globals before retrieval.
type KnowledgeScope struct {
	NovelID   *string
	OnlyNovel bool
}

type KnowledgeSearchRequest struct {
	OnlyNovel  bool    `json:"-"`
	NovelID    *string `json:"novel_id"`
	Query      string  `json:"query"`
	Category   string  `json:"category"`
	PinnedOnly bool    `json:"pinned_only"`
	Limit      int     `json:"limit"`
}

type KnowledgeSearchHit struct {
	Revision   int64   `json:"-"`
	DocID      string  `json:"doc_id"`
	NovelID    *string `json:"novel_id"`
	Category   string  `json:"category"`
	Title      string  `json:"title"`
	Pinned     bool    `json:"pinned"`
	ChunkIndex int     `json:"chunk_index"`
	Snippet    string  `json:"snippet"`
	Score      float64 `json:"score"`
	Source     string  `json:"source"`
}

type KnowledgeSearchResult struct {
	Query string               `json:"query"`
	Mode  string               `json:"mode"`
	Hits  []KnowledgeSearchHit `json:"hits"`
}

func ValidateMediaKind(kind string) error {
	switch kind {
	case MediaKindCover, MediaKindIllustration, MediaKindCharacterPortrait, MediaKindSceneArt:
		return nil
	default:
		return Invalid()
	}
}

func ValidateCreateMediaAsset(r CreateMediaAsset) error {
	if !scope.ValidID(r.NovelID) || !scope.ValidID(r.FileID) {
		return Invalid()
	}
	if r.ChapterID != nil && !scope.ValidID(*r.ChapterID) {
		return Invalid()
	}
	if r.EntityID != nil && !scope.ValidID(*r.EntityID) {
		return Invalid()
	}
	if err := ValidateMediaKind(r.Kind); err != nil {
		return err
	}
	if !Text(r.Prompt, 0, 4000) || !Text(r.Caption, 0, 500) || !Text(r.ModelUsed, 0, 120) {
		return Invalid()
	}
	return nil
}

func ValidateKnowledgeCategory(category string) error {
	switch category {
	case KnowledgeCategoryStyleBible, KnowledgeCategoryResearch, KnowledgeCategoryWorldDoc, KnowledgeCategoryGlossary, KnowledgeCategoryWebNote:
		return nil
	default:
		return Invalid()
	}
}

func NormalizeKnowledgeTags(tags []string) []string {
	if len(tags) == 0 {
		return []string{}
	}
	seen := make(map[string]bool, len(tags))
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		tag := strings.TrimSpace(raw)
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
		if len(out) >= 20 {
			break
		}
	}
	return out
}

func ValidateKnowledgeDoc(category, title, content, sourceURL string, tags []string) error {
	if err := ValidateKnowledgeCategory(category); err != nil {
		return err
	}
	if !Text(strings.TrimSpace(title), 1, 200) {
		return Invalid()
	}
	if !Text(content, 0, 200000) {
		return Invalid()
	}
	if !Text(strings.TrimSpace(sourceURL), 0, 2000) {
		return Invalid()
	}
	if len(tags) > 20 {
		return Invalid()
	}
	for _, tag := range tags {
		if !Text(strings.TrimSpace(tag), 1, 40) {
			return Invalid()
		}
	}
	return nil
}

// SplitKnowledgeChunks splits text into paragraph/sentence-friendly rune chunks with overlap.
func SplitKnowledgeChunks(content string, maxRunes, overlapRunes int) []string {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	normalized = strings.TrimSpace(normalized)
	if normalized == "" {
		return nil
	}
	if maxRunes <= 0 {
		maxRunes = defaultChunkMaxRunes
		if overlapRunes <= 0 {
			overlapRunes = defaultChunkOverlapRunes
		}
	} else if overlapRunes < 0 {
		overlapRunes = defaultChunkOverlapRunes
	}
	if overlapRunes >= maxRunes {
		overlapRunes = maxRunes / 4
	}

	runes := []rune(normalized)
	if len(runes) <= maxRunes {
		return []string{normalized}
	}

	var chunks []string
	start := 0
	for start < len(runes) {
		for start < len(runes) && WhiteSpace(runes[start]) {
			start++
		}
		if start >= len(runes) {
			break
		}

		end := start + maxRunes
		if end >= len(runes) {
			tail := strings.TrimSpace(string(runes[start:]))
			if tail != "" {
				chunks = append(chunks, tail)
			}
			break
		}

		cut := findChunkBoundary(runes, start, end)
		piece := strings.TrimSpace(string(runes[start:cut]))
		if piece != "" {
			chunks = append(chunks, piece)
		}

		nextStart := cut - overlapRunes
		if nextStart <= start {
			if cut > start && overlapRunes == 0 {
				nextStart = cut
			} else {
				nextStart = start + 1
			}
		}
		start = nextStart
	}

	return chunks
}

func findChunkBoundary(runes []rune, start, end int) int {
	minCut := start + (end-start)/2
	paraCut := -1
	lineCut := -1
	sentenceCut := -1
	spaceCut := -1

	for i := end; i > minCut; i-- {
		r := runes[i-1]
		if paraCut == -1 && r == '\n' && i-2 >= start && runes[i-2] == '\n' {
			paraCut = i
			break
		}
		if lineCut == -1 && r == '\n' {
			lineCut = i
		}
		if sentenceCut == -1 && isSentenceBreak(r) {
			sentenceCut = i
		}
		if spaceCut == -1 && (r == ' ' || r == '\t') {
			spaceCut = i
		}
	}

	switch {
	case paraCut != -1:
		return paraCut
	case lineCut != -1:
		return lineCut
	case sentenceCut != -1:
		return sentenceCut
	case spaceCut != -1:
		return spaceCut
	default:
		return end
	}
}

func isSentenceBreak(r rune) bool {
	switch r {
	case '。', '！', '？', '；', '.', '!', '?', ';':
		return true
	default:
		return false
	}
}

// FuseKnowledgeHits merges vector and lexical search hits using Reciprocal Rank Fusion and pinned boost.
func FuseKnowledgeHits(vectorHits, lexicalHits []KnowledgeSearchHit, limit int) []KnowledgeSearchHit {
	type entry struct {
		hit    KnowledgeSearchHit
		hasVec bool
		hasLex bool
	}

	merged := make(map[string]*entry, len(vectorHits)+len(lexicalHits))
	addList := func(hits []KnowledgeSearchHit, isVec bool) {
		for idx, h := range hits {
			key := hitDedupKey(h)
			rank := idx + 1
			rrf := 1.0 / float64(rrfConstant+rank)
			cur, exists := merged[key]
			if !exists {
				copyHit := h
				copyHit.Score = rrf
				if copyHit.Pinned {
					copyHit.Score += pinnedRRFBoost
				}
				merged[key] = &entry{
					hit:    copyHit,
					hasVec: isVec,
					hasLex: !isVec,
				}
				continue
			}
			cur.hit.Score += rrf
			if h.Pinned && !cur.hit.Pinned {
				cur.hit.Pinned = true
				cur.hit.Score += pinnedRRFBoost
			}
			if cur.hit.Snippet == "" && h.Snippet != "" {
				cur.hit.Snippet = h.Snippet
			}
			if isVec {
				cur.hasVec = true
			} else {
				cur.hasLex = true
			}
		}
	}

	addList(vectorHits, true)
	addList(lexicalHits, false)

	out := make([]KnowledgeSearchHit, 0, len(merged))
	for _, item := range merged {
		switch {
		case item.hasVec && item.hasLex:
			item.hit.Source = "hybrid"
		case item.hasVec:
			item.hit.Source = "vector"
		default:
			item.hit.Source = "lexical"
		}
		out = append(out, item.hit)
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		if out[i].Pinned != out[j].Pinned {
			return out[i].Pinned
		}
		if out[i].DocID != out[j].DocID {
			return out[i].DocID < out[j].DocID
		}
		return out[i].ChunkIndex < out[j].ChunkIndex
	})

	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

func hitDedupKey(h KnowledgeSearchHit) string {
	if h.ChunkIndex >= 0 {
		return fmt.Sprintf("%s#%d", h.DocID, h.ChunkIndex)
	}
	return fmt.Sprintf("%s@%s", h.DocID, h.Snippet)
}
