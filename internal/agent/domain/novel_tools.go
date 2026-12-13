package domain

import (
	"context"
	"encoding/json"
)

// NovelToolScope binds novel workspace tool execution to the authorized tenant, author, novel, and run.
type NovelToolScope struct {
	TenantID       string
	OwnerUserID    string
	OwnerSessionID string
	NovelID        string
	RunID          string
	NodeID         string
	ExecutionKey   string
	SourceBindings []AgentContextSource
}

// NovelWorkspacePort exposes authorized read/write operations over a novel's project meta,
// chapters, outline, worldview, knowledge base, and AI visual media generation.
type NovelWorkspacePort interface {
	NovelProject(ctx context.Context, sc NovelToolScope, args json.RawMessage) (map[string]any, error)
	NovelChapters(ctx context.Context, sc NovelToolScope, args json.RawMessage) (map[string]any, error)
	NovelChapterDelete(ctx context.Context, sc NovelToolScope, chapterID, reason string) (map[string]any, error)
	NovelOutline(ctx context.Context, sc NovelToolScope, args json.RawMessage) (map[string]any, error)
	NovelWorldview(ctx context.Context, sc NovelToolScope, args json.RawMessage) (map[string]any, error)
	NovelKnowledge(ctx context.Context, sc NovelToolScope, args json.RawMessage) (map[string]any, error)
	NovelGenerateImage(ctx context.Context, sc NovelToolScope, args json.RawMessage) (map[string]any, error)
}
