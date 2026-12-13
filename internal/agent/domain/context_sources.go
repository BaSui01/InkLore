package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"

	"InkLore/internal/platform/scope"
)

func ContentDigest(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

// ToolContextSources extracts version evidence only from known, validated
// workspace outputs. External text must never grant a write binding.
func ToolContextSources(toolKey, resultText string) []AgentContextSource {
	var domain string
	var objects map[string]string
	switch toolKey {
	case "novel_knowledge":
		domain = "content"
		objects = map[string]string{"doc": "knowledge_doc", "docs": "knowledge_metadata", "hits": "knowledge_chunk"}
	case "novel_chapters":
		domain = "content"
		objects = map[string]string{"chapter": "chapter", "chapters": "chapter", "hits": "chapter_excerpt"}
	case "novel_project":
		domain = "content"
		objects = map[string]string{"novel": "novel", "volume": "volume", "volumes": "volume"}
	case "novel_worldview":
		domain = "worldview"
		objects = map[string]string{"entities": "entity", "entity": "entity", "relations": "relation", "relation": "relation", "facts": "fact"}
	case "novel_outline":
		domain = "outline"
		objects = map[string]string{"node": "node", "nodes": "node", "beat": "beat", "beats": "beat", "scene": "scene", "scenes": "scene", "clue": "clue", "clues": "clue"}
	default:
		return nil
	}
	var result map[string]json.RawMessage
	if json.Unmarshal([]byte(resultText), &result) != nil || string(result["ok"]) != "true" {
		return nil
	}
	var sources []AgentContextSource
	keys := make([]string, 0, len(objects))
	for key := range objects {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	for _, key := range keys {
		raw := result[key]
		kind := objects[key]
		if len(raw) == 0 || kind == "" {
			continue
		}
		items := []json.RawMessage{raw}
		if raw[0] == '[' && json.Unmarshal(raw, &items) != nil {
			continue
		}
		for _, item := range items {
			var ref struct {
				ID              string `json:"id"`
				DocID           string `json:"doc_id"`
				ChapterID       string `json:"chapter_id"`
				ChapterRevision int64  `json:"chapter_revision"`
				Revision        int64  `json:"revision"`
				ChunkIndex      *int   `json:"chunk_index"`
				Hash            string `json:"content_hash"`
				Snippet         string `json:"snippet"`
				Truncated       bool   `json:"truncated"`
			}
			if json.Unmarshal(item, &ref) != nil {
				continue
			}
			if key == "hits" {
				ref.ID = ref.DocID
				if toolKey == "novel_chapters" {
					ref.ID = ref.ChapterID
					ref.Revision = ref.ChapterRevision
				}
			}
			if !scope.ValidID(ref.ID) || ref.Revision < 1 {
				continue
			}
			if ref.Hash == "" {
				ref.Hash = ContentDigest(string(item))
				if ref.Snippet != "" {
					ref.Hash = ContentDigest(ref.Snippet)
				}
			}
			disposition := DispositionIncluded
			if ref.Truncated {
				disposition = DispositionCompressed
			}
			sources = append(sources, AgentContextSource{
				SourceDomain: domain, SourceType: kind, SourceID: ref.ID, SourceRevision: ref.Revision,
				ContentHash: ref.Hash, ChunkIndex: ref.ChunkIndex, MemoryKind: MemoryKindToolObservation,
				Estimated: true, TokenCount: EstimateTokenCount(string(item)), Disposition: disposition,
			})
		}
	}
	return sources
}
