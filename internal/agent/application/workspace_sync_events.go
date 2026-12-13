package application

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	d "InkLore/internal/agent/domain"
)

func (s *Scheduler) emitWorkspaceChangedAfterTool(
	ctx context.Context,
	tenantID, runID, nodeID, toolKey, fallbackNovelID string,
	rawArgs json.RawMessage,
	out *d.ToolCallOutput,
) error {
	if s == nil || s.repo == nil || out == nil || !out.Success {
		return nil
	}
	changes := extractWorkspaceChanges(toolKey, fallbackNovelID, nodeID, rawArgs, out.ResultText)
	for _, ch := range changes {
		raw, err := json.Marshal(ch)
		if err != nil {
			return err
		}
		if err := s.appendWorkerEvent(ctx, tenantID, runID, "workspace.changed", raw); err != nil {
			return err
		}
	}
	return nil
}

func extractWorkspaceChanges(toolKey, fallbackNovelID, nodeID string, rawArgs json.RawMessage, resultText string) []d.WorkspaceChangedPayload {
	var res map[string]any
	if strings.TrimSpace(resultText) != "" {
		_ = json.Unmarshal([]byte(resultText), &res)
	}
	if res == nil {
		return nil
	}
	if okVal, exists := res["ok"]; exists {
		if b, isBool := okVal.(bool); isBool && !b {
			return nil
		}
	}

	var args map[string]any
	if len(rawArgs) > 0 {
		_ = json.Unmarshal(rawArgs, &args)
	}

	novelID := firstNonEmptyStr(mapStr(res, "novel_id"), mapStr(args, "novel_id"), fallbackNovelID)
	action := strings.ToLower(strings.TrimSpace(firstNonEmptyStr(mapStr(res, "action"), mapStr(args, "action"))))

	switch toolKey {
	case "novel_project":
		if already, _ := res["already_bound"].(bool); already {
			return nil
		}
		switch action {
		case "create":
			obj := mapObj(res, "novel")
			return []d.WorkspaceChangedPayload{{
				NovelID:      novelID,
				ResourceType: "novel",
				ResourceID:   firstNonEmptyStr(mapStr(obj, "id"), novelID),
				Action:       "created",
				Revision:     mapInt64(obj, "revision"),
				Title:        mapStr(obj, "title"),
				ToolKey:      toolKey,
				NodeID:       nodeID,
			}}
		case "update_meta":
			obj := mapObj(res, "novel")
			return []d.WorkspaceChangedPayload{{
				NovelID:      novelID,
				ResourceType: "novel",
				ResourceID:   firstNonEmptyStr(mapStr(obj, "id"), novelID),
				Action:       "updated",
				Revision:     mapInt64(obj, "revision"),
				Title:        mapStr(obj, "title"),
				ToolKey:      toolKey,
				NodeID:       nodeID,
			}}
		case "upsert_volume":
			obj := mapObj(res, "volume")
			act := "created"
			if mapStr(args, "volume_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID:      novelID,
				ResourceType: "volume",
				ResourceID:   mapStr(obj, "id"),
				Action:       act,
				Revision:     mapInt64(obj, "revision"),
				Title:        mapStr(obj, "title"),
				ToolKey:      toolKey,
				NodeID:       nodeID,
			}}
		}

	case "novel_chapters":
		if action == "" || action == "list" || action == "read" || action == "search" {
			return nil
		}
		obj := mapObj(res, "chapter")
		act := "updated"
		switch action {
		case "create":
			act = "created"
		case "rename":
			act = "renamed"
		case "reorder":
			act = "reordered"
		}
		return []d.WorkspaceChangedPayload{{
			NovelID:      novelID,
			ResourceType: "chapter",
			ResourceID:   firstNonEmptyStr(mapStr(res, "chapter_id"), mapStr(obj, "id")),
			Action:       act,
			Revision:     firstNonEmptyInt64(mapInt64(res, "revision"), mapInt64(obj, "revision")),
			Title:        mapStr(obj, "title"),
			ToolKey:      toolKey,
			NodeID:       nodeID,
		}}

	case "novel_chapter_delete":
		chID := firstNonEmptyStr(mapStr(res, "chapter_id"), mapStr(args, "chapter_id"))
		if chID == "" {
			return nil
		}
		return []d.WorkspaceChangedPayload{{
			NovelID:      novelID,
			ResourceType: "chapter",
			ResourceID:   chID,
			Action:       "deleted",
			ToolKey:      toolKey,
			NodeID:       nodeID,
		}}

	case "novel_outline":
		switch action {
		case "upsert_node":
			obj := mapObj(res, "node")
			act := "created"
			if mapStr(args, "node_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "outline_node", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"), Title: mapStr(obj, "title"),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "upsert_beat":
			obj := mapObj(res, "beat")
			act := "created"
			if mapStr(args, "beat_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "outline_beat", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"), Title: mapStr(obj, "title"),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "upsert_scene":
			obj := mapObj(res, "scene")
			act := "created"
			if mapStr(args, "scene_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "outline_scene", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"), Title: mapStr(obj, "title"),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "upsert_clue":
			obj := mapObj(res, "clue")
			act := "created"
			if mapStr(args, "clue_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "outline_clue", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"), Title: mapStr(obj, "title"),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		}
		if strings.HasPrefix(action, "delete_") {
			resType := "outline_" + strings.TrimPrefix(action, "delete_")
			resID := firstNonEmptyStr(mapStr(res, "node_id"), mapStr(res, "beat_id"), mapStr(res, "scene_id"), mapStr(res, "clue_id"),
				mapStr(args, "node_id"), mapStr(args, "beat_id"), mapStr(args, "scene_id"), mapStr(args, "clue_id"))
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: resType, ResourceID: resID,
				Action: "deleted", ToolKey: toolKey, NodeID: nodeID,
			}}
		}

	case "novel_worldview":
		switch action {
		case "upsert_character":
			obj := mapObj(res, "entity")
			act := "created"
			if mapStr(args, "entity_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "character", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"),
				Title:   firstNonEmptyStr(mapStr(obj, "name"), mapStr(obj, "title")),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "upsert_lore":
			obj := mapObj(res, "entity")
			act := "created"
			if mapStr(args, "entity_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "lore", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"),
				Title:   firstNonEmptyStr(mapStr(obj, "title"), mapStr(obj, "name")),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "upsert_relation":
			obj := mapObj(res, "relation")
			act := mapStr(res, "operation")
			if act != "created" && act != "updated" {
				act = mapStr(obj, "operation")
			}
			if act != "created" && act != "updated" {
				act = "created"
				if mapStr(args, "relation_id") != "" {
					act = "updated"
				}
			}
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "relation", ResourceID: mapStr(obj, "id"),
				Action: act, Revision: mapInt64(obj, "revision"),
				Title:   formatRelationSyncTitle(obj),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "batch_upsert_relations":
			rawRels, _ := res["relations"].([]any)
			if len(rawRels) == 0 {
				return nil
			}
			limit := len(rawRels)
			if limit > 12 {
				limit = 12
			}
			out := make([]d.WorkspaceChangedPayload, 0, limit)
			for i := 0; i < limit; i++ {
				obj, ok := rawRels[i].(map[string]any)
				if !ok {
					continue
				}
				act := mapStr(obj, "operation")
				if act != "created" && act != "updated" {
					act = "created"
				}
				out = append(out, d.WorkspaceChangedPayload{
					NovelID: novelID, ResourceType: "relation", ResourceID: mapStr(obj, "id"),
					Action: act, Revision: mapInt64(obj, "revision"),
					Title:   formatRelationSyncTitle(obj),
					ToolKey: toolKey, NodeID: nodeID,
				})
			}
			return out
		case "delete_relation":
			obj := mapObj(res, "relation")
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "relation", ResourceID: firstNonEmptyStr(mapStr(obj, "id"), mapStr(args, "relation_id")),
				Action: "deleted", Revision: mapInt64(obj, "revision"),
				Title:   formatRelationSyncTitle(obj),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		case "commit_facts":
			return []d.WorkspaceChangedPayload{{
				NovelID: novelID, ResourceType: "worldview_fact", ResourceID: novelID,
				Action: "updated", Revision: mapInt64(res, "world_revision"),
				ToolKey: toolKey, NodeID: nodeID,
			}}
		}

	case "novel_knowledge":
		if action == "save_note" {
			obj := mapObj(res, "doc")
			act := "created"
			if mapStr(args, "doc_id") != "" {
				act = "updated"
			}
			return []d.WorkspaceChangedPayload{{
				NovelID:      novelID,
				ResourceType: "knowledge_doc",
				ResourceID:   firstNonEmptyStr(mapStr(res, "doc_id"), mapStr(obj, "id")),
				Action:       act,
				Revision:     mapInt64(obj, "revision"),
				Title:        mapStr(obj, "title"),
				ToolKey:      toolKey,
				NodeID:       nodeID,
			}}
		}

	case "novel_generate_image":
		kind := mapStr(res, "kind")
		out := []d.WorkspaceChangedPayload{{
			NovelID:      novelID,
			ResourceType: "media_asset",
			ResourceID:   mapStr(res, "asset_id"),
			Action:       "created",
			Title:        firstNonEmptyStr(mapStr(args, "caption"), kind),
			ToolKey:      toolKey,
			NodeID:       nodeID,
		}}
		if kind == "cover" {
			out = append(out, d.WorkspaceChangedPayload{
				NovelID:      novelID,
				ResourceType: "novel",
				ResourceID:   novelID,
				Action:       "updated",
				ToolKey:      toolKey,
				NodeID:       nodeID,
			})
		}
		return out
	}

	return nil
}

func mapObj(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	v, ok := m[key].(map[string]any)
	if !ok {
		return nil
	}
	return v
}

func mapStr(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	s, _ := m[key].(string)
	return strings.TrimSpace(s)
}

func mapInt64(m map[string]any, key string) int64 {
	if m == nil {
		return 0
	}
	switch v := m[key].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	default:
		return 0
	}
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func formatRelationSyncTitle(obj map[string]any) string {
	sub := mapStr(obj, "subject_name")
	pred := firstNonEmptyStr(mapStr(obj, "predicate"), mapStr(obj, "relation_type"))
	end := mapStr(obj, "object_name")
	if sub != "" && pred != "" && end != "" {
		return fmt.Sprintf("%s → %s → %s", sub, pred, end)
	}
	return pred
}

func firstNonEmptyInt64(vals ...int64) int64 {
	for _, v := range vals {
		if v > 0 {
			return v
		}
	}
	return 0
}
