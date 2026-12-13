package application

import (
	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"context"
	"encoding/json"
	"unicode/utf8"
)

// A page is a read of an already-authorized result, never a replay of the tool.
const pageTool = "read_tool_result"
const pageSchema = `{"type":"object","properties":{"ref":{"type":"string","format":"uuid"},"offset":{"type":"integer","minimum":0}},"required":["ref","offset"],"additionalProperties":false}`

func resultPage(ref, text string, start, limit int) (string, error) {
	runes := []rune(text)
	if start < 0 || start >= len(runes) {
		return "", d.ErrToolArgumentsInvalid
	}
	for {
		end := min(len(runes), start+limit)
		page := map[string]any{"ref": ref, "offset": start, "total_chars": len(runes), "content": string(runes[start:end]), "sha256": d.ContentDigest(text)}
		if end < len(runes) {
			page["next_offset"] = end
		}
		raw, err := json.Marshal(page)
		if err != nil {
			return "", err
		}
		if utf8.RuneCount(raw) <= maxSingleToolObservationRunes && utf8.RuneCount(raw) <= limit+384 {
			return string(raw), nil
		}
		limit = limit * 3 / 4
		if limit < 1 {
			return "", d.ErrToolArgumentsInvalid
		}
	}
}

func (s *Scheduler) observation(ctx context.Context, run *d.AgentRun, nodeID, ver string, out *d.ToolCallOutput, limit int, cp *nodeCheckpoint) (string, error) {
	if utf8.RuneCountInString(out.ResultText) <= limit {
		return out.ResultText, nil
	}
	var ref string
	err := s.manager.Within(ctx, func(tx context.Context) error {
		var err error
		ref, err = s.repo.SaveToolResult(tx, run, nodeID, ver, out.ResultText)
		return err
	})
	if err != nil {
		return "", err
	}
	cp.HasPages = true
	out.ResultFileID = &ref
	return resultPage(ref, out.ResultText, 0, limit-384)
}

func (s *Scheduler) readPage(ctx context.Context, run *d.AgentRun, nodeID string, tc d.ToolCall, allowed map[string]d.ToolView) (*d.ToolCallOutput, error) {
	var args struct {
		Ref    string `json:"ref"`
		Offset int    `json:"offset"`
	}
	if json.Unmarshal(tc.Arguments, &args) != nil || !scope.ValidID(args.Ref) {
		return nil, d.ErrToolArgumentsInvalid
	}
	p := identity.Principal{TenantID: run.TenantID, UserID: run.OwnerUserID, SessionID: run.OwnerSessionID, Audience: "creator", Roles: []string{"creator"}}
	if err := s.runs.AuthorizeRun(ctx, p, run.ID); err != nil {
		return nil, err
	}
	version, body, err := s.repo.ReadToolResult(ctx, run, nodeID, args.Ref)
	if err != nil {
		return nil, err
	}
	if _, ok := allowed[version]; !ok {
		return nil, d.ErrForbidden()
	}
	tool, v, err := s.govRepo.GetToolVersion(ctx, run.TenantID, version)
	if err != nil {
		return nil, err
	}
	if tool == nil || !tool.Enabled || tool.DeletedAt != nil || v == nil || v.ID != version {
		return nil, d.ErrForbidden()
	}
	text, err := resultPage(args.Ref, body, args.Offset, minPerCallObservationRunes-384)
	if err != nil {
		return nil, err
	}
	return &d.ToolCallOutput{Success: true, ResultText: text, ResultHash: d.ContentDigest(text)}, nil
}
